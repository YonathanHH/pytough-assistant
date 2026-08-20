/**
 * Stable per-browser session id for conversation memory.
 *
 * Kept in `localStorage` rather than a cookie because nothing server-side needs it
 * before the first request, and because it should survive a restart — that persistence
 * is the whole point of memory. Losing it does not lose the memories: they are still in
 * LanceDB and still recalled, they simply stop being labelled "earlier in this
 * conversation".
 */

const KEY = "pytough-assistant.sessionId";

export function getSessionId(): string {
  if (typeof window === "undefined") return "";

  try {
    const existing = window.localStorage.getItem(KEY);
    // Must match the server's validation, or the turn is silently not remembered.
    if (existing && /^[\w-]{1,64}$/.test(existing)) return existing;

    const created = crypto.randomUUID();
    window.localStorage.setItem(KEY, created);
    return created;
  } catch {
    // Private browsing or blocked storage: fall back to a per-tab id so memory still
    // works within this tab, just not across reloads.
    return crypto.randomUUID();
  }
}

/** Starts a new conversation without deleting anything already remembered. */
export function rotateSessionId(): string {
  const created = crypto.randomUUID();
  try {
    window.localStorage.setItem(KEY, created);
  } catch {
    /* storage unavailable; the caller still gets a usable id */
  }
  return created;
}
