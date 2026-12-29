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

class MemoryStorage {
  data = new Map();
  get length() { return this.data.size; }
  key(index) { return [...this.data.keys()][index] ?? null; }
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
  clear() { this.data.clear(); }
}
const storage = new MemoryStorage();
globalThis.window = { localStorage: storage };

const store = await import(await moduleUrl("lib/matchStore"));
const { createCompletedMatchOutbox } = await import(await moduleUrl("lib/completedMatchOutbox"));
const stats = name => ({ name, legs: 0, totalScored: 0, entries: 0, average: 0,
  checkouts: 0, checkoutAttempts: 0, checkoutPercent: 0, oneEighties: 0, fastestLegDarts: null });
const match = (id, score1=3, score2=1) => ({
  id, clubId: "test-club", player1: "A", player2: "B", winner: "A",
  score1, score2, bestOfLegs: 5, board: 1, pool: "A", round: 1,
  status: "finished", finishedAt: "2026-01-01T00:00:00.000Z",
  players: [stats("A"), stats("B")]
});

test("offline completed match survives an empty server snapshot and reload of cache", async () => {
  storage.clear();
  globalThis.fetch = async () => { throw new Error("offline"); };
  store.saveCompletedMatch(match("offline"));
  await store.flushPendingCompletedMatches();
  store.replaceCompletedMatchesFromSharedState([]);
  assert.equal(store.getCompletedMatches().length, 1);
  assert.equal(store.getCompletedMatch("offline").score1,3);
  assert.equal(store.hasPendingCompletedMatches(),true);
  storage.removeItem("hesteng.completedMatches");
  assert.equal(store.getCompletedMatch("offline").id,"offline");
  assert.equal(createCompletedMatchOutbox(storage,async()=>false).pending().length,1);
});

test("HTTP error and a successful POST without readback both retain the queue", async () => {
  storage.clear();
  globalThis.fetch = async () => ({ok:false,status:503});
  store.saveCompletedMatch(match("http-error"));
  await store.flushPendingCompletedMatches();
  assert.equal(store.hasPendingCompletedMatches(),true);
  globalThis.fetch = async () => ({ok:true,status:200});
  await store.flushPendingCompletedMatches();
  assert.equal(store.hasPendingCompletedMatches(),true);
  store.replaceCompletedMatchesFromSharedState([]);
  assert.equal(store.getCompletedMatches().length,1);
});

test("actual server store receives repeated delivery once and GET confirms it", async () => {
  storage.clear();
  const originalCwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(),"hesteng-match-test-"));
  try {
    process.chdir(dir);
    const server = await import((await moduleUrl("lib/serverClubNightStateStore")) + "#isolated");
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      await server.upsertSharedCompletedMatch(body.completedMatch);
      // The first acknowledgement is lost although the server saved it.
      throw new Error("response lost");
    };
    store.saveCompletedMatch(match("retry"));
    await store.flushPendingCompletedMatches();
    assert.equal(store.hasPendingCompletedMatches(),true);
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      await server.upsertSharedCompletedMatch(body.completedMatch);
      return {ok:true};
    };
    await store.flushPendingCompletedMatches();
    const snapshot = await server.readSharedClubNightState();
    assert.equal(snapshot.completedMatches.length,1);
    store.replaceCompletedMatchesFromSharedState(snapshot.completedMatches);
    assert.equal(store.hasPendingCompletedMatches(),false);
    assert.equal(store.getCompletedMatches().length,1);
  } finally {
    process.chdir(originalCwd);
    await rm(dir,{recursive:true,force:true});
  }
});

test("conflicting result is not falsely acknowledged", async () => {
  storage.clear();
  globalThis.fetch = async () => ({ok:false});
  store.saveCompletedMatch(match("changed",3,1));
  await store.flushPendingCompletedMatches();
  const local = store.getCompletedMatch("changed");
  store.replaceCompletedMatchesFromSharedState([{...local,score2:2}]);
  assert.equal(store.hasPendingCompletedMatches(),true);
  assert.equal(store.getCompletedMatch("changed").score2,1);
  store.replaceCompletedMatchesFromSharedState([local]);
  assert.equal(store.hasPendingCompletedMatches(),false);
});

test("an artificial migration snapshot must not clear the pending queue", async () => {
  storage.clear();
  globalThis.fetch = async () => ({ok:false});
  store.saveCompletedMatch(match("migration"));
  await store.flushPendingCompletedMatches();
  store.replaceCompletedMatchesFromSharedState(store.getCompletedMatches(),false);
  assert.equal(store.hasPendingCompletedMatches(),true);
});

test("12 queued results survive independently and a shared flush sends each once", async () => {
  const local = new MemoryStorage();
  let requests = 0;
  let release;
  const wait = new Promise(resolve=>{release=resolve});
  const outbox = createCompletedMatchOutbox(local,async()=>{requests++;await wait;return true});
  for(let i=0;i<12;i++) outbox.enqueue(match("m"+i));
  const first = outbox.flush();
  const second = outbox.flush();
  assert.equal(first,second);
  release();
  await Promise.all([first,second]);
  assert.equal(requests,12);
  assert.equal(outbox.pending().length,12);
  outbox.confirm([match("m0")]);
  assert.equal(outbox.pending().length,11);
});

test("explicit local deletion stops future retries", async () => {
  storage.clear();
  globalThis.fetch = async () => ({ok:false});
  store.saveCompletedMatch(match("delete"));
  await store.flushPendingCompletedMatches();
  store.deleteCompletedMatches(["delete"]);
  assert.equal(store.hasPendingCompletedMatches(),false);
  assert.equal(store.getCompletedMatches().length,0);
});
