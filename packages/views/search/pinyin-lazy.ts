type PinyinMatcher = (name: string, query: string) => boolean;

let loadedMatcher: PinyinMatcher | null = null;
let loadPromise: Promise<PinyinMatcher> | null = null;

/**
 * Dynamically loads the `pinyin-pro`-backed matcher on first use so the pinyin
 * dictionary stays out of the initial Web/Desktop entry bundle.
 */
export function preloadPinyinMatcher(): Promise<PinyinMatcher> {
  if (loadedMatcher) return Promise.resolve(loadedMatcher);
  if (!loadPromise) {
    loadPromise = import("../editor/extensions/pinyin-match")
      .then((mod) => {
        loadedMatcher = mod.matchesPinyin;
        return mod.matchesPinyin;
      })
      .catch(() => {
        loadPromise = null;
        const fallback: PinyinMatcher = () => false;
        return fallback;
      });
  }
  return loadPromise;
}

/**
 * Synchronous pinyin match against the lazily loaded matcher.
 * Gracefully returns `false` until the async chunk finishes loading so callers
 * can rely on normal substring matching without blocking render.
 */
export function matchesPinyinLazy(name: string, query: string): boolean {
  if (!loadedMatcher) return false;
  return loadedMatcher(name, query);
}

export function isPinyinMatcherLoaded(): boolean {
  return loadedMatcher !== null;
}
