import test from "node:test";
import assert from "node:assert/strict";
import * as module from "node:module";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Load the actual TypeScript modules without a Next.js server.
const root = new URL("../../", import.meta.url);
const urls = new Map();
async function moduleUrl(path) {
  if (urls.has(path)) return urls.get(path);
  const ts = await readFile(new URL(path + ".ts", root), "utf8");
  let js = module.stripTypeScriptTypes
    ? module.stripTypeScriptTypes(ts)
    : (await import("typescript")).default.transpileModule(ts, {
        compilerOptions: { module: 99, target: 9 }
      }).outputText;
  for (const match of [...js.matchAll(/(["'])@\/([^"']+)\1/g)]) {
    js = js.replace(match[0], JSON.stringify(await moduleUrl(match[2])));
  }
  const url = "data:text/javascript;base64," + Buffer.from(js).toString("base64");
  urls.set(path, url);
  return url;
}
const { mergeSharedClubData } = await import(await moduleUrl("lib/sharedClubData"));

const clubId = "test-club";
const rating = (player, elo = 1200, club = clubId) => ({
  clubId: club, player, elo, updatedAt: null, source: "seed"
});
const event = (matchId, player1, player2, winner = player1, time = "2026-01-01T00:00:00.000Z", club = clubId) => ({
  clubId: club, matchId, player1, player2, winner,
  loser: winner === player1 ? player2 : player1, createdAt: time,
  player1Before: 1200, player2Before: 1200,
  player1After: winner === player1 ? 1212 : 1188,
  player2After: winner === player1 ? 1188 : 1212,
  player1Delta: winner === player1 ? 12 : -12,
  player2Delta: winner === player1 ? -12 : 12,
});
const get = (state, player, club = clubId) =>
  state.eloRatings.find(r => r.player === player && r.clubId === club)?.elo;
const seeds = { eloRatings: ["A", "B", "C", "D"].map(p => rating(p)) };

test("existing server ratings advance from 1200 to 1212/1188", () => {
  const result = mergeSharedClubData(seeds, { eloEvents: [event("m1", "A", "B")] });
  assert.equal(get(result, "A"), 1212);
  assert.equal(get(result, "B"), 1188);
  assert.equal(get(result, "C"), 1200);
});

test("retries and stale snapshots cannot count a match twice or roll back ratings", () => {
  const local = { eloRatings: seeds.eloRatings, eloEvents: [event("m1", "A", "B")] };
  const once = mergeSharedClubData(seeds, local);
  const twice = mergeSharedClubData(once, local);
  assert.deepEqual(twice.eloEvents, once.eloEvents);
  assert.deepEqual(twice.eloRatings, once.eloRatings);
});

test("independent tablets can submit different results", () => {
  const first = mergeSharedClubData(seeds, { eloEvents: [event("m1", "A", "B")] });
  const result = mergeSharedClubData(first, { eloEvents: [event("m2", "C", "D")] });
  assert.equal(result.eloEvents.length, 2);
  assert.deepEqual(["A", "B", "C", "D"].map(p => get(result,p)), [1212,1188,1212,1188]);
});

test("a stale tablet's second match is recalculated from the first match", () => {
  const first = mergeSharedClubData(seeds, { eloEvents: [event("m1", "A", "B")] });
  const result = mergeSharedClubData(first, { eloEvents: [event("m2", "A", "C", "A", "2026-01-01T00:01:00.000Z")] });
  const second = result.eloEvents.find(e => e.matchId === "m2");
  assert.equal(second.player1Before, 1212);
  assert.equal(second.player1Delta, 12);
  assert.equal(get(result, "A"), 1224);
  assert.equal(["A","B","C","D"].reduce((sum,p)=>sum+get(result,p),0),4800);
});

test("same match ID in independent clubs remains separate", () => {
  const result = mergeSharedClubData(seeds, {
    eloEvents: [event("m1", "A", "B"), event("m1", "A", "B", "B", undefined, "other")]
  });
  assert.equal(result.eloEvents.length, 2);
  assert.equal(get(result,"A"),1212);
  assert.equal(get(result,"A","other"),1188);
});

test("existing non-default starting rating is retained", () => {
  const server = { eloRatings: [rating("A", 1400), rating("B", 1200)] };
  const result = mergeSharedClubData(server, { eloEvents: [event("m1","A","B")] });
  assert.equal(result.eloEvents[0].player1Before,1400);
  assert.equal(get(result,"A"),1406);
  assert.equal(get(result,"B"),1194);
});

test("twelve simultaneous server writes retain all events and ratings", async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(),"hesteng-elo-test-"));
  // The store resolves its file path at module initialization, so reload it
  // with a different module URL after moving to the isolated temporary directory.
  try {
    process.chdir(dir);
    const store = await import((await moduleUrl("lib/serverSharedClubDataStore")) + "#isolated");
    await Promise.all(Array.from({length:12},(_,i) =>
      store.mergeSharedClubDataState({eloEvents:[event("m"+i,"A"+i,"B"+i)]})
    ));
    const persisted = await store.readSharedClubDataState();
    assert.equal(persisted.eloEvents.length,12);
    assert.equal(persisted.eloRatings.length,24);
    for(let i=0;i<12;i++){
      assert.equal(get(persisted,"A"+i),1212);
      assert.equal(get(persisted,"B"+i),1188);
    }
  } finally {
    process.chdir(cwd);
    await rm(dir,{recursive:true,force:true});
  }
});
