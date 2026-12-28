"use client";

import { getEloStateForSync, replaceEloStateFromSharedState, getPendingEloEvents, eloEventIdentity, sameEloResult } from "@/lib/eloRatingEngine";
import { DEMO_CLUB_ID } from "@/data/clubs";
import { normalizeName } from "@/lib/playerIdentity";
import type { CompletedMatch } from "@/lib/matchStore";
import { getLiveActiveSnapshotsForSync, replaceLiveActiveSnapshotsFromSharedState } from "@/lib/liveActiveEngine";
import { getPlayerAliasStateForSync, replacePlayerAliasesFromSharedState } from "@/lib/playerAliasStore";
import {
  getCustomPlayersStateForSync,
  getPlayerBoardNeedsStateForSync,
  replaceCustomPlayersFromSharedState,
  replacePlayerBoardNeedsFromSharedState,
} from "@/lib/playerRegistry";
import {
  hasSharedClubData,
  normalizeSharedClubDataState,
  type SharedClubDataState,
} from "@/lib/sharedClubData";

const SHARED_CLUB_DATA_API = "/api/shared-club-data";
const SHARED_CLUB_DATA_MIGRATION_KEY = "hesteng.sharedClubDataMigrated.v1";

function canUseStorage() {
  return typeof window !== "undefined" && !!window.localStorage;
}

function hasMigratedLocalSharedClubData() {
  if (!canUseStorage()) return true;
  return window.localStorage.getItem(SHARED_CLUB_DATA_MIGRATION_KEY) === "true";
}

function markLocalSharedClubDataMigrated() {
  if (!canUseStorage()) return;
  window.localStorage.setItem(SHARED_CLUB_DATA_MIGRATION_KEY, "true");
}

function collectLocalSharedClubData(): SharedClubDataState {
  const eloState = getEloStateForSync();

  return normalizeSharedClubDataState({
    ...eloState,
    liveActiveSnapshots: getLiveActiveSnapshotsForSync(),
    playerBoardNeeds: getPlayerBoardNeedsStateForSync(),
    playerAliases: getPlayerAliasStateForSync(),
    customPlayers: getCustomPlayersStateForSync(),
  });
}

function replaceLocalSharedClubData(state: SharedClubDataState) {
  replaceEloStateFromSharedState({
    eloRatings: state.eloRatings,
    eloEvents: state.eloEvents,
  });
  replaceLiveActiveSnapshotsFromSharedState(state.liveActiveSnapshots);
  replacePlayerBoardNeedsFromSharedState(state.playerBoardNeeds);
  replacePlayerAliasesFromSharedState(state.playerAliases);
  replaceCustomPlayersFromSharedState(state.customPlayers);
}

async function postSharedClubData(state: Partial<SharedClubDataState>) {
  const response = await fetch(SHARED_CLUB_DATA_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...state, mode: "merge" }),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) return null;
  return normalizeSharedClubDataState(await response.json());
}

let inFlight: Promise<SharedClubDataState | null> | null = null;

async function syncOnce() {
  const response = await fetch(SHARED_CLUB_DATA_API, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  let serverState = normalizeSharedClubDataState(await response.json());
  const localState = collectLocalSharedClubData();

  if (!hasMigratedLocalSharedClubData() && hasSharedClubData(localState)) {
    const pendingIds = new Set(getPendingEloEvents().map(eloEventIdentity));
    // Migrate old state without bypassing the match confirmation gate for newly queued events.
    const savedState = await postSharedClubData({
      ...localState, eloEvents: localState.eloEvents.filter(event => !pendingIds.has(eloEventIdentity(event))),
      eloRatings: localState.eloRatings.filter(rating => rating.source === "seed" || !getPendingEloEvents().some(event => (event.clubId ?? DEMO_CLUB_ID) === (rating.clubId ?? DEMO_CLUB_ID) && [event.player1, event.player2].some(player => normalizeName(player) === normalizeName(rating.player)))),
    });
    if (savedState) {
      serverState = savedState;
      markLocalSharedClubDataMigrated();
    } else { return null; }
  }

  replaceLocalSharedClubData(serverState);
  const pending = getPendingEloEvents();
  if (!pending.length) return serverState;

  // A queued ELO result is eligible for delivery only once the server has the corresponding match.
  const matchesResponse = await fetch("/api/club-night-state", {
    cache: "no-store", signal: AbortSignal.timeout(8000)
  });
  if (!matchesResponse.ok) return serverState;
  const snapshot = await matchesResponse.json() as { completedMatches?: CompletedMatch[] };
  const matches = new Map((snapshot.completedMatches ?? []).map(match => [
    eloEventIdentity({ clubId: match.clubId ?? DEMO_CLUB_ID, matchId: match.id }), match
  ]));
  const known = new Map(serverState.eloEvents.map(event => [eloEventIdentity(event), event]));
  const ready = pending.filter(event => {
    const existing = known.get(eloEventIdentity(event));
    if (existing) return sameEloResult(existing, event);
    const match = matches.get(eloEventIdentity(event));
    return !!match && match.status === "finished" && !!match.clubNightId &&
      match.clubNightId === event.clubNightId &&
      normalizeName(match.player1) === normalizeName(event.player1) &&
      normalizeName(match.player2) === normalizeName(event.player2) &&
      normalizeName(match.winner) === normalizeName(event.winner);
  });
  if (!ready.length) return serverState;
  const saved = await postSharedClubData({ eloEvents: ready });
  if (saved) {
    replaceLocalSharedClubData(saved);
    return saved;
  }
  return serverState;
}

export function syncSharedClubDataFromServer() {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (inFlight) return inFlight;
  inFlight = syncOnce().finally(() => { inFlight = null; });
  return inFlight;
}
