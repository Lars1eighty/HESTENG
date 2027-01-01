import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
// Run the real Club engines without starting Next or connecting to a club.
const modules = new Map();
function load(path) {
  if (modules.has(path)) return modules.get(path);
  const exports = {};
  modules.set(path, exports);
  const { outputText } = ts.transpileModule(
    readFileSync(path + ".ts", "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  );
  const localRequire = (name) =>
    load(
      name.startsWith("@/")
        ? resolve(name.slice(2))
        : resolve(dirname(path), name),
    );
  new Function("exports", "require", outputText)(exports, localRequire);
  return exports;
}
const { draw, ready, result, ranking } = load(resolve("lib/jyden"));
const players = (n, k) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    name: "Test " + i,
    elo: 1800 - i,
    requiresAccessibleBoard: i < k,
  }));
test("6 to 60 entrants, 0 to 3 adapted players, 3 capacities", () => {
  for (let n = 6; n <= 60; n++)
    for (let k = 0; k <= 3; k++)
      for (const count of [4, 8, 12]) {
        const entries = players(n, k);
        const { matches, pools } = draw(entries, count, [1, 2], [count], 5);
        assert.equal(pools.filter((p) => p.players.length === 4).length, n % 3);
        assert.deepEqual(
          new Set(pools.flatMap((p) => p.players)),
          new Set(entries.map((e) => e.name)),
        );
        assert.deepEqual(
          new Set(pools.map((p) => p.jyden.seed)),
          new Set(entries.slice(0, pools.length).map((x) => x.id)),
        );
        const seen = new Set();
        for (const pool of pools) {
          assert.ok(pool.jyden.entries.some((e) => e.id === pool.jyden.seed));
          const list = matches.filter((m) => m.pool === pool.name);
          assert.equal(list.length, pool.players.length === 4 ? 6 : 3);
          assert.equal(new Set(list.map((m) => m.scheduleSlot)).size, 3);
          for (const m of list) {
            assert.ok(m.board > 0 && m.board < count);
            if (m.requiresAccessibleBoardForMatch) assert.ok(m.board <= 2);
            for (const key of [
              JSON.stringify([m.player1, m.player2].sort()),
              ...[m.board, m.player1, m.player2].map(
                (x) => m.scheduleSlot + ":" + x,
              ),
            ]) {
              assert.ok(!seen.has(key));
              seen.add(key);
            }
          }
        }
      }
});
test("draw varies, blocks invalid capacity and waits for both games", () => {
  const p = players(8, 2);
  assert.throws(() => draw(p, 2, [], [], 5));
  assert.throws(() => draw(p, 1, [1], [], 5));
  assert.ok(
    new Set(
      Array.from({ length: 20 }, () =>
        JSON.stringify(draw(p, 2, [1], [], 5).pools[0].players),
      ),
    ).size > 1,
  );
  const { matches } = draw(p, 2, [1], [], 5);
  assert.equal(matches.filter((m) => ready(m, matches)).length, 2);
  matches[0].status = "finished";
  assert.equal(matches.filter((m) => ready(m, matches)).length, 1);
  matches[1].status = "finished";
  assert.equal(matches.filter((m) => ready(m, matches)).length, 2);
  const m = { ...matches[2], clubId: "test", clubNightId: "test" };
  assert.throws(() => result(m, 3, 3));
  assert.throws(() => result(m, 2, 1));
  assert.throws(() => result(result(m, 3, 0), 3, 0));
});
test("head to head before leg difference", () => {
  const pool = { name: "A", players: ["A", "B", "C", "D"] };
  const games = ["AB32", "AC03", "AD32", "BC30", "BD30", "CD03"].map(
    ([player1, player2, a, b], id) => ({
      player1,
      player2,
      score1: +a,
      score2: +b,
      id,
      pool: "A",
      status: "finished",
    }),
  );
  assert.equal(ranking(pool, games)[0].player, "A");
});
