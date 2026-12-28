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
globalThis.window = { localStorage: storage, dispatchEvent() {} };
const elo = await import(await moduleUrl("lib/eloRatingEngine"));
const { syncSharedClubDataFromServer: sync } = await import(await moduleUrl("lib/sharedClubDataClient"));
const { mergeSharedClubData } = await import(await moduleUrl("lib/sharedClubData"));
const clubId = "test-club";
const match = (id, player1="A", player2="B", winner=player1, club=clubId) => ({
  id, clubId: club, clubNightId: "night", player1, player2, winner, status:"finished",
  score1:3, score2:1, finishedAt:"2026-01-01T00:00:00.000Z",
  players: [], bestOfLegs:5, board:1, pool:"A", round:1
});
const empty = () => mergeSharedClubData({}, {});
let state, matches, posts, failure, loseResponse;
function setup(){
  storage.clear(); storage.setItem("hesteng.sharedClubDataMigrated.v1","true");
  state = empty(); matches=[]; posts=0; failure=false; loseResponse=false;
  globalThis.fetch=async (url, init={})=>{
    if(url==="/api/club-night-state") return {ok:true,json:async()=>({completedMatches:matches})};
    if(init.method==="POST"){
      posts++;
      if(failure) return {ok:false,status:503};
      state=mergeSharedClubData(state,JSON.parse(init.body));
      if(loseResponse) throw Error("lost acknowledgement");
    }
    return {ok:true,json:async()=>state};
  };
}

test("unconfirmed match retains local ELO and is not submitted", async()=>{
  setup(); elo.applyEloForCompletedMatch(match("one"));
  await sync();
  assert.equal(elo.getPendingEloEvents().length,1);
  assert.equal(elo.getPlayerElo("A",clubId).elo,1212);
  assert.equal(posts,0);
});
test("confirmed match transfers ELO once and clears queue",async()=>{
  setup(); const m=match("one"); elo.applyEloForCompletedMatch(m);
  matches=[m]; await sync(); await sync();
  assert.equal(posts,1);
  assert.equal(elo.getPendingEloEvents().length,0);
  assert.equal(state.eloEvents.length,1);
  assert.equal(elo.getPlayerElo("A",clubId).elo,1212);
});
test("HTTP failure does not erase local ELO or pending event",async()=>{
  setup(); const m=match("one"); elo.applyEloForCompletedMatch(m); matches=[m]; failure=true;
  await sync(); assert.equal(elo.getPendingEloEvents().length,1);
  assert.equal(elo.getPlayerElo("B",clubId).elo,1188);
  failure=false; await sync(); assert.equal(elo.getPendingEloEvents().length,0);
});
test("lost server acknowledgement does not double ELO",async()=>{
  setup(); const m=match("one"); elo.applyEloForCompletedMatch(m); matches=[m]; loseResponse=true;
  await assert.rejects(sync()); assert.equal(elo.getPendingEloEvents().length,1);
  loseResponse=false; await sync(); assert.equal(elo.getPendingEloEvents().length,0);
  assert.equal(state.eloEvents.length,1); assert.equal(posts,1);
});
test("different winner on server is not accepted as matching result",async()=>{
  setup(); elo.applyEloForCompletedMatch(match("one")); matches=[match("one","A","B","B")];
  await sync(); assert.equal(posts,0); assert.equal(elo.getPendingEloEvents().length,1);
});
test("same match ID in two clubs remains independent",async()=>{
  setup(); const a=match("one"),b=match("one","A","B","B","other");
  elo.applyEloForCompletedMatch(a); elo.applyEloForCompletedMatch(b); matches=[a];
  await sync(); assert.equal(state.eloEvents.length,1); assert.equal(elo.getPendingEloEvents()[0].clubId,"other");
  matches=[a,b]; await sync(); assert.equal(state.eloEvents.length,2);
});
test("missing cache after interrupted save is repaired without double counting",async()=>{
  setup(); const m=match("one"); elo.applyEloForCompletedMatch(m);
  storage.removeItem("hesteng.eloEvents");
  assert.equal(elo.getPlayerElo("A",clubId).elo,1212);
  assert.equal(elo.getEloEvents().length,1);
  elo.applyEloForCompletedMatch(m);
  assert.equal(elo.getPlayerElo("A",clubId).elo,1212);
});
test("explicit reset clears only that club's pending events",()=>{
  setup(); elo.applyEloForCompletedMatch(match("one")); elo.applyEloForCompletedMatch(match("two","A","B","A","other"));
  elo.resetEloRatingsToSeedForClub(clubId);
  assert.equal(elo.getPendingEloEvents().length,1);
  assert.equal(elo.getPendingEloEvents()[0].clubId,"other");
});
