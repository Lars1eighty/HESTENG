import { DEMO_CLUB_ID } from "@/data/clubs";
import { normalizeName } from "@/lib/playerIdentity";
import { getPlayerRegistry } from "@/lib/playerRegistry";
import { getCompletedMatchOutbox } from "@/lib/completedMatchOutbox";

export type CompletedPlayerStats = {
  playerId?: string;
  name: string;
  legs: number;
  totalScored: number;
  entries: number;
  darts?: number;
  average: number;
  hundredPlus?: number;
  oneFortyPlus?: number;
  checkouts: number;
  checkoutAttempts: number;
  checkoutPercent: number;
  highestCheckout?: number;
  highCheckouts?: number[];
  oneEighties: number;
  fastestLegDarts: number | null;
  fastLegDarts?: number[];
};

export type CompletedMatch = {
  id: string;
  clubId?: string;
  clubNightId?: string;
  player1: string;
  player1Id?: string;
  player2: string;
  player2Id?: string;
  winner: string;
  score1: number;
  score2: number;
  bestOfLegs: number;
  scoringMode?: "total" | "dart-by-dart";
  board: number | null;
  pool: string | null;
  round: number | null;
  status: "finished";
  startedAt?: string;
  completedAt?: string;
  finishedAt: string;
  durationSeconds?: number;
  legsPlayed?: number;
  avgSecondsPerLeg?: number;
  timingSource?: "hesteng-scorer" | "dartconnect-recap";
  players: [CompletedPlayerStats, CompletedPlayerStats];
};

const STORAGE_KEY = "hesteng.completedMatches";

function canUseStorage() {
  return typeof window !== "undefined" && !!window.localStorage;
}

export function flushPendingCompletedMatches() {
  return getCompletedMatchOutbox()?.flush() ?? Promise.resolve();
}

export function hasPendingCompletedMatches() {
  return (getCompletedMatchOutbox()?.pending().length ?? 0) > 0;
}

function getCompletedTimestamp(match: CompletedMatch) {
  return match.completedAt ?? match.finishedAt ?? "";
}

function attachStablePlayerIds(match: CompletedMatch): CompletedMatch {
  const registry = getPlayerRegistry(match.clubId);
  const idsByName = new Map(registry.map((player) => [normalizeName(player.name), player.id]));
  const player1Id = match.player1Id ?? idsByName.get(normalizeName(match.player1));
  const player2Id = match.player2Id ?? idsByName.get(normalizeName(match.player2));

  return {
    ...match,
    player1Id,
    player2Id,
    players: [
      { ...match.players[0], playerId: match.players[0].playerId ?? player1Id },
      { ...match.players[1], playerId: match.players[1].playerId ?? player2Id },
    ],
  };
}

function readCachedCompletedMatches(): CompletedMatch[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getCompletedMatches(): CompletedMatch[] {
  const byId = new Map(readCachedCompletedMatches().map(match => [match.id, match]));
  for (const match of getCompletedMatchOutbox()?.pending() ?? []) byId.set(match.id, match);
  return [...byId.values()].sort((a, b) => getCompletedTimestamp(b).localeCompare(getCompletedTimestamp(a)));
}

function withClubId(match: CompletedMatch, clubId: string): CompletedMatch {
  return {
    ...match,
    clubId: match.clubId ?? clubId,
  };
}

export function getCompletedMatchesForClub(clubId: string): CompletedMatch[] {
  return getCompletedMatches()
    .map((match) => withClubId(match, DEMO_CLUB_ID))
    .filter((match) => match.clubId === clubId);
}

export function saveCompletedMatch(match: CompletedMatch): CompletedMatch[] {
  const completedMatch = attachStablePlayerIds(match);
  const outbox = getCompletedMatchOutbox();
  outbox?.enqueue(completedMatch);
  const matches = getCompletedMatches().filter((item) => item.id !== completedMatch.id);
  const next = [completedMatch, ...matches];
  if (canUseStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
  void flushPendingCompletedMatches();
  return next;
}

export function replaceCompletedMatchesFromSharedState(matches: CompletedMatch[], confirmPending = true) {
  if (!canUseStorage()) return;
  const current = readCachedCompletedMatches();
  const outbox = getCompletedMatchOutbox();
  const byId = new Map<string, CompletedMatch>();

  matches.forEach((match) => {
    if (!match?.id) return;
    const existing = byId.get(match.id);
    if (!existing || getCompletedTimestamp(match).localeCompare(getCompletedTimestamp(existing)) >= 0) {
      byId.set(match.id, match);
    }
  });

  for (const match of outbox?.pending() ?? []) byId.set(match.id, match);
  const next = [...byId.values()].sort((a, b) => getCompletedTimestamp(b).localeCompare(getCompletedTimestamp(a)));
  if (JSON.stringify(current) !== JSON.stringify(next)) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
  if (confirmPending) outbox?.confirm(matches);
}

export function getCompletedMatch(id: string): CompletedMatch | null {
  return getCompletedMatches().find((match) => match.id === id) ?? null;
}

export function getCompletedMatchInClub(clubId: string, id: string): CompletedMatch | null {
  const match = getCompletedMatch(id);
  if (!match) return null;
  const matchClubId = match.clubId ?? DEMO_CLUB_ID;
  return matchClubId === clubId ? withClubId(match, clubId) : null;
}

export function getCompletedMatchesForClubNight(clubNightId: string, matchIds: string[] = []): CompletedMatch[] {
  const ids = new Set(matchIds);
  return getCompletedMatches().filter((match) => match.clubNightId === clubNightId || ids.has(match.id));
}

export function getCompletedMatchesForClubNightInClub(clubId: string, clubNightId: string, matchIds: string[] = []): CompletedMatch[] {
  const ids = new Set(matchIds);
  return getCompletedMatches()
    .map((match) => withClubId(match, match.clubId ?? DEMO_CLUB_ID))
    .filter((match) => match.clubId === clubId && (match.clubNightId === clubNightId || ids.has(match.id)));
}

export function deleteCompletedMatches(matchIds: string[]): CompletedMatch[] {
  const ids = new Set(matchIds);
  getCompletedMatchOutbox()?.discard(matchIds);
  const next = getCompletedMatches().filter((match) => !ids.has(match.id));
  if (canUseStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
  return next;
}

export function deleteCompletedMatchesForClubNight(clubNightId: string, fallbackMatchIds: string[] = []): CompletedMatch[] {
  const matchIds = getCompletedMatchesForClubNight(clubNightId, fallbackMatchIds).map((match) => match.id);
  return deleteCompletedMatches(matchIds);
}

export function deleteCompletedMatchesForClubNightInClub(clubId: string, clubNightId: string, fallbackMatchIds: string[] = []): CompletedMatch[] {
  const matchIds = getCompletedMatchesForClubNightInClub(clubId, clubNightId, fallbackMatchIds).map((match) => match.id);
  return deleteCompletedMatches(matchIds);
}

export function deleteCompletedMatchesForClub(clubId: string): CompletedMatch[] {
  getCompletedMatchOutbox()?.discard(getCompletedMatchesForClub(clubId).map(match => match.id));
  const next = getCompletedMatches()
    .map((match) => withClubId(match, match.clubId ?? DEMO_CLUB_ID))
    .filter((match) => match.clubId !== clubId);

  if (canUseStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }

  return next;
}
