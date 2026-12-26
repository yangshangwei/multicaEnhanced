"use client";

import {
  createContext,
  use,
  useContext,
  useEffect,
  useState,
  useCallback,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { WSClient, type WSSubscriptionScope } from "../api/ws-client";
import type { WSEventType, StorageAdapter } from "../types";
import type { ClientIdentity } from "../platform/types";
import type { StoreApi, UseBoundStore } from "zustand";
import type { AuthState } from "../auth/store";
import {
  getCurrentSlug,
  subscribeToCurrentSlug,
} from "../platform/workspace-storage";
import { createLogger } from "../logger";
import {
  releaseRealtimeConnectionOwner,
  setRealtimeConnectionState,
  subscribeRealtimeConnectionState,
} from "./connection-state";
import { useRealtimeSync, type RealtimeSyncStores } from "./use-realtime-sync";

type EventHandler = (payload: unknown, actorId?: string, actorType?: string) => void;

interface WSContextValue {
  subscribe: (event: WSEventType, handler: EventHandler) => () => void;
  onReconnect: (callback: () => void) => () => void;
  onAuthenticated: (callback: () => void) => () => void;
  onDisconnected: (callback: () => void) => () => void;
  subscribeScope: (scope: WSSubscriptionScope, id: string) => () => void;
  revalidateScope: (scope: WSSubscriptionScope, id: string) => void;
}

const WSContext = createContext<WSContextValue | null>(null);

export interface WSProviderProps {
  children: ReactNode;
  /** WebSocket server URL (e.g. "ws://localhost:8080/ws") */
  wsUrl: string;
  /** Platform-created auth store instance */
  authStore: UseBoundStore<StoreApi<AuthState>>;
  /** Platform-specific storage adapter for reading auth tokens */
  storage: StorageAdapter;
  /** When true, use HttpOnly cookies instead of token query param for WS auth. */
  cookieAuth?: boolean;
  /** Identifies the WS client to the server (sent as query params on the upgrade URL). */
  identity?: ClientIdentity;
  /** Optional callback for showing toast messages (platform-specific, e.g. sonner) */
  onToast?: (message: string, type?: "info" | "error") => void;
  /** Defer initial WS connection while waiting for initial workspace routing. */
  deferConnection?: boolean;
}

export function WSProvider({
  children,
  wsUrl,
  authStore,
  storage,
  cookieAuth,
  identity,
  onToast,
  deferConnection = false,
}: WSProviderProps) {
  const user = authStore((s) => s.user);
  const authenticated = authStore((s) => s.status === "authenticated");
  // Reactive read of the current workspace slug (URL-driven singleton in
  // packages/core/platform/workspace-storage.ts). When the workspace switches,
  // the useEffect below tears down the old WS connection and opens a new one
  // bound to the new workspace slug. SSR snapshot is `null` because this
  // provider only renders client-side under CoreProvider.
  const wsSlug = useSyncExternalStore(
    subscribeToCurrentSlug,
    getCurrentSlug,
    () => null,
  );
  const [wsClient, setWsClient] = useState<WSClient | null>(null);
  const queryClient = useContext(QueryClientContext);

  // Re-evaluate collaboration query polling timers whenever WS connectivity
  // flips so queries immediately fall back to 15s polling on disconnect and
  // stop polling on reconnect without issuing extra refetches.
  useEffect(() => {
    if (!queryClient) return;
    return subscribeRealtimeConnectionState(() => {
      for (const query of queryClient.getQueryCache().findAll({
        predicate: (entry) => entry.queryKey[0] === "collaboration",
      })) {
        for (const observer of query.observers) {
          observer.onQueryUpdate();
        }
      }
    });
  }, [queryClient]);

  // Depend on identity primitives instead of the object reference so a parent
  // re-render that passes a new `{ platform, version, os }` literal does not
  // tear down and reconnect the WS when nothing about the identity actually
  // changed.
  const identityPlatform = identity?.platform;
  const identityVersion = identity?.version;
  const identityOS = identity?.os;

  useEffect(() => {
    if (deferConnection) return;
    if (!authenticated || !user || user.requires_account_setup === true || user.requires_password_change === true) return;

    // In token mode we need a token from storage; in cookie mode the HttpOnly
    // cookie is sent automatically with the WS upgrade request.
    const token = cookieAuth ? null : storage.getItem("multica_token");
    if (!cookieAuth && !token) return;

    const ws = new WSClient(wsUrl, {
      logger: createLogger("ws"),
      cookieAuth,
      identity:
        identityPlatform || identityVersion || identityOS
          ? {
              platform: identityPlatform,
              version: identityVersion,
              os: identityOS,
            }
          : undefined,
    });
    ws.setAuth(token, wsSlug);
    const unsubAuthenticated = ws.onAuthenticated(() => {
      setRealtimeConnectionState(ws, true);
    });
    const unsubDisconnected = ws.onDisconnected(() => {
      setRealtimeConnectionState(ws, false);
    });
    setWsClient(ws);
    ws.connect();
    const unsubscribe = authStore.subscribe((state) => {
      if (!state.user || state.status !== "authenticated") ws.disconnect();
    });

    return () => {
      unsubscribe();
      unsubAuthenticated();
      unsubDisconnected();
      ws.disconnect();
      releaseRealtimeConnectionOwner(ws);
      setWsClient(null);
    };
  }, [
    deferConnection,
    user,
    authenticated,
    authStore,
    wsSlug,
    wsUrl,
    storage,
    cookieAuth,
    identityPlatform,
    identityVersion,
    identityOS,
  ]);

  const stores: RealtimeSyncStores = { authStore };

  // Centralized WS -> store sync (uses state so it re-subscribes when WS changes)
  useRealtimeSync(wsClient, stores, onToast);

  const subscribe = useCallback(
    (event: WSEventType, handler: EventHandler) => {
      if (!wsClient) return () => {};
      return wsClient.on(event, handler);
    },
    [wsClient],
  );

  const onReconnectCb = useCallback(
    (callback: () => void) => {
      if (!wsClient) return () => {};
      return wsClient.onReconnect(callback);
    },
    [wsClient],
  );

  const onAuthenticatedCb = useCallback((callback: () => void) => wsClient?.onAuthenticated(callback) ?? (() => {}), [wsClient]);
  const onDisconnectedCb = useCallback((callback: () => void) => wsClient?.onDisconnected(callback) ?? (() => {}), [wsClient]);
  const subscribeScope = useCallback((scope: WSSubscriptionScope, id: string) => wsClient?.subscribeScope(scope, id) ?? (() => {}), [wsClient]);
  const revalidateScope = useCallback((scope: WSSubscriptionScope, id: string) => { wsClient?.revalidateScope(scope, id); }, [wsClient]);

  return (
    <WSContext.Provider value={{ subscribe, onReconnect: onReconnectCb, onAuthenticated: onAuthenticatedCb, onDisconnected: onDisconnectedCb, subscribeScope, revalidateScope }}>
      {children}
    </WSContext.Provider>
  );
}

export function useWS() {
  const ctx = use(WSContext);
  if (!ctx) throw new Error("useWS must be used within WSProvider");
  return ctx;
}

/** Optional at shared view boundaries that retain HTTP polling without WS. */
export function useOptionalWS() { return use(WSContext); }
