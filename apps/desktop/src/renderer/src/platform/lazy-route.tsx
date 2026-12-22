import {
  lazy,
  Suspense,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { PageLoading } from "@multica/views/common/page-loading";

/**
 * Wraps a dynamically imported route component in React.lazy + Suspense using
 * `PageLoading` (which delays rendering by 120ms so local chunk loads avoid
 * any loading spinner flicker).
 */
export function lazyRoute<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  fallback: ReactNode = <PageLoading desktop />,
): ComponentType<ComponentProps<T>> {
  const LazyComponent = lazy(loader) as ComponentType<ComponentProps<T>>;
  return function LazyRouteWrapper(props: ComponentProps<T>) {
    return (
      <Suspense fallback={fallback}>
        <LazyComponent {...props} />
      </Suspense>
    );
  };
}
