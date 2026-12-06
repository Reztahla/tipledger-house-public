/**
 * The browser's current auth session, as a generation counter plus the active
 * user. Work started under one session compares against it before acting on a
 * result, and can register an AbortController to be aborted when it ends.
 */
let generation = 0;
let activeUserId: string | null = null;
let activeSessionId: string | null = null;
const inFlight = new Set<AbortController>();

export type AuthTransition = {
  generation: number;
  previousUserId: string | null;
  userId: string | null;
  /** True when this event ended the previous session. */
  changed: boolean;
};

/**
 * Records an auth event. A sign-out (this tab's, another tab's, or an expired
 * session), account change, or a new session for the same account starts a
 * new generation and aborts everything
 * registered. An event that re-confirms the same user, such as a token refresh
 * or the sign-in Supabase re-emits when a tab regains focus, does not.
 */
export function recordAuthSession(event: string, userId: string | null, sessionId?: string | null): AuthTransition {
  const previousUserId = activeUserId;
  const changed = event === 'SIGNED_OUT' || userId !== previousUserId
    || (activeSessionId !== null && sessionId != null && sessionId !== activeSessionId);
  if (sessionId !== undefined || changed) {
    activeSessionId = event === 'SIGNED_OUT' || userId === null ? null : sessionId ?? null;
  }
  if (changed) {
    generation += 1;
    activeUserId = event === 'SIGNED_OUT' ? null : userId;
    const controllers = [...inFlight];
    inFlight.clear();
    for (const controller of controllers) {
      controller.abort();
    }
  }
  return { generation, previousUserId, userId: activeUserId, changed };
}

export function currentAuthGeneration(): number {
  return generation;
}

export function currentAuthUserId(): string | null {
  return activeUserId;
}

export function currentAuthSessionId(): string | null {
  return activeSessionId;
}

/** Reads the stable session claim from the access token Supabase supplied. */
export function authSessionIdFromToken(token: string | undefined): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(globalThis.atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as { session_id?: unknown } | null;
    return typeof claims?.session_id === 'string' && claims.session_id ? claims.session_id : null;
  } catch {
    return null;
  }
}

/** Whether `userId` is signed in and no auth transition has happened since `startGeneration`. */
export function isCurrentAuthSession(startGeneration: number, userId: string | null): boolean {
  return userId !== null && startGeneration === generation && userId === activeUserId;
}

/** Aborts `controller` on the next auth transition. Returns a function that stops tracking it. */
export function registerInFlight(controller: AbortController): () => void {
  inFlight.add(controller);
  return () => {
    inFlight.delete(controller);
  };
}
