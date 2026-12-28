import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";

import { AsyncLocalStorage } from "node:async_hooks";
const root = new URL("../../", import.meta.url);

for (const boardCount of [1, 4, 8, 12, 16]) {
test(`31-player club night on ${boardCount} boards: 65 results, offline recovery and audited ELO`, async () => {
  let moduleRoot = "modules";
  const originalFetch = globalThis.fetch;
  const cwd = process.cwd();
  const temp = await mkdtemp(join(tmpdir(),"hesteng-club-night-"));
  const compiled = new Map();
  async function moduleFile(path) {
    if (compiled.has(path)) return compiled.get(path);
    const out = join(temp,moduleRoot,path+".mjs");
    const url = pathToFileURL(out).href;
    compiled.set(path,url);
    const ts = await readFile(new URL(path+".ts",root),"utf8");
    let js = nodeModule.stripTypeScriptTypes
      ? nodeModule.stripTypeScriptTypes(ts)
      : (await import("typescript")).default.transpileModule(ts,{compilerOptions:{module:99,target:9}}).outputText;
    for(const match of [...js.matchAll(/(["'])@\/([^"']+)\1/g)]) {
      js = js.replace(match[0], JSON.stringify(await moduleFile(match[2])));
    }
    await mkdir(dirname(out),{recursive:true});
    await writeFile(out,js);
    return url;
  }
  class MemoryStorage {
    data = new Map();
    get length(){return this.data.size}
    key(i){return [...this.data.keys()][i]??null}
    getItem(k){return this.data.get(k)??null}
    setItem(k,v){this.data.set(k,String(v))}
    removeItem(k){this.data.delete(k)}
  }
  try {
    process.chdir(temp);
    const storage = new MemoryStorage();
    globalThis.window={localStorage:storage,dispatchEvent(){}};
    storage.setItem("hesteng.sharedClubDataMigrated.v1","true");
    const scores=await import(await moduleFile("lib/scoringEngine"));
    const scheduler=await import(await moduleFile("lib/matchEngine"));
    const matchStore=await import(await moduleFile("lib/matchStore"));
    const elo=await import(await moduleFile("lib/eloRatingEngine"));
    const {isRankedTournamentCompletion}=await import(await moduleFile("lib/eloEligibility"));
    const {syncSharedClubDataFromServer:sync}=await import(await moduleFile("lib/sharedClubDataClient"));
    const nightStore=await import(await moduleFile("lib/serverClubNightStateStore"));
    const eloStore=await import(await moduleFile("lib/serverSharedClubDataStore"));

    const clubId="stress-test-club", nightId="stress-night";
    const players=Array.from({length:31},(_,i)=>"Testspiller "+String(i+1).padStart(2,"0"));
    let offset=0;
    const pools=[6,5,5,5,5,5].map((size,i)=>({name:"P"+(i+1),players:players.slice(offset,offset+=size)}));
    const fixtures=scheduler.createClubNightMatches(pools,boardCount,nightId,clubId,5,[]);
    assert.equal(fixtures.length,65);
    const night={id:nightId,clubId,name:"Simuleret klubaften",date:"2026-01-01",status:"active",selectedPlayers:players,pools,matches:fixtures,boardCount,handicapBoards:[],createdAt:"2026-01-01T18:05:00Z"};
    await nightStore.writeSharedClubNightState({clubNights:[night],currentClubNightId:nightId,completedMatches:[]});
    const gamesPerPlayer=new Map(players.map(p=>[p,0]));
    for(const f of fixtures){for(const p of [f.player1,f.player2])gamesPerPlayer.set(p,gamesPerPlayer.get(p)+1);}
    assert.ok([...gamesPerPlayer.values()].every(n=>n===4||n===5));

    const stats={visits:0,legs:0,busts:0,checkouts:0,matchPosts:0,eloPosts:0,lostMatchResponses:0,lostEloResponses:0,peakBoards:0};
    let offline=false, loseMatch=false, loseElo=false;
    globalThis.fetch=async (url,init={})=>{
      if(offline) throw Error("simulated network outage");
      const post=init.method==="POST";
      if(url==="/api/club-night-state"){
        if(post){
          stats.matchPosts++;
          const body=JSON.parse(init.body);
          const state=await nightStore.upsertSharedCompletedMatch(body.completedMatch);
          if(loseMatch){loseMatch=false;stats.lostMatchResponses++;throw Error("saved match; response lost")}
          return {ok:true,json:async()=>state};
        }
        return {ok:true,json:async()=>nightStore.readSharedClubNightState()};
      }
      if(url==="/api/shared-club-data"){
        if(post){
          stats.eloPosts++;
          const body=JSON.parse(init.body);
          const state=await eloStore.writeValidatedSharedClubData(body,body.mode==="replace");
          if(loseElo){loseElo=false;stats.lostEloResponses++;throw Error("saved ELO; response lost")}
          return {ok:true,json:async()=>state};
        }
        return {ok:true,json:async()=>eloStore.readSharedClubDataState()};
      }
      throw Error("unexpected URL "+url);
    };
    function play(fixture,index){
      const names=[fixture.player1,fixture.player2];
      const totals=names.map(name=>({name,legs:0,totalScored:0,entries:0,darts:0,checkouts:0,checkoutAttempts:0,checkoutPercent:0,average:0,oneEighties:0,fastestLegDarts:null}));
      const winner=index%2, loser=1-winner;
      const outcomes=Array.from({length:index%3},()=>loser).concat([winner,winner,winner]);
      for(const [legIndex,win] of outcomes.entries()){
        const remaining=[501,501], legDarts=[0,0];
        let turn=(index+legIndex)%2, visit=0, busted=false;
        for(;;){
          const score=turn===win ? (remaining[turn]>81?60:remaining[turn]===81?41:busted?40:41) : 45;
          const result=scores.resolveVisit(remaining[turn],score);
          stats.visits++; totals[turn].entries++;
          const darts=result.checkout?1:3;
          totals[turn].darts+=darts; legDarts[turn]+=darts;
          if(turn===win&&remaining[turn]===40) totals[turn].checkoutAttempts++;
          if(result.bust){
            stats.busts++;
            if(turn===win){assert.equal(remaining[turn],40);assert.equal(result.after,40);busted=true;}
          }else{
            remaining[turn]=result.after; totals[turn].totalScored+=score;
            if(result.checkout){
              assert.equal(turn,win); assert.equal(result.after,0); assert.ok(busted);
              totals[turn].checkouts++; totals[turn].legs++; stats.checkouts++; stats.legs++;
              totals[turn].fastestLegDarts=Math.min(totals[turn].fastestLegDarts??Infinity,legDarts[turn]); break;
            }
          }
          visit++; turn=1-turn; assert.ok(visit<100);
        }
      }
      for(const p of totals){p.average=3*p.totalScored/p.darts;p.checkoutPercent=p.checkoutAttempts?100*p.checkouts/p.checkoutAttempts:0;}
      assert.equal(totals[winner].legs,scores.legsToWin(5));
      return {...fixture,winner:names[winner],score1:totals[0].legs,score2:totals[1].legs,status:"finished",finishedAt:new Date(Date.UTC(2026,0,1,18,5+index)).toISOString(),players:totals};
    }
    const results=[];
    const slots=[...new Set(fixtures.map(f=>f.scheduleSlot))].sort((a,b)=>a-b);
    for(const slot of slots){
      const wave=fixtures.filter(f=>f.scheduleSlot===slot);
      const boardSet=new Set(), playerSet=new Set();
      for(const f of wave){assert.ok(Number.isInteger(f.board) && f.board>=1 && f.board<=boardCount);assert.ok(!boardSet.has(f.board));boardSet.add(f.board);for(const p of [f.player1,f.player2]){assert.ok(!playerSet.has(p));playerSet.add(p)}}
      stats.peakBoards=Math.max(stats.peakBoards,wave.length);
      offline=slot===2||slot===3;
      for(const f of wave){
        const result=play(f,results.length);
        results.push(result);
        assert.equal(isRankedTournamentCompletion(result,f,nightId,clubId),true);
        matchStore.saveCompletedMatch(result); elo.applyEloForCompletedMatch(result);
      }
      await matchStore.flushPendingCompletedMatches();
      if(offline){
        const remote=await nightStore.readSharedClubNightState();
        matchStore.replaceCompletedMatchesFromSharedState(remote.completedMatches);
        await assert.rejects(sync());
        assert.equal(matchStore.getCompletedMatches().length,results.length);
        assert.equal(elo.getEloEvents().length,results.length);
      }else{
        if(slot===4){loseMatch=true;loseElo=true;}
        await matchStore.flushPendingCompletedMatches();
        const remote=await nightStore.readSharedClubNightState();
        matchStore.replaceCompletedMatchesFromSharedState(remote.completedMatches);
        try{await sync()}catch(error){assert.match(String(error),/response lost/)}
      }
    }
    offline=false;
    for(let i=0;i<3;i++){
      await matchStore.flushPendingCompletedMatches();
      matchStore.replaceCompletedMatchesFromSharedState((await nightStore.readSharedClubNightState()).completedMatches);
      await sync();
    }
    const persisted=await nightStore.readSharedClubNightState();
    assert.equal(persisted.clubNights[0].boardCount,boardCount);
    assert.ok(stats.peakBoards<=boardCount);
    assert.equal(new Set(results.map(m=>[m.player1,m.player2].sort().join("|"))).size,65);
    const ranked=await eloStore.readSharedClubDataState();
    assert.equal(persisted.completedMatches.length,65);
    assert.equal(ranked.eloEvents.length,65);
    assert.equal(new Set(ranked.eloEvents.map(e=>e.matchId)).size,65);
    assert.equal(ranked.eloRatings.length,31);
    assert.equal(matchStore.hasPendingCompletedMatches(),false);
    assert.equal(elo.getPendingEloEvents().length,0);
    assert.equal(persisted.clubNights[0].matches.filter(m=>m.status==="finished").length,65);
    for(const m of results){const saved=persisted.completedMatches.find(x=>x.id===m.id);assert.equal(saved.winner,m.winner);assert.deepEqual(saved.players,m.players);}
    const expected=new Map(players.map(p=>[p,1200]));
    for(const e of [...ranked.eloEvents].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.matchId.localeCompare(b.matchId))){
      assert.equal(e.player1Before,expected.get(e.player1));assert.equal(e.player2Before,expected.get(e.player2));
      const delta=Math.round(24*((e.winner===e.player1?1:0)-1/(1+10**((e.player2Before-e.player1Before)/400))));
      assert.equal(e.player1Delta,delta);assert.equal(e.player2Delta,-delta);
      expected.set(e.player1,e.player1After);expected.set(e.player2,e.player2After);
    }
    for(const r of ranked.eloRatings)assert.equal(r.elo,expected.get(r.player));
    assert.equal(ranked.eloRatings.reduce((sum,r)=>sum+r.elo,0),31*1200);
    assert.equal(stats.lostMatchResponses,1);assert.equal(stats.lostEloResponses,1);
    console.log("HC-01.7",JSON.stringify({...stats,boardCount,players:players.length,matches:results.length,slots:slots.length,eloEvents:ranked.eloEvents.length,eloTotal:31*1200}));
    if (boardCount === 4 || boardCount === 12) {
      // A fresh night with one independent browser storage and module cache per board.
      const clients = new AsyncLocalStorage();
      const originalWindow = globalThis.window;
      const transport = globalThis.fetch;
      const tablets = [];
      const gameId = "tablet-night";
      const games = scheduler.createClubNightMatches(pools,boardCount,gameId,clubId,5,[]);
      const wave = games.filter(m=>m.scheduleSlot===1);
      assert.equal(wave.length,boardCount);
      await nightStore.writeSharedClubNightState({
        clubNights:[{...night,id:gameId,matches:games}],currentClubNightId:gameId,
        completedMatches:persisted.completedMatches
      });
      Object.defineProperty(globalThis,"window",{configurable:true,get:()=>clients.getStore()?.window ?? originalWindow});
      globalThis.fetch = async (...args) => {
        if (clients.getStore()?.offline) throw Error("tablet offline");
        return transport(...args);
      };
      for (const match of wave) {
        const localStorage = new MemoryStorage();
        localStorage.setItem("hesteng.sharedClubDataMigrated.v1","true");
        const tablet = {window:{localStorage,dispatchEvent(){}},offline:false,match};
        await clients.run(tablet,async()=>{
          compiled.clear();
          moduleRoot = "tablet-"+match.board;
          tablet.store = await import(await moduleFile("lib/matchStore"));
          tablet.ratings = await import(await moduleFile("lib/eloRatingEngine"));
          tablet.sync = (await import(await moduleFile("lib/sharedClubDataClient"))).syncSharedClubDataFromServer;
          await tablet.sync();
        });
        tablets.push(tablet);
      }
      const eachTablet = fn => Promise.all(tablets.map(t=>clients.run(t,()=>fn(t))));
      tablets[0].offline = true;
      await eachTablet(async t=>{
        const result = play(t.match,t.match.board);
        t.store.saveCompletedMatch(result);
        t.ratings.applyEloForCompletedMatch(result);
        await t.store.flushPendingCompletedMatches();
        if(t.offline) {
          await assert.rejects(t.sync(),/tablet offline/);
          assert.ok(t.store.hasPendingCompletedMatches());
          assert.equal(t.ratings.getPendingEloEvents().length,1);
        } else await t.sync();
      });
      const ids = new Set(wave.map(m=>m.id));
      const interim = await eloStore.readSharedClubDataState();
      assert.equal(interim.eloEvents.filter(e=>ids.has(e.matchId)).length,boardCount-1);
      assert.ok(!interim.eloEvents.some(e=>e.matchId===tablets[0].match.id));
      tablets[0].offline = false;
      await eachTablet(t=>t.store.flushPendingCompletedMatches());
      const snapshot = await nightStore.readSharedClubNightState();
      assert.equal(snapshot.completedMatches.filter(m=>ids.has(m.id)).length,boardCount);
      await eachTablet(async t=>{
        t.store.replaceCompletedMatchesFromSharedState(snapshot.completedMatches);
        await t.sync();
      });
      const finalState = await eloStore.readSharedClubDataState();
      assert.equal(finalState.eloEvents.length,65+boardCount);
      for(const m of wave) {
        const events = finalState.eloEvents.filter(e=>e.matchId===m.id);
        assert.equal(events.length,1);
        assert.equal(events[0].winner,snapshot.completedMatches.find(x=>x.id===m.id).winner);
      }
      await eachTablet(async t=>{
        await t.sync();
        assert.equal(t.store.hasPendingCompletedMatches(),false);
        assert.equal(t.ratings.getPendingEloEvents().length,0);
        assert.equal(t.ratings.getEloEvents().length,65+boardCount);
        const ratings = t.ratings.getEloRatings(clubId);
        assert.equal(ratings.length,31);
        for(const r of finalState.eloRatings) assert.equal(ratings.find(x=>x.player===r.player)?.elo,r.elo);
      });
      console.log(boardCount,"isolated scoring clients converged after one offline finish");
    }
  } finally {globalThis.fetch=originalFetch;process.chdir(cwd);delete globalThis.window;await rm(temp,{recursive:true,force:true});}
});
}
