// Side-effect import: pulls the i18next module augmentation into the
// compilation graph. Without this, apps that consume @multica/views won't
// see the resources types or the selector-API enablement, and their
// typecheck would reject `t($ => $.foo.bar)` calls inside views.
import "./resources-types";
import { useTranslation } from "react-i18next";

// While a lazy-loaded namespace chunk is still in flight (`ready === false`
// with a registered namespaceLoader), avoid flashing raw dotted keys like
// `"shortcuts.title"` or emitting react-i18next's `USE_T_BEFORE_READY` warning.
// When all resources are bundled synchronously (Desktop, tests, or Web core
// namespaces), `ready` is `true` (or `undefined` in partial unit-test mocks)
// and `useTranslation`'s result is returned untouched with zero extra hooks.
function pendingT(
  _key: unknown,
  optsOrDefault?: string | { defaultValue?: unknown; returnObjects?: boolean },
): unknown {
  if (typeof optsOrDefault === "string") return optsOrDefault;
  if (optsOrDefault && typeof optsOrDefault === "object") {
    if (optsOrDefault.defaultValue !== undefined) {
      return optsOrDefault.defaultValue;
    }
    if (optsOrDefault.returnObjects === true) {
      return {};
    }
  }
  return "";
}

type AnyUseTranslationResult = [unknown, unknown, boolean] & {
  t: unknown;
  i18n: unknown;
  ready: boolean | undefined;
};

// Avoid expanding `Parameters<typeof useTranslation>` here: with 34 augmented
// namespaces it triggers TS2590 ("union type too complex") in consuming apps
// such as `apps/web`. The exported `useT` still preserves `typeof useTranslation`.
function useLazyAwareTranslation(ns?: unknown, options?: unknown): unknown {
  const result = (
    useTranslation as (
      ns?: unknown,
      options?: unknown,
    ) => AnyUseTranslationResult
  )(ns, options);
  if (result.ready !== false) return result;
  const tuple = [pendingT, result.i18n, false] as AnyUseTranslationResult;
  tuple.t = pendingT;
  tuple.i18n = result.i18n;
  tuple.ready = false;
  return tuple;
}

// Project alias for react-i18next's useTranslation hook.
// Use the selector form when calling: t($ => $.signin.title)
export const useT = useLazyAwareTranslation as unknown as typeof useTranslation;
