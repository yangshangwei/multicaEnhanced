type Listener = () => void;

let activeOwner: object | null = null;
let realtimeConnected = false;
const degradedSubscriptions = new Set<object>();
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One listener error must not prevent other observers from updating timers.
    }
  }
}

/** Read-only check for whether the active WebSocket connection is authenticated. */
export function isRealtimeConnected(): boolean {
  return realtimeConnected;
}

/**
 * True when the WebSocket connection is authenticated and no active collaboration
 * subscription has degraded to HTTP polling (e.g., old server `unknown_scope` or
 * transient `lookup_failed` subscribe errors).
 */
export function isCollaborationRealtimeActive(): boolean {
  return realtimeConnected && degradedSubscriptions.size === 0;
}

export function subscribeRealtimeConnectionState(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setRealtimeConnectionState(owner: object, connected: boolean): void {
  if (connected) {
    activeOwner = owner;
  } else if (activeOwner !== null && activeOwner !== owner) {
    return;
  }
  if (realtimeConnected === connected) return;
  realtimeConnected = connected;
  notify();
}

export function releaseRealtimeConnectionOwner(owner: object): void {
  if (activeOwner !== owner) return;
  activeOwner = null;
  if (!realtimeConnected) return;
  realtimeConnected = false;
  notify();
}

export function setCollaborationSubscriptionDegraded(owner: object, degraded: boolean): void {
  const had = degradedSubscriptions.has(owner);
  if (degraded === had) return;
  if (degraded) degradedSubscriptions.add(owner);
  else degradedSubscriptions.delete(owner);
  notify();
}
