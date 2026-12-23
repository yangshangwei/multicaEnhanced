export const MAX_HOT_TABS = 4;

export interface DisposableRouter {
  dispose: () => void;
}

export interface HotTabEntry<TRouter extends DisposableRouter> {
  tabId: string;
  scopeKey: string;
  generation: number;
  router: TRouter;
  lastUsedAt: number;
}

export interface ActivateHotTabParams<TRouter extends DisposableRouter> {
  scopeKey: string;
  tabId: string;
  generation: number;
  initialUrl: string;
  createRouter: (initialUrl: string) => TRouter;
  onEvict?: (entry: HotTabEntry<TRouter>) => void;
}

export interface ActivateHotTabResult<TRouter extends DisposableRouter> {
  entry: HotTabEntry<TRouter>;
  reused: boolean;
  evicted: HotTabEntry<TRouter>[];
}

export interface HotTabPoolOptions {
  maxSize?: number;
  now?: () => number;
}

/**
 * Controlled LRU pool of kept-alive tab routers for the active workspace only.
 *
 * Key invariants:
 * - Strictly single-scope: changing `scopeKey` (workspace switch) or calling
 *   `clear()` (account switch, logout, server switch) synchronously evicts and
 *   disposes every entry from the previous scope.
 * - Stable insertion order: `getEntries()` preserves insertion order and caches
 *   its snapshot array when membership hasn't changed, avoiding DOM node moves
 *   under React `<Activity>` and giving `useSyncExternalStore` a stable ref.
 * - Safe disposal order: `onEvict` always runs BEFORE `router.dispose()`, and
 *   `router.dispose()` runs in a `finally` block so routers never leak.
 */
export class HotTabPool<TRouter extends DisposableRouter> {
  private readonly maxSize: number;
  private readonly now?: () => number;
  private seq = 0;
  private currentScopeKey: string | null = null;
  private readonly entries = new Map<string, HotTabEntry<TRouter>>();
  private cachedSnapshot: readonly HotTabEntry<TRouter>[] = [];

  constructor(options: HotTabPoolOptions = {}) {
    const maxSize = options.maxSize ?? MAX_HOT_TABS;
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new RangeError(`HotTabPool maxSize must be a positive integer, got ${maxSize}`);
    }
    this.maxSize = maxSize;
    this.now = options.now;
  }

  get scopeKey(): string | null {
    return this.currentScopeKey;
  }

  get size(): number {
    return this.entries.size;
  }

  get(tabId: string): HotTabEntry<TRouter> | undefined {
    return this.entries.get(tabId);
  }

  getEntries(): readonly HotTabEntry<TRouter>[] {
    return this.cachedSnapshot;
  }

  activate(params: ActivateHotTabParams<TRouter>): ActivateHotTabResult<TRouter> {
    const { scopeKey, tabId, generation, initialUrl, createRouter, onEvict } = params;
    const evicted: HotTabEntry<TRouter>[] = [];

    if (this.currentScopeKey !== null && this.currentScopeKey !== scopeKey) {
      evicted.push(...this.clear(onEvict));
    }
    this.currentScopeKey = scopeKey;

    const existing = this.entries.get(tabId);
    if (existing) {
      if (existing.generation === generation) {
        existing.lastUsedAt = this.nextTick();
        return { entry: existing, reused: true, evicted };
      }
      // Generation changed (reload): evict & dispose old instance before recreating.
      this.entries.delete(tabId);
      this.refreshSnapshot();
      this.disposeEntry(existing, onEvict);
      evicted.push(existing);
    }

    while (this.entries.size >= this.maxSize) {
      const victim = this.findLruVictim(tabId);
      if (!victim) break;
      this.entries.delete(victim.tabId);
      this.refreshSnapshot();
      this.disposeEntry(victim, onEvict);
      evicted.push(victim);
    }

    const router = createRouter(initialUrl);
    const entry: HotTabEntry<TRouter> = {
      tabId,
      scopeKey,
      generation,
      router,
      lastUsedAt: this.nextTick(),
    };
    this.entries.set(tabId, entry);
    this.refreshSnapshot();

    return { entry, reused: false, evicted };
  }

  pruneClosed(
    validTabIds: ReadonlySet<string>,
    onEvict?: (entry: HotTabEntry<TRouter>) => void,
  ): HotTabEntry<TRouter>[] {
    const evicted: HotTabEntry<TRouter>[] = [];
    for (const [tabId, entry] of this.entries) {
      if (!validTabIds.has(tabId)) {
        this.entries.delete(tabId);
        evicted.push(entry);
      }
    }
    if (evicted.length === 0) return evicted;
    this.refreshSnapshot();
    this.disposeEntries(evicted, onEvict);
    return evicted;
  }

  evictOnReload(
    tabId: string,
    nextGeneration: number,
    onEvict?: (entry: HotTabEntry<TRouter>) => void,
  ): HotTabEntry<TRouter> | null {
    const existing = this.entries.get(tabId);
    if (!existing || existing.generation === nextGeneration) return null;
    this.entries.delete(tabId);
    this.refreshSnapshot();
    this.disposeEntry(existing, onEvict);
    return existing;
  }

  clear(onEvict?: (entry: HotTabEntry<TRouter>) => void): HotTabEntry<TRouter>[] {
    if (this.entries.size === 0) {
      this.currentScopeKey = null;
      return [];
    }
    const evicted = Array.from(this.entries.values());
    this.entries.clear();
    this.currentScopeKey = null;
    this.refreshSnapshot();
    this.disposeEntries(evicted, onEvict);
    return evicted;
  }

  dispose(onEvict?: (entry: HotTabEntry<TRouter>) => void): HotTabEntry<TRouter>[] {
    return this.clear(onEvict);
  }

  private nextTick(): number {
    this.seq += 1;
    if (this.now) {
      return this.now();
    }
    return this.seq;
  }

  private findLruVictim(excludeTabId: string): HotTabEntry<TRouter> | null {
    let victim: HotTabEntry<TRouter> | null = null;
    for (const entry of this.entries.values()) {
      if (entry.tabId === excludeTabId) continue;
      if (!victim || entry.lastUsedAt < victim.lastUsedAt) {
        victim = entry;
      }
    }
    return victim;
  }

  private disposeEntries(
    entries: readonly HotTabEntry<TRouter>[],
    onEvict?: (entry: HotTabEntry<TRouter>) => void,
  ): void {
    let firstError: unknown;
    let hasError = false;
    for (const entry of entries) {
      try {
        this.disposeEntry(entry, onEvict);
      } catch (err) {
        if (!hasError) {
          firstError = err;
          hasError = true;
        }
      }
    }
    if (hasError) throw firstError;
  }

  private disposeEntry(
    entry: HotTabEntry<TRouter>,
    onEvict?: (entry: HotTabEntry<TRouter>) => void,
  ): void {
    try {
      onEvict?.(entry);
    } finally {
      entry.router.dispose();
    }
  }

  private refreshSnapshot(): void {
    this.cachedSnapshot =
      this.entries.size === 0 ? [] : Array.from(this.entries.values());
  }
}
