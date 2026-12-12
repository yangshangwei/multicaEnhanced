import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { safeStorage } from "electron";
import {
  maskApiKey,
  parseProviderHostname,
  type AIAssistConfigPatch,
  type AIAssistConfigSnapshot,
  type AIAssistFeature,
  type AIAssistFeatureAssignments,
  type AIAssistProviderInput,
  type AIAssistProviderKind,
  type AIAssistProviderPublic,
  type AIAssistSourceMode,
} from "../../shared/ai-assist";

const CONFIG_FILENAME = "ai-assist-config.json";

export interface StoredAIAssistProvider {
  id: string;
  name: string;
  kind: AIAssistProviderKind;
  baseUrl: string;
  model: string;
  enabled: boolean;
  priority: number;
  timeoutSec: number;
  maxRetries: number;
  supportsStreaming: boolean;
  encryptedApiKey?: string;
  apiKeyMask: string | null;
  updatedAt: string;
}

interface PersistedAIAssistConfig {
  version: 1;
  revision: number;
  mode: AIAssistSourceMode;
  providers: StoredAIAssistProvider[];
  featureAssignments: AIAssistFeatureAssignments;
}

const DEFAULT_CONFIG: PersistedAIAssistConfig = {
  version: 1,
  revision: 1,
  mode: "server",
  providers: [],
  featureAssignments: {},
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeProviderKind(value: unknown): AIAssistProviderKind {
  if (value === "corp_gateway" || value === "ollama" || value === "lm_studio" || value === "openai_compatible") {
    return value;
  }
  return "openai_compatible";
}

function normalizeSourceMode(value: unknown): AIAssistSourceMode {
  if (value === "local" || value === "auto" || value === "server") return value;
  return "server";
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!parseProviderHostname(trimmed)) {
    throw new Error("Invalid provider API Base URL (must be http:// or https://)");
  }
  return trimmed;
}

export class AIAssistConfigStore {
  private readonly filePath: string;
  private config: PersistedAIAssistConfig = { ...DEFAULT_CONFIG, providers: [], featureAssignments: {} };
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, CONFIG_FILENAME);
  }

  async load(): Promise<AIAssistConfigSnapshot> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedAIAssistConfig>;
      if (parsed && typeof parsed === "object") {
        const rawProviders = Array.isArray(parsed.providers) ? parsed.providers : [];
        const normalized: StoredAIAssistProvider[] = rawProviders
          .filter(
            (item): item is StoredAIAssistProvider =>
              Boolean(item) && typeof item.id === "string" && typeof item.baseUrl === "string",
          )
          .map((item, idx) => ({
            id: item.id,
            name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Custom Model",
            kind: normalizeProviderKind(item.kind),
            baseUrl: item.baseUrl.trim().replace(/\/+$/, ""),
            model: typeof item.model === "string" ? item.model.trim() : "",
            enabled: item.enabled !== false,
            priority: clampInt(item.priority, idx + 1, 1, 100),
            timeoutSec: clampInt(item.timeoutSec, 45, 5, 180),
            maxRetries: clampInt(item.maxRetries, 1, 0, 3),
            supportsStreaming: item.supportsStreaming !== false,
            encryptedApiKey: typeof item.encryptedApiKey === "string" ? item.encryptedApiKey : undefined,
            apiKeyMask: typeof item.apiKeyMask === "string" ? item.apiKeyMask : null,
            updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
          }));

        const validIds = new Set(normalized.map((item) => item.id));
        const assignments: AIAssistFeatureAssignments = {};
        const rawAssign = parsed.featureAssignments;
        if (rawAssign && typeof rawAssign === "object") {
          for (const key of ["prepare_draft", "optimize_description", "recommend_creators"] as const) {
            const targetId = rawAssign[key];
            if (typeof targetId === "string" && validIds.has(targetId)) {
              assignments[key] = targetId;
            }
          }
        }
        this.config = {
          version: 1,
          revision: clampInt(parsed.revision, 1, 1, Number.MAX_SAFE_INTEGER),
          mode: normalizeSourceMode(parsed.mode),
          providers: normalized,
          featureAssignments: assignments,
        };
      }
    } catch {
      this.config = { ...DEFAULT_CONFIG, providers: [], featureAssignments: {} };
    }
    return this.getSnapshot();
  }

  getSnapshot(): AIAssistConfigSnapshot {
    const safeStorageAvailable = isSafeStorageReady();
    return {
      revision: this.config.revision,
      mode: this.config.mode,
      safeStorageAvailable,
      providers: this.config.providers.map((item) => toPublicProvider(item)),
      featureAssignments: { ...this.config.featureAssignments },
    };
  }

  async updateConfig(patch: AIAssistConfigPatch): Promise<AIAssistConfigSnapshot> {
    if (patch.mode !== undefined) {
      this.config.mode = normalizeSourceMode(patch.mode);
    }
    if (patch.featureAssignments !== undefined) {
      const validIds = new Set(this.config.providers.map((item) => item.id));
      const next: AIAssistFeatureAssignments = { ...this.config.featureAssignments };
      for (const key of ["prepare_draft", "optimize_description", "recommend_creators"] as const) {
        if (key in patch.featureAssignments) {
          const val = patch.featureAssignments[key];
          if (!val) {
            delete next[key];
          } else if (validIds.has(val)) {
            next[key] = val;
          }
        }
      }
      this.config.featureAssignments = next;
    }
    this.config.revision += 1;
    await this.persist();
    return this.getSnapshot();
  }

  async upsertProvider(input: AIAssistProviderInput): Promise<AIAssistConfigSnapshot> {
    const name = input.name.trim();
    if (!name) throw new Error("Provider name is required");
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const model = input.model.trim();
    if (!model) throw new Error("Model name is required");

    const inputId = input.id;
    const existingIndex = inputId
      ? this.config.providers.findIndex((item) => item.id === inputId)
      : -1;
    const existing = existingIndex >= 0 ? this.config.providers[existingIndex] : undefined;

    let encryptedApiKey = existing?.encryptedApiKey;
    let apiKeyMask = existing?.apiKeyMask ?? null;

    if (input.clearApiKey) {
      encryptedApiKey = undefined;
      apiKeyMask = null;
    } else if (typeof input.apiKey === "string" && input.apiKey.trim().length > 0) {
      if (!isSafeStorageReady()) {
        throw new Error("System secure storage (safeStorage) is unavailable; cannot save API key");
      }
      const plain = input.apiKey.trim();
      encryptedApiKey = safeStorage.encryptString(plain).toString("base64");
      apiKeyMask = maskApiKey(plain);
    }

    const now = new Date().toISOString();
    const record: StoredAIAssistProvider = {
      id: existing?.id ?? randomUUID(),
      name,
      kind: normalizeProviderKind(input.kind),
      baseUrl,
      model,
      enabled: input.enabled ?? existing?.enabled ?? true,
      priority: clampInt(input.priority, existing?.priority ?? this.config.providers.length + 1, 1, 100),
      timeoutSec: clampInt(input.timeoutSec, existing?.timeoutSec ?? 45, 5, 180),
      maxRetries: clampInt(input.maxRetries, existing?.maxRetries ?? 1, 0, 3),
      supportsStreaming: input.supportsStreaming ?? existing?.supportsStreaming ?? true,
      encryptedApiKey,
      apiKeyMask,
      updatedAt: now,
    };

    if (existingIndex >= 0) {
      this.config.providers[existingIndex] = record;
    } else {
      this.config.providers.push(record);
    }
    this.normalizePriorities();
    this.config.revision += 1;
    await this.persist();
    return this.getSnapshot();
  }

  async deleteProvider(providerId: string): Promise<AIAssistConfigSnapshot> {
    this.config.providers = this.config.providers.filter((item) => item.id !== providerId);
    for (const key of ["prepare_draft", "optimize_description", "recommend_creators"] as const) {
      if (this.config.featureAssignments[key] === providerId) {
        delete this.config.featureAssignments[key];
      }
    }
    this.normalizePriorities();
    this.config.revision += 1;
    await this.persist();
    return this.getSnapshot();
  }

  async reorderProviders(orderedIds: string[]): Promise<AIAssistConfigSnapshot> {
    const byId = new Map(this.config.providers.map((item) => [item.id, item] as const));
    const next: StoredAIAssistProvider[] = [];
    for (const id of orderedIds) {
      const found = byId.get(id);
      if (found) {
        next.push(found);
        byId.delete(id);
      }
    }
    for (const leftover of byId.values()) {
      next.push(leftover);
    }
    this.config.providers = next;
    this.normalizePriorities();
    this.config.revision += 1;
    await this.persist();
    return this.getSnapshot();
  }

  getStoredProvider(providerId: string): StoredAIAssistProvider | undefined {
    return this.config.providers.find((item) => item.id === providerId);
  }

  resolveProvidersForFeature(feature: AIAssistFeature, explicitProviderId?: string): StoredAIAssistProvider[] {
    const enabled = this.config.providers.filter((item) => item.enabled);
    const ordered: StoredAIAssistProvider[] = [];
    const seen = new Set<string>();

    const preferredIds = [explicitProviderId, this.config.featureAssignments[feature]].filter(
      (val): val is string => Boolean(val),
    );
    for (const id of preferredIds) {
      const found = enabled.find((item) => item.id === id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        ordered.push(found);
      }
    }
    for (const item of enabled) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        ordered.push(item);
      }
    }
    return ordered;
  }

  decryptProviderKey(providerId: string): string {
    const provider = this.getStoredProvider(providerId);
    if (!provider?.encryptedApiKey) return "";
    if (!isSafeStorageReady()) {
      throw new Error("System secure storage (safeStorage) is unavailable");
    }
    return safeStorage.decryptString(Buffer.from(provider.encryptedApiKey, "base64"));
  }

  private normalizePriorities(): void {
    this.config.providers.forEach((item, index) => {
      item.priority = index + 1;
    });
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.config, null, 2);
    const task = this.writeQueue.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmpPath = `${this.filePath}.${randomUUID()}.tmp`;
      await writeFile(tmpPath, snapshot, { encoding: "utf8", mode: 0o600 });
      await rename(tmpPath, this.filePath);
    });
    this.writeQueue = task.catch(() => {});
    return task;
  }
}

function isSafeStorageReady(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function toPublicProvider(item: StoredAIAssistProvider): AIAssistProviderPublic {
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    baseUrl: item.baseUrl,
    model: item.model,
    enabled: item.enabled,
    priority: item.priority,
    timeoutSec: item.timeoutSec,
    maxRetries: item.maxRetries,
    supportsStreaming: item.supportsStreaming,
    hasApiKey: Boolean(item.encryptedApiKey),
    apiKeyMask: item.apiKeyMask,
    updatedAt: item.updatedAt,
  };
}
