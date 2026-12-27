import type { CompletedMatch } from "@/lib/matchStore";

const PREFIX = "hesteng.pendingCompletedMatch.v1:";
const API = "/api/club-night-state";

function key(match: CompletedMatch) {
  // Match IDs are globally unique in the current club-night store.
  return PREFIX + encodeURIComponent(match.id);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).filter(k => record[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ":" + canonical(record[k])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function sameMatch(a: CompletedMatch, b: CompletedMatch) {
  return canonical(a) === canonical(b);
}

export function createCompletedMatchOutbox(
  storage: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">,
  send: (match: CompletedMatch) => Promise<boolean>,
) {
  let inFlight: Promise<void> | null = null;

  function pending(): CompletedMatch[] {
    const matches: CompletedMatch[] = [];
    for (let i = 0; i < storage.length; i++) {
      const storageKey = storage.key(i);
      if (!storageKey?.startsWith(PREFIX)) continue;
      const raw = storage.getItem(storageKey);
      if (!raw) continue;
      try {
        const match = JSON.parse(raw) as CompletedMatch;
        if (match?.id && key(match) === storageKey) matches.push(match);
      } catch {
        // Retain unreadable records for recovery; never silently delete them.
      }
    }
    return matches;
  }

  function enqueue(match: CompletedMatch) {
    // Store before starting the request. Separate keys avoid overwriting
    // unrelated matches queued by another board or tab.
    storage.setItem(key(match), JSON.stringify(match));
  }

  function discard(matchIds: string[]) {
    for (const id of matchIds) storage.removeItem(PREFIX + encodeURIComponent(id));
  }

  // Called only after the actual server snapshot has been written to local history.
  function confirm(serverMatches: CompletedMatch[]) {
    const server = new Map(serverMatches.map(match => [match.id, match]));
    for (const match of pending()) {
      const saved = server.get(match.id);
      if (!saved || !sameMatch(saved, match)) continue;
      const latest = storage.getItem(key(match));
      // Do not remove a changed result created while a request was in flight.
      if (latest === JSON.stringify(match)) storage.removeItem(key(match));
    }
  }

  function flush() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      // Failure, HTTP errors and even successful POSTs keep the result queued.
      // Only a subsequent authoritative server snapshot clears it.
      await Promise.all(pending().map(async match => {
        try { await send(match); } catch { /* retry on next sync */ }
      }));
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  return { pending, enqueue, discard, confirm, flush };
}

let browserOutbox: ReturnType<typeof createCompletedMatchOutbox> | undefined;
export function getCompletedMatchOutbox() {
  if (typeof window === "undefined") return undefined;
  return browserOutbox ??= createCompletedMatchOutbox(window.localStorage, async match => {
    const response = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "completedMatch", completedMatch: match }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  });
}
