import { DEMO_CLUB_ID } from "@/data/clubs";
import { playerEloSeed } from "@/data/playerEloSeed";
import { DEFAULT_ELO, ELO_K_FACTOR } from "@/lib/eloConstants";
import type { PlayerEloRating, EloRatingEvent } from "@/lib/eloRatingEngine";
import type { LiveActiveSnapshot } from "@/lib/liveActiveEngine";
import type { PlayerAliasMapping } from "@/lib/playerAliasStore";
import { normalizeName, type PlayerProfile } from "@/lib/playerIdentity";
import type { PlayerBoardNeedsState } from "@/lib/playerRegistry";

export type SharedClubDataState = {
  version: 1;
  eloRatings: PlayerEloRating[];
  eloEvents: EloRatingEvent[];
  liveActiveSnapshots: LiveActiveSnapshot[];
  playerBoardNeeds: PlayerBoardNeedsState;
  playerAliases: Record<string, PlayerAliasMapping[]>;
  customPlayers: Record<string, PlayerProfile[]>;
  updatedAt: string;
};

export const EMPTY_SHARED_CLUB_DATA_STATE: SharedClubDataState = {
  version: 1,
  eloRatings: [],
  eloEvents: [],
  liveActiveSnapshots: [],
  playerBoardNeeds: {},
  playerAliases: {},
  customPlayers: {},
  updatedAt: new Date(0).toISOString(),
};

function ratingKey(rating: PlayerEloRating) {
  return `${rating.clubId ?? DEMO_CLUB_ID}:${normalizeName(rating.player)}`;
}

function eventKey(event: EloRatingEvent) {
  return `${event.clubId ?? DEMO_CLUB_ID}:${event.matchId}`;
}

function snapshotKey(snapshot: LiveActiveSnapshot) {
  return `${snapshot.clubId}:${snapshot.clubNightId}`;
}

function aliasKey(alias: PlayerAliasMapping) {
  return `${alias.clubId}:${alias.normalizedAlias || normalizeName(alias.alias)}`;
}

export function normalizeSharedClubDataState(input: Partial<SharedClubDataState>): SharedClubDataState {
  const ratings = new Map<string, PlayerEloRating>();
  const events = new Map<string, EloRatingEvent>();
  const snapshots = new Map<string, LiveActiveSnapshot>();
  const aliasesByClub: Record<string, PlayerAliasMapping[]> = {};
  const aliases = new Map<string, PlayerAliasMapping>();
  const customPlayers: Record<string, PlayerProfile[]> = {};

  (Array.isArray(input.eloRatings) ? input.eloRatings : []).forEach((rating) => {
    if (!rating?.player) return;
    ratings.set(ratingKey(rating), {
      ...rating,
      clubId: rating.clubId ?? DEMO_CLUB_ID,
    });
  });

  (Array.isArray(input.eloEvents) ? input.eloEvents : []).forEach((event) => {
    if (!event?.matchId) return;
    events.set(eventKey(event), {
      ...event,
      clubId: event.clubId ?? DEMO_CLUB_ID,
    });
  });

  (Array.isArray(input.liveActiveSnapshots) ? input.liveActiveSnapshots : []).forEach((snapshot) => {
    if (!snapshot?.clubId || !snapshot.clubNightId) return;
    snapshots.set(snapshotKey(snapshot), snapshot);
  });

  Object.entries(input.playerAliases ?? {}).forEach(([clubId, clubAliases]) => {
    if (!Array.isArray(clubAliases)) return;
    clubAliases.forEach((alias) => {
      if (!alias?.alias || !alias.playerId) return;
      aliases.set(aliasKey(alias), {
        ...alias,
        clubId: alias.clubId ?? clubId,
        normalizedAlias: alias.normalizedAlias || normalizeName(alias.alias),
      });
    });
  });

  Object.entries(input.customPlayers ?? {}).forEach(([clubId, players]) => {
    if (!Array.isArray(players)) return;
    const uniquePlayers = new Map<string, PlayerProfile>();
    players.forEach((player) => {
      if (!player?.id || !player.name) return;
      uniquePlayers.set(player.id, player);
    });
    customPlayers[clubId] = [...uniquePlayers.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  [...aliases.values()].forEach((alias) => {
    aliasesByClub[alias.clubId] = [...(aliasesByClub[alias.clubId] ?? []), alias];
  });

  Object.keys(aliasesByClub).forEach((clubId) => {
    aliasesByClub[clubId] = aliasesByClub[clubId].sort((a, b) =>
      a.canonicalName.localeCompare(b.canonicalName) || a.alias.localeCompare(b.alias)
    );
  });

  return {
    version: 1,
    eloRatings: [...ratings.values()].sort((a, b) => (a.clubId ?? "").localeCompare(b.clubId ?? "") || a.player.localeCompare(b.player)),
    eloEvents: [...events.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    liveActiveSnapshots: [...snapshots.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    playerBoardNeeds: input.playerBoardNeeds && typeof input.playerBoardNeeds === "object" && !Array.isArray(input.playerBoardNeeds)
      ? input.playerBoardNeeds
      : {},
    playerAliases: aliasesByClub,
    customPlayers,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
}

export function hasSharedClubData(state: Partial<SharedClubDataState>) {
  return Boolean(
    state.eloRatings?.length ||
    state.eloEvents?.length ||
    state.liveActiveSnapshots?.length ||
    Object.keys(state.playerBoardNeeds ?? {}).length ||
    Object.keys(state.playerAliases ?? {}).length ||
    Object.keys(state.customPlayers ?? {}).length
  );
}

// Rebuild the rating chain from unique events rather than trusting device snapshots.
// Existing server history supplies the baseline for imported ratings; otherwise
// use the existing server rating, the club seed, or the default for new players.
function mergeEloHistory(server: SharedClubDataState, local: SharedClubDataState) {
  const events = new Map(server.eloEvents.map((event) => [eventKey(event), event]));
  for (const event of local.eloEvents) {
    if (!events.has(eventKey(event))) events.set(eventKey(event), event);
  }
  const compareEvents = (a: EloRatingEvent, b: EloRatingEvent) =>
    a.createdAt.localeCompare(b.createdAt) || eventKey(a).localeCompare(eventKey(b));
  const ratings = new Map(local.eloRatings.map((rating) => [ratingKey(rating), rating]));
  for (const rating of server.eloRatings) ratings.set(ratingKey(rating), rating);

  const baseline = new Map<string, number>();
  for (const event of [...server.eloEvents].sort(compareEvents)) {
    const clubId = event.clubId ?? DEMO_CLUB_ID;
    const first = ratingKey({ clubId, player: event.player1, elo: 0, updatedAt: null });
    const second = ratingKey({ clubId, player: event.player2, elo: 0, updatedAt: null });
    if (!baseline.has(first)) baseline.set(first, event.player1Before);
    if (!baseline.has(second)) baseline.set(second, event.player2Before);
  }
  const current = new Map<string, number>();
  const serverRatings = new Map(server.eloRatings.map((rating) => [ratingKey(rating), rating]));
  const seeds = new Map(playerEloSeed.map((seed) => [
    ratingKey({ clubId: seed.clubId ?? DEMO_CLUB_ID, player: seed.name, elo: seed.elo, updatedAt: null }),
    seed.elo,
  ]));
  const rebuilt = [...events.values()].sort(compareEvents).map((event) => {
    const clubId = event.clubId ?? DEMO_CLUB_ID;
    const first = ratingKey({ clubId, player: event.player1, elo: 0, updatedAt: null });
    const second = ratingKey({ clubId, player: event.player2, elo: 0, updatedAt: null });
    const winner = normalizeName(event.winner);
    if (first === second || (winner !== normalizeName(event.player1) && winner !== normalizeName(event.player2))) {
      throw new Error("Invalid ELO event: " + event.matchId);
    }
    const before = (key: string) => current.get(key) ?? baseline.get(key)
      ?? serverRatings.get(key)?.elo ?? seeds.get(key) ?? DEFAULT_ELO;
    const player1Before = before(first);
    const player2Before = before(second);
    const player1Delta = Math.round(ELO_K_FACTOR * (
      (winner === normalizeName(event.player1) ? 1 : 0) - 1 / (1 + 10 ** ((player2Before - player1Before) / 400))
    ));
    const player2Delta = -player1Delta;
    const player1After = player1Before + player1Delta;
    const player2After = player2Before + player2Delta;
    for (const [key, player, elo] of [
      [first, event.player1, player1After],
      [second, event.player2, player2After],
    ] as const) {
      current.set(key, elo);
      ratings.set(key, { ...ratings.get(key), clubId, player, elo, updatedAt: event.createdAt, source: "match" });
    }
    return { ...event, clubId, player1Before, player2Before, player1After, player2After, player1Delta, player2Delta };
  });
  return { eloRatings: [...ratings.values()], eloEvents: rebuilt };
}

export function mergeSharedClubData(serverState: Partial<SharedClubDataState>, localState: Partial<SharedClubDataState>) {
  const server = normalizeSharedClubDataState(serverState);
  const local = normalizeSharedClubDataState(localState);
  const elo = mergeEloHistory(server, local);
  const serverSnapshotKeys = new Set(server.liveActiveSnapshots.map(snapshotKey));
  const aliasesByClub: Record<string, PlayerAliasMapping[]> = {};
  const customPlayers: Record<string, PlayerProfile[]> = {};

  Object.keys({ ...local.playerAliases, ...server.playerAliases }).forEach((clubId) => {
    const serverAliases = server.playerAliases[clubId] ?? [];
    const serverAliasKeys = new Set(serverAliases.map(aliasKey));
    aliasesByClub[clubId] = [
      ...serverAliases,
      ...(local.playerAliases[clubId] ?? []).filter((alias) => !serverAliasKeys.has(aliasKey(alias))),
    ];
  });

  Object.keys({ ...local.customPlayers, ...server.customPlayers }).forEach((clubId) => {
    const players = new Map<string, PlayerProfile>();
    (server.customPlayers[clubId] ?? []).forEach((player) => players.set(player.id, player));
    (local.customPlayers[clubId] ?? []).forEach((player) => {
      if (!players.has(player.id)) players.set(player.id, player);
    });
    customPlayers[clubId] = [...players.values()];
  });

  return normalizeSharedClubDataState({
    ...elo,
    liveActiveSnapshots: [
      ...server.liveActiveSnapshots,
      ...local.liveActiveSnapshots.filter((snapshot) => !serverSnapshotKeys.has(snapshotKey(snapshot))),
    ],
    playerBoardNeeds: {
      ...local.playerBoardNeeds,
      ...server.playerBoardNeeds,
    },
    playerAliases: aliasesByClub,
    customPlayers,
    updatedAt: server.updatedAt,
  });
}
