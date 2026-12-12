import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import {
  AI_ASSIST_CHANNELS,
  AI_ASSIST_SERVER_PROVIDER_ID,
  DEFAULT_AI_ASSIST_BOUNDARY_POLICY,
  evaluateProviderPolicy,
  type AIAssistConfigPatch,
  type AIAssistDataBoundaryPolicy,
  type AIAssistProviderInput,
  type AIAssistServerOutcomeReport,
  type AIAssistStreamIpcEvent,
  type AIAssistStreamStartPayload,
} from "../../shared/ai-assist";
import { AIAssistCircuitBreaker } from "./circuit-breaker";
import { fetchProviderModels, testProviderConnection } from "./executor";
import { executeRoutedAIAssist } from "./router";
import { AIAssistConfigStore } from "./store";

interface ActiveStream {
  ownerId: number;
  controller: AbortController;
}

export async function registerAIAssistController(userDataDir: string) {
  const store = new AIAssistConfigStore(userDataDir);
  await store.load();

  const windows = new Set<BrowserWindow>();
  const activeStreams = new Map<string, ActiveStream>();
  const circuitBreaker = new AIAssistCircuitBreaker();

  const syncHealthProviders = () => {
    const snap = store.getSnapshot();
    const validIds = new Set<string>([AI_ASSIST_SERVER_PROVIDER_ID]);
    for (const p of snap.providers) {
      validIds.add(p.id);
    }
    circuitBreaker.pruneUnknown(validIds);
  };

  const broadcastHealth = () => {
    const health = circuitBreaker.getSnapshot();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send(AI_ASSIST_CHANNELS.healthChanged, health);
      }
    }
  };

  const isAuthorizedSender = (event: IpcMainInvokeEvent): boolean => {
    const senderId = event.sender.id;
    for (const win of windows) {
      if (!win.isDestroyed() && win.webContents.id === senderId) {
        return true;
      }
    }
    return false;
  };

  const broadcastState = () => {
    const snapshot = store.getSnapshot();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.webContents.send(AI_ASSIST_CHANNELS.stateChanged, snapshot);
      }
    }
  };

  const sendStreamEvent = (ownerId: number, payload: AIAssistStreamIpcEvent) => {
    for (const win of windows) {
      if (!win.isDestroyed() && win.webContents.id === ownerId) {
        win.webContents.send(AI_ASSIST_CHANNELS.streamEvent, payload);
        return;
      }
    }
  };

  ipcMain.handle(AI_ASSIST_CHANNELS.getState, (event) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    return store.getSnapshot();
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.updateConfig, async (event, patch: AIAssistConfigPatch) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const snap = await store.updateConfig(patch ?? {});
    broadcastState();
    return snap;
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.upsertProvider, async (event, input: AIAssistProviderInput) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const snap = await store.upsertProvider(input);
    broadcastState();
    return snap;
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.deleteProvider, async (event, providerId: string) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const snap = await store.deleteProvider(providerId);
    syncHealthProviders();
    broadcastState();
    broadcastHealth();
    return snap;
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.reorderProviders, async (event, orderedIds: string[]) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const snap = await store.reorderProviders(Array.isArray(orderedIds) ? orderedIds : []);
    broadcastState();
    return snap;
  });

  ipcMain.handle(
    AI_ASSIST_CHANNELS.testProvider,
    async (
      event,
      args: {
        providerId?: string;
        baseUrl?: string;
        model?: string;
        apiKey?: string;
        supportsStreaming?: boolean;
        policy?: AIAssistDataBoundaryPolicy;
      },
    ) => {
      if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
      let baseUrl = args.baseUrl?.trim() ?? "";
      let model = args.model?.trim() ?? "";
      let apiKey = args.apiKey?.trim() ?? "";
      let supportsStreaming = args.supportsStreaming !== false;

      if (args.providerId) {
        const stored = store.getStoredProvider(args.providerId);
        if (!stored) {
          return { ok: false, streamingVerified: false, ttftMs: null, totalMs: 0, modelCount: null, errorCode: "not_found", errorMessage: "Provider not found" };
        }
        if (!baseUrl) baseUrl = stored.baseUrl;
        if (!model) model = stored.model;
        if (args.supportsStreaming === undefined) supportsStreaming = stored.supportsStreaming;
        if (!apiKey) apiKey = store.decryptProviderKey(stored.id);
      }

      const policy = args.policy ?? DEFAULT_AI_ASSIST_BOUNDARY_POLICY;
      const check = evaluateProviderPolicy(baseUrl, policy);
      if (!check.allowed) {
        return { ok: false, streamingVerified: false, ttftMs: null, totalMs: 0, modelCount: null, errorCode: "ai_policy_blocked", errorMessage: `Blocked by workspace policy (${check.reason})` };
      }
      const result = await testProviderConnection({ baseUrl, model, apiKey, supportsStreaming });
      if (args.providerId) {
        const stored = store.getStoredProvider(args.providerId);
        const meta = stored ? { name: stored.name, model: stored.model } : { name: baseUrl, model };
        if (result.ok) {
          circuitBreaker.recordSuccess(args.providerId, meta, { ttftMs: result.ttftMs, totalMs: result.totalMs });
        } else if (result.errorCode) {
          circuitBreaker.recordFailure(args.providerId, meta, result.errorCode, result.totalMs);
        }
        broadcastHealth();
      }
      return result;
    },
  );

  ipcMain.handle(
    AI_ASSIST_CHANNELS.listModels,
    async (
      event,
      args: { providerId?: string; baseUrl?: string; apiKey?: string; policy?: AIAssistDataBoundaryPolicy },
    ) => {
      if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
      let baseUrl = args.baseUrl?.trim() ?? "";
      let apiKey = args.apiKey?.trim() ?? "";
      if (args.providerId) {
        const stored = store.getStoredProvider(args.providerId);
        if (stored) {
          if (!baseUrl) baseUrl = stored.baseUrl;
          if (!apiKey) apiKey = store.decryptProviderKey(stored.id);
        }
      }
      const policy = args.policy ?? DEFAULT_AI_ASSIST_BOUNDARY_POLICY;
      const check = evaluateProviderPolicy(baseUrl, policy);
      if (!check.allowed) {
        return { ok: false, models: [], errorCode: "ai_policy_blocked", errorMessage: `Blocked by workspace policy (${check.reason})` };
      }
      return fetchProviderModels({ baseUrl, apiKey });
    },
  );

  ipcMain.handle(AI_ASSIST_CHANNELS.getHealth, (event) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    return circuitBreaker.getSnapshot();
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.reportServerOutcome, (event, report: AIAssistServerOutcomeReport) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const meta = { name: "Server", model: report?.model ?? "" };
    if (report?.ok) {
      circuitBreaker.recordSuccess(AI_ASSIST_SERVER_PROVIDER_ID, meta, {
        ttftMs: report.ttftMs ?? null,
        totalMs: report.totalMs ?? null,
      });
    } else if (report?.errorCode) {
      circuitBreaker.recordFailure(AI_ASSIST_SERVER_PROVIDER_ID, meta, report.errorCode, report.totalMs ?? null);
    }
    broadcastHealth();
    return circuitBreaker.getSnapshot();
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.resetCircuit, (event, providerId: string) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const reset = circuitBreaker.reset(providerId);
    if (reset) broadcastHealth();
    return circuitBreaker.getSnapshot();
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.streamStart, async (event, payload: AIAssistStreamStartPayload) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const ownerId = event.sender.id;
    const policy = payload.policy ?? DEFAULT_AI_ASSIST_BOUNDARY_POLICY;
    const candidates = store.resolveProvidersForFeature(payload.feature, payload.providerId);

    const controller = new AbortController();
    activeStreams.set(payload.requestId, { ownerId, controller });

    void executeRoutedAIAssist({
      requestId: payload.requestId,
      feature: payload.feature,
      candidates,
      excludeProviderIds: payload.excludeProviderIds,
      allowFailover: payload.allowFailover,
      policy,
      input: payload.input,
      signal: controller.signal,
      circuitBreaker,
      resolveApiKey: (id) => store.decryptProviderKey(id),
      emit: (ev) => sendStreamEvent(ownerId, ev),
      onHealthChange: broadcastHealth,
    }).finally(() => {
      activeStreams.delete(payload.requestId);
    });

    return { started: true };
  });

  ipcMain.handle(AI_ASSIST_CHANNELS.streamCancel, (event, requestId: string) => {
    if (!isAuthorizedSender(event)) throw new Error("Unauthorized IPC sender");
    const entry = activeStreams.get(requestId);
    if (entry && entry.ownerId === event.sender.id) {
      entry.controller.abort();
      activeStreams.delete(requestId);
      return true;
    }
    return false;
  });

  return {
    attachWindow(win: BrowserWindow) {
      windows.add(win);
      const ownerId = win.webContents.id;
      win.once("closed", () => {
        windows.delete(win);
        for (const [reqId, entry] of activeStreams.entries()) {
          if (entry.ownerId === ownerId) {
            entry.controller.abort();
            activeStreams.delete(reqId);
          }
        }
      });
    },
    dispose() {
      for (const entry of activeStreams.values()) {
        entry.controller.abort();
      }
      activeStreams.clear();
      for (const ch of Object.values(AI_ASSIST_CHANNELS)) {
        ipcMain.removeHandler(ch);
      }
      windows.clear();
    },
  };
}
