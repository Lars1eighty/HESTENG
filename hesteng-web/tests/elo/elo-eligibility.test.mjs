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

const cwd = process.cwd();
const dir = await mkdtemp(join(tmpdir(),"hesteng-eligibility-"));
process.chdir(dir);
const nightStore = await import(await moduleUrl("lib/serverClubNightStateStore"));
const eloStore = await import(await moduleUrl("lib/serverSharedClubDataStore"));
const {isRankedTournamentCompletion} = await import(await moduleUrl("lib/eloEligibility"));
const clubId="test-club";
const completed=(id, overrides={})=>({id,clubId,clubNightId:"night",player1:"A",player2:"B",winner:"A",score1:3,score2:1, bestOfLegs:5,status:"finished",finishedAt:"2026-01-01T00:00:00.000Z",players:[],...overrides});
const fixture=(id,eligibility="tournament-single",overrides={})=>({...completed(id),eloEligibility:eligibility,board:1,pool:"A",round:1,status:"pending",...overrides});
const event=(id,overrides={})=>({matchId:id,clubId,clubNightId:"night",player1:"A",player2:"B",winner:"A",loser:"B",createdAt:"2026-01-01T00:00:00.000Z",player1Before:1200,player2Before:1200,player1After:1212,player2After:1188,player1Delta:12,player2Delta:-12,...overrides});
async function setup(fixtures, completedMatches=[]){
  await eloStore.replaceSharedClubDataState({});
  await nightStore.writeSharedClubNightState({clubNights:[{id:"night",clubId,status:"active",matches:fixtures}],currentClubNightId:"night",completedMatches});
}
test("explicit scheduled single earns ELO when match is complete", async()=>{
  await setup([fixture("single")]);
  await nightStore.upsertSharedCompletedMatch(completed("single"));
  const state=await eloStore.writeValidatedSharedClubData({eloEvents:[event("single")]});
  assert.equal(state.eloEvents.length,1);
  assert.equal(state.eloRatings.find(r=>r.player==="A").elo,1212);
  assert.equal((await nightStore.readSharedClubNightState()).clubNights[0].matches[0].eloEligibility,"tournament-single");
});
test("warmup, doubles and unmarked matches are rejected",async()=>{
  await setup([fixture("warmup","unrated"),fixture("double","unrated"),fixture("legacy","unrated",{eloEligibility:undefined})]);
  for(const id of ["warmup","double","legacy"]) await nightStore.upsertSharedCompletedMatch(completed(id));
  const result=await eloStore.writeValidatedSharedClubData({eloEvents:["warmup","double","legacy"].map(id=>event(id))});
  assert.equal(result.eloEvents.length,0); assert.equal(result.eloRatings.length,0);
});
test("completed record alone is not enough without scheduled fixture",async()=>{
  await setup([]); await nightStore.upsertSharedCompletedMatch(completed("test"));
  assert.equal((await eloStore.writeValidatedSharedClubData({eloEvents:[event("test")]})).eloEvents.length,0);
});
test("unfinished or incorrect score is not eligible",async()=>{
  await setup([fixture("open"),fixture("invalid")]);
  await nightStore.upsertSharedCompletedMatch(completed("invalid",{score1:2,score2:1}));
  assert.equal((await eloStore.writeValidatedSharedClubData({eloEvents:[event("open"),event("invalid")]})).eloEvents.length,0);
  assert.equal(isRankedTournamentCompletion(completed("invalid",{score1:2}),fixture("invalid"),"night",clubId),false);
});
test("wrong winner, wrong club, and mismatched participants fail",async()=>{
  await setup([fixture("single"),fixture("wrong")]);
  await nightStore.upsertSharedCompletedMatch(completed("single"));
  await nightStore.upsertSharedCompletedMatch(completed("wrong",{player1:"C"}));
  const result=await eloStore.writeValidatedSharedClubData({eloEvents:[
    event("single",{winner:"B",loser:"A"}),event("single",{clubId:"other"}),event("wrong",{player1:"C",winner:"C"})
  ]});
  assert.equal(result.eloEvents.length,0);
});
test("mixed batch saves accepted match and ignores rejected rating snapshot",async()=>{
  await setup([fixture("ok"),fixture("bad","unrated")]);
  await nightStore.upsertSharedCompletedMatch(completed("ok"));
  await nightStore.upsertSharedCompletedMatch(completed("bad"));
  const result=await eloStore.writeValidatedSharedClubData({eloEvents:[event("ok"),event("bad")],eloRatings:[{clubId,player:"A",elo:9999,source:"match",updatedAt:null}]});
  assert.equal(result.eloEvents.length,1); assert.equal(result.eloRatings.find(r=>r.player==="A").elo,1212);
});
test("replace mode cannot import an unranked match and preserves existing historical event on retry",async()=>{
  await setup([fixture("bad","unrated")]);
  await nightStore.upsertSharedCompletedMatch(completed("bad"));
  await eloStore.replaceSharedClubDataState({eloEvents:[event("historical")]});
  const result=await eloStore.writeValidatedSharedClubData({eloEvents:[event("historical"),event("bad")]},true);
  assert.deepEqual(result.eloEvents.map(e=>e.matchId),["historical"]);
});
test.after(async()=>{process.chdir(cwd);await rm(dir,{recursive:true,force:true})});
