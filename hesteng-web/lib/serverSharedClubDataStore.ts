import { promises as fs } from "fs";
import path from "path";
import { isServerRankedEloEvent, sameEloMatchResult } from "@/lib/eloEligibility";
import { readSharedClubNightState } from "@/lib/serverClubNightStateStore";
import { DEMO_CLUB_ID } from "@/data/clubs";
import { normalizeName } from "@/lib/playerIdentity";
import {
  EMPTY_SHARED_CLUB_DATA_STATE,
  mergeSharedClubData,
  normalizeSharedClubDataState,
  type SharedClubDataState,
} from "@/lib/sharedClubData";

const STORE_DIR = path.join(process.cwd(), ".hesteng-shared");
const STORE_FILE = path.join(STORE_DIR, "shared-club-data.json");

let writeQueue: Promise<unknown> = Promise.resolve();

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation, operation);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function ensureStoreDir() {
  await fs.mkdir(STORE_DIR, { recursive: true });
}

export async function readSharedClubDataState(): Promise<SharedClubDataState> {
  try {
    const raw = await fs.readFile(STORE_FILE, "utf8");
    return normalizeSharedClubDataState(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_SHARED_CLUB_DATA_STATE;
    throw error;
  }
}

async function writeSharedClubDataState(input: Partial<SharedClubDataState>): Promise<SharedClubDataState> {
  const state = normalizeSharedClubDataState({
    ...input,
    updatedAt: new Date().toISOString(),
  });

  await ensureStoreDir();
  const temporaryFile = `${STORE_FILE}.tmp`;
  await fs.writeFile(temporaryFile, JSON.stringify(state, null, 2), "utf8");
  await fs.rename(temporaryFile, STORE_FILE);

  return state;
}

export async function replaceSharedClubDataState(input: Partial<SharedClubDataState>): Promise<SharedClubDataState> {
  return serializeWrite(() => writeSharedClubDataState(input));
}

export async function mergeSharedClubDataState(input: Partial<SharedClubDataState>): Promise<SharedClubDataState> {
  return serializeWrite(async () => {
    const current = await readSharedClubDataState();
    return writeSharedClubDataState(mergeSharedClubData(current, input));
  });
}

/** Public sync entry: validate new ELO events against the stored tournament fixture and result.
 * Previously stored events remain eligible for history migration; no reclassification of live history.
 */
export async function writeValidatedSharedClubData(input: Partial<SharedClubDataState>, replace = false): Promise<SharedClubDataState> {
  return serializeWrite(async () => {
    const current = await readSharedClubDataState();
    const nightState = await readSharedClubNightState();
    const existing = new Map(current.eloEvents.map(event => [JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId]), event]));
    const incoming = normalizeSharedClubDataState(input);
    const eloEvents = incoming.eloEvents.flatMap(event => {
      const old = existing.get(JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId]));
      if (old) return [sameEloMatchResult(old, event) ? event : old];
      return isServerRankedEloEvent(event, nightState) ? [event] : [];
    });
    // Do not let a rejected event enter through its client-computed rating snapshot.
    const approvedKeys = new Set(eloEvents.map(event => JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId])));
    const rejected = incoming.eloEvents.filter(event => !approvedKeys.has(JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId])));
    const eloRatings = incoming.eloRatings.filter(rating => !rejected.some(event => (rating.clubId ?? DEMO_CLUB_ID) === (event.clubId ?? DEMO_CLUB_ID) && [event.player1, event.player2].some(player => normalizeName(player) === normalizeName(rating.player)))).filter(rating => rating.source !== "match" || (
      replace && eloEvents.some(event => (rating.clubId ?? DEMO_CLUB_ID) === (event.clubId ?? DEMO_CLUB_ID) &&
        [event.player1, event.player2].some(player => normalizeName(player) === normalizeName(rating.player)))
    ));
    const validated = { ...input, eloEvents, eloRatings };
    if (!replace) return writeSharedClubDataState(mergeSharedClubData(current, validated));
    // Preserve the explicit administrative replacement operation, but calculate
    // any new match events from their approved results, not client rating deltas.
    const retained = eloEvents.filter(event => existing.has(JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId])));
    const added = eloEvents.filter(event => !existing.has(JSON.stringify([event.clubId ?? DEMO_CLUB_ID, event.matchId])));
    return writeSharedClubDataState(mergeSharedClubData({ ...validated, eloEvents: retained }, { eloEvents: added }));
  });
}
