import type { CompletedMatch } from "@/lib/matchStore";
import { DEMO_CLUB_ID } from "@/data/clubs";
import { playerEloSeed, type PlayerEloSeedEntry } from "@/data/playerEloSeed";
import { getCurrentClubId } from "@/lib/currentClub";
import { normalizeName } from "@/lib/playerIdentity";
import { mergeSharedClubData } from "@/lib/sharedClubData";

import { DEFAULT_ELO, ELO_K_FACTOR } from "@/lib/eloConstants";
export { DEFAULT_ELO, ELO_K_FACTOR } from "@/lib/eloConstants";

export type PlayerEloRating = {
  clubId?: string;
  playerId?: string;
  player: string;
  elo: number;
  updatedAt: string | null;
  source?: "seed" | "match";
};

export type EloRatingEvent = {
  clubId?: string;
  matchId: string;
  clubNightId?: string;
  player1: string;
  player2: string;
  winner: string;
  loser: string;
  player1Before: number;
  player2Before: number;
  player1After: number;
  player2After: number;
  player1Delta: number;
  player2Delta: number;
  createdAt: string;
};

const RATINGS_STORAGE_KEY = "hesteng.eloRatings";
const EVENTS_STORAGE_KEY = "hesteng.eloEvents";
const SHARED_CLUB_DATA_API = "/api/shared-club-data";

const PENDING_ELO_KEY = "hesteng.pendingEloEvents.v1";
const PENDING_ELO_PREFIX = "hesteng.pendingEloEvent.v2:";
export function eloEventIdentity(event: Pick<EloRatingEvent, "clubId" | "matchId">) {
  return JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId]);
}
function pendingKey(event: EloRatingEvent) {
  return PENDING_ELO_PREFIX + encodeURIComponent(eloEventIdentity(event));
}
export function getPendingEloEvents(): EloRatingEvent[] {
  if (!canUseStorage()) return [];
  const storage = window.localStorage;
  // Preserve any pending events saved by the first draft implementation.
  const legacy = readStorageArray<EloRatingEvent>(PENDING_ELO_KEY);
  for (const event of legacy) {
    if (!storage.getItem(pendingKey(event))) storage.setItem(pendingKey(event), JSON.stringify(event));
  }
  if (legacy.length) storage.removeItem(PENDING_ELO_KEY);
  const result: EloRatingEvent[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(PENDING_ELO_PREFIX)) continue;
    try {
      const event = JSON.parse(storage.getItem(key) ?? "null") as EloRatingEvent | null;
      if (event?.matchId && pendingKey(event) === key) result.push(event);
    } catch { /* retain unreadable data for recovery */ }
  }
  return result;
}
function queueEloEvent(event: EloRatingEvent) {
  if (canUseStorage()) window.localStorage.setItem(pendingKey(event), JSON.stringify(event));
}
export function sameEloResult(a: EloRatingEvent, b: EloRatingEvent) {
  return eloEventIdentity(a) === eloEventIdentity(b) &&
    a.clubNightId === b.clubNightId &&
    normalizeName(a.winner) === normalizeName(b.winner) &&
    normalizeName(a.player1) === normalizeName(b.player1) &&
    normalizeName(a.player2) === normalizeName(b.player2);
}
function discardPendingEloEvents(predicate: (event: EloRatingEvent) => boolean) {
  if (!canUseStorage()) return;
  for (const event of getPendingEloEvents()) {
    if (predicate(event) && window.localStorage.getItem(pendingKey(event)) === JSON.stringify(event))
      window.localStorage.removeItem(pendingKey(event));
  }
}
function confirmPendingEloEvents(events: EloRatingEvent[]) {
  const confirmed = new Map(events.map(e => [eloEventIdentity(e), e]));
  discardPendingEloEvents(event => {
    const saved = confirmed.get(eloEventIdentity(event));
    return !!saved && sameEloResult(saved, event);
  });
}

function canUseStorage() {
  return typeof window !== "undefined" && !!window.localStorage;
}

function readStorageArray<T>(key: string): T[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStorageArray<T>(key: string, value: T[]) {
  if (!canUseStorage()) return;
  window.localStorage.setItem(key, JSON.stringify(value));
}

function syncEloStateToSharedStore() {
  if (typeof window === "undefined") return;

  const pending = getPendingEloEvents();
  void fetch(SHARED_CLUB_DATA_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      eloRatings: readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY).filter(rating => !pending.some(event => (event.clubId ?? DEMO_CLUB_ID) === (rating.clubId ?? DEMO_CLUB_ID) && [event.player1, event.player2].some(player => normalizeName(player) === normalizeName(rating.player)))),
      eloEvents: getEloEvents().filter(event => !pending.some(item => eloEventIdentity(item) === eloEventIdentity(event))),
    }),
  }).catch(() => undefined);
}

function samePlayer(left: string, right: string) {
  return normalizeName(left) === normalizeName(right);
}

function playerHasRating(player: string, clubId: string, ratings: PlayerEloRating[]) {
  return ratings.some((rating) => (rating.clubId ?? DEMO_CLUB_ID) === clubId && samePlayer(rating.player, player));
}

function playerHasRatingEvent(player: string, clubId: string, events: EloRatingEvent[]) {
  return events.some((event) => (event.clubId ?? DEMO_CLUB_ID) === clubId && (samePlayer(event.player1, player) || samePlayer(event.player2, player)));
}

function seedToRating(seed: PlayerEloSeedEntry): PlayerEloRating {
  return {
    clubId: seed.clubId ?? DEMO_CLUB_ID,
    playerId: seed.playerId,
    player: seed.name,
    elo: seed.elo,
    updatedAt: null,
    source: "seed",
  };
}

function getInitialSeedRatings(clubId = getCurrentClubId()): PlayerEloRating[] {
  return playerEloSeed.filter((seed) => (seed.clubId ?? DEMO_CLUB_ID) === clubId).map(seedToRating);
}

function seedInitialRatings(ratings: PlayerEloRating[], events: EloRatingEvent[], clubId = getCurrentClubId()) {
  const seededRatings = playerEloSeed
    .filter((seed) => (seed.clubId ?? DEMO_CLUB_ID) === clubId)
    .filter((seed) => !playerHasRating(seed.name, clubId, ratings) && !playerHasRatingEvent(seed.name, clubId, events))
    .map(seedToRating);

  return [...ratings, ...seededRatings].sort((a, b) => a.player.localeCompare(b.player));
}

export function getEloRatings(clubId = getCurrentClubId()): PlayerEloRating[] {
  // Recover a queued event if the page stopped between queueing and saving the cache.
  const cachedEvents = readStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY);
  const pending = getPendingEloEvents();
  if (pending.some(event => !cachedEvents.some(saved => eloEventIdentity(saved) === eloEventIdentity(event)))) {
    const cachedRatings = readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY);
    // A crash can occur after writing ratings but before writing their event.
    // Restore the before-value for the affected rating if that event is missing.
    const missing = pending.filter(event => !cachedEvents.some(saved => eloEventIdentity(saved) === eloEventIdentity(event)));
    const repairedRatings = cachedRatings.map(rating => {
      const event = missing.find(event => (event.clubId ?? DEMO_CLUB_ID) === (rating.clubId ?? DEMO_CLUB_ID) &&
        rating.updatedAt === event.createdAt && (normalizeName(rating.player) === normalizeName(event.player1) || normalizeName(rating.player) === normalizeName(event.player2)));
      return event ? { ...rating, elo: normalizeName(rating.player) === normalizeName(event.player1) ? event.player1Before : event.player2Before } : rating;
    });
    const rebuilt = mergeSharedClubData({ eloRatings: repairedRatings, eloEvents: cachedEvents }, { eloEvents: pending });
    writeStorageArray(RATINGS_STORAGE_KEY, rebuilt.eloRatings);
    writeStorageArray(EVENTS_STORAGE_KEY, rebuilt.eloEvents);
  }
  const storedRatings = readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY);
  const migratedRatings = storedRatings.map((rating) => ({
    ...rating,
    clubId: rating.clubId ?? DEMO_CLUB_ID,
  }));
  const seededRatings = seedInitialRatings(migratedRatings, getEloEvents(), clubId);

  if (JSON.stringify(seededRatings) !== JSON.stringify(storedRatings)) {
    writeStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY, seededRatings);
  }

  return seededRatings.filter((rating) => (rating.clubId ?? DEMO_CLUB_ID) === clubId);
}

export function getEloEvents(): EloRatingEvent[] {
  const events = new Map(getPendingEloEvents().map(event => [eloEventIdentity(event), event]));
  for (const event of readStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY)) events.set(eloEventIdentity(event), event);
  return [...events.values()].map(event => ({ ...event, clubId: event.clubId ?? DEMO_CLUB_ID })).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

export function getEloStateForSync() {
  return {
    eloRatings: readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY).map((rating) => ({
      ...rating,
      clubId: rating.clubId ?? DEMO_CLUB_ID,
    })),
    eloEvents: getEloEvents(),
  };
}

export function replaceEloStateFromSharedState(input: { eloRatings?: PlayerEloRating[]; eloEvents?: EloRatingEvent[] }) {
  const pending = getPendingEloEvents();
  const next = pending.length ? mergeSharedClubData(input, { eloEvents: pending }) : input;
  writeStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY, next.eloRatings ?? []);
  writeStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY, next.eloEvents ?? []);
  // Only actual server results, not provisional recomputation, acknowledge events.
  confirmPendingEloEvents(input.eloEvents ?? []);
}

export function getPlayerElo(player: string, clubId = getCurrentClubId()): PlayerEloRating {
  return getEloRatings(clubId).find((rating) => samePlayer(rating.player, player)) ?? {
    clubId,
    player,
    elo: DEFAULT_ELO,
    updatedAt: null,
  };
}

function expectedScore(ratingA: number, ratingB: number) {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

function calculateEloEvent(baseEvent: EloRatingEvent, player1Before: number, player2Before: number): EloRatingEvent {
  const player1Score = samePlayer(baseEvent.winner, baseEvent.player1) ? 1 : 0;
  const player1Expected = expectedScore(player1Before, player2Before);
  const player1Delta = Math.round(ELO_K_FACTOR * (player1Score - player1Expected));
  const player2Delta = -player1Delta;

  return {
    ...baseEvent,
    player1Before,
    player2Before,
    player1After: player1Before + player1Delta,
    player2After: player2Before + player2Delta,
    player1Delta,
    player2Delta,
  };
}

function getMatchPlayers(match: CompletedMatch) {
  const loser = match.winner === match.player1 ? match.player2 : match.player1;
  return { player1: match.player1, player2: match.player2, winner: match.winner, loser };
}

export function applyEloForCompletedMatch(match: CompletedMatch): EloRatingEvent {
  const clubId = match.clubId ?? DEMO_CLUB_ID;
  const existingEvent = getEloEvents().find((event) => event.matchId === match.id && (event.clubId ?? DEMO_CLUB_ID) === clubId);
  if (existingEvent) { getEloRatings(clubId); return existingEvent; }

  const { player1, player2, winner, loser } = getMatchPlayers(match);
  const ratings = getEloRatings(clubId);
  const allRatings = readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY).map((rating) => ({
    ...rating,
    clubId: rating.clubId ?? DEMO_CLUB_ID,
  }));
  const player1Rating = ratings.find((rating) => samePlayer(rating.player, player1));
  const player2Rating = ratings.find((rating) => samePlayer(rating.player, player2));
  const player1Before = player1Rating?.elo ?? DEFAULT_ELO;
  const player2Before = player2Rating?.elo ?? DEFAULT_ELO;
  const player1Score = winner === player1 ? 1 : 0;
  const player1Expected = expectedScore(player1Before, player2Before);
  const player1Delta = Math.round(ELO_K_FACTOR * (player1Score - player1Expected));
  const player2Delta = -player1Delta;
  const createdAt = new Date().toISOString();

  const event: EloRatingEvent = {
    clubId,
    matchId: match.id,
    clubNightId: match.clubNightId,
    player1,
    player2,
    winner,
    loser,
    player1Before,
    player2Before,
    player1After: player1Before + player1Delta,
    player2After: player2Before + player2Delta,
    player1Delta,
    player2Delta,
    createdAt,
  };

  queueEloEvent(event);
  const withoutPlayers = allRatings.filter((rating) => (
    (rating.clubId ?? DEMO_CLUB_ID) !== clubId ||
    (!samePlayer(rating.player, player1) && !samePlayer(rating.player, player2))
  ));
  const updatedPlayer1: PlayerEloRating = {
    clubId,
    playerId: player1Rating?.playerId,
    player: player1,
    elo: event.player1After,
    updatedAt: createdAt,
    source: "match",
  };
  const updatedPlayer2: PlayerEloRating = {
    clubId,
    playerId: player2Rating?.playerId,
    player: player2,
    elo: event.player2After,
    updatedAt: createdAt,
    source: "match",
  };

  writeStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY, [
    ...withoutPlayers,
    updatedPlayer1,
    updatedPlayer2,
  ].sort((a, b) => a.player.localeCompare(b.player)));
  writeStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY, [event, ...getEloEvents().filter(item => eloEventIdentity(item) !== eloEventIdentity(event))]);
  // The polling sync submits queued events only after the completed match is present on the server.

  return event;
}

export function calculateEveningEloDeltas(matchIds: string[]): Map<string, number> {
  const ids = new Set(matchIds);
  const deltas = new Map<string, number>();

  getEloEvents().forEach((event) => {
    if (!ids.has(event.matchId)) return;
    deltas.set(event.player1, (deltas.get(event.player1) ?? 0) + event.player1Delta);
    deltas.set(event.player2, (deltas.get(event.player2) ?? 0) + event.player2Delta);
  });

  return deltas;
}

export function calculateClubNightEloDeltas(clubNightId: string, fallbackMatchIds: string[] = []): Map<string, number> {
  const deltas = new Map<string, number>();
  const fallbackIds = new Set(fallbackMatchIds);

  getEloEvents().forEach((event) => {
    if (event.clubNightId !== clubNightId && !fallbackIds.has(event.matchId)) return;
    deltas.set(event.player1, (deltas.get(event.player1) ?? 0) + event.player1Delta);
    deltas.set(event.player2, (deltas.get(event.player2) ?? 0) + event.player2Delta);
  });

  return deltas;
}

export function calculateClubNightEloDeltasInClub(clubId: string, clubNightId: string, fallbackMatchIds: string[] = []): Map<string, number> {
  const deltas = new Map<string, number>();
  const fallbackIds = new Set(fallbackMatchIds);

  getEloEvents().forEach((event) => {
    if ((event.clubId ?? DEMO_CLUB_ID) !== clubId) return;
    if (event.clubNightId !== clubNightId && !fallbackIds.has(event.matchId)) return;
    deltas.set(event.player1, (deltas.get(event.player1) ?? 0) + event.player1Delta);
    deltas.set(event.player2, (deltas.get(event.player2) ?? 0) + event.player2Delta);
  });

  return deltas;
}

export function removeEloEventsForClubNightAndRebuildRatings(clubNightId: string, fallbackMatchIds: string[] = []): EloRatingEvent[] {
  const fallbackIds = new Set(fallbackMatchIds);
  const matchIds = getEloEvents()
    .filter((event) => event.clubNightId === clubNightId || fallbackIds.has(event.matchId))
    .map((event) => event.matchId);

  return removeEloEventsAndRebuildRatings(matchIds);
}

export function removeEloEventsForClubNightInClubAndRebuildRatings(clubId: string, clubNightId: string, fallbackMatchIds: string[] = []): EloRatingEvent[] {
  const fallbackIds = new Set(fallbackMatchIds);
  const matchIds = getEloEvents()
    .filter((event) => (event.clubId ?? DEMO_CLUB_ID) === clubId)
    .filter((event) => event.clubNightId === clubNightId || fallbackIds.has(event.matchId))
    .map((event) => event.matchId);

  return removeEloEventsAndRebuildRatings(matchIds, clubId);
}

export function removeEloEventsAndRebuildRatings(matchIds: string[], clubId = getCurrentClubId()): EloRatingEvent[] {
  const ids = new Set(matchIds);
  discardPendingEloEvents(event => (event.clubId ?? DEMO_CLUB_ID) === clubId && ids.has(event.matchId));
  const remainingEvents = getEloEvents()
    .filter((event) => (event.clubId ?? DEMO_CLUB_ID) === clubId)
    .filter((event) => !ids.has(event.matchId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const ratingMap = new Map<string, PlayerEloRating>();

  getInitialSeedRatings(clubId).forEach((rating) => {
    ratingMap.set(normalizeName(rating.player), rating);
  });

  const rebuiltEvents = remainingEvents.map((event) => {
    const player1Key = normalizeName(event.player1);
    const player2Key = normalizeName(event.player2);
    const player1Rating = ratingMap.get(player1Key);
    const player2Rating = ratingMap.get(player2Key);
    const rebuilt = calculateEloEvent(
      event,
      player1Rating?.elo ?? DEFAULT_ELO,
      player2Rating?.elo ?? DEFAULT_ELO
    );

    ratingMap.set(player1Key, {
      clubId,
      playerId: player1Rating?.playerId,
      player: event.player1,
      elo: rebuilt.player1After,
      updatedAt: rebuilt.createdAt,
      source: "match",
    });
    ratingMap.set(player2Key, {
      clubId,
      playerId: player2Rating?.playerId,
      player: event.player2,
      elo: rebuilt.player2After,
      updatedAt: rebuilt.createdAt,
      source: "match",
    });

    return rebuilt;
  });

  writeStorageArray<PlayerEloRating>(
    RATINGS_STORAGE_KEY,
    [
      ...readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY)
        .map((rating) => ({ ...rating, clubId: rating.clubId ?? DEMO_CLUB_ID }))
        .filter((rating) => (rating.clubId ?? DEMO_CLUB_ID) !== clubId),
      ...ratingMap.values(),
    ].sort((a, b) => a.player.localeCompare(b.player))
  );
  writeStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY, [
    ...getEloEvents().filter((event) => (event.clubId ?? DEMO_CLUB_ID) !== clubId),
    ...rebuiltEvents,
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  syncEloStateToSharedStore();

  return rebuiltEvents;
}

export function resetEloRatingsToSeedForClub(clubId = getCurrentClubId()): PlayerEloRating[] {
  discardPendingEloEvents(event => (event.clubId ?? DEMO_CLUB_ID) === clubId);
  const ratingsForOtherClubs = readStorageArray<PlayerEloRating>(RATINGS_STORAGE_KEY)
    .map((rating) => ({ ...rating, clubId: rating.clubId ?? DEMO_CLUB_ID }))
    .filter((rating) => (rating.clubId ?? DEMO_CLUB_ID) !== clubId);
  const eventsForOtherClubs = getEloEvents()
    .filter((event) => (event.clubId ?? DEMO_CLUB_ID) !== clubId);
  const seedRatings = getInitialSeedRatings(clubId);

  writeStorageArray<PlayerEloRating>(
    RATINGS_STORAGE_KEY,
    [...ratingsForOtherClubs, ...seedRatings].sort((a, b) => a.player.localeCompare(b.player))
  );
  writeStorageArray<EloRatingEvent>(EVENTS_STORAGE_KEY, eventsForOtherClubs);
  syncEloStateToSharedStore();

  return seedRatings;
}
