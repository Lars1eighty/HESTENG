import { getCompactPoolSizes, shufflePlayers } from "./thuPoolEngine";
import { createRoundRobin, type ClubMatch } from "./matchEngine";
import { calculatePoolStandings } from "./standingsEngine";
import { normalizeName } from "./playerIdentity";
import type { CompletedMatch, CompletedPlayerStats } from "./matchStore";

export type Entrant = {
  id: string;
  name: string;
  elo: number;
  requiresAccessibleBoard?: boolean;
};
export type JydenPool = {
  name: string;
  players: string[];
  jyden: { seed: string; entries: Entrant[] };
};
export type Plan = {
  pools: JydenPool[];
  matches: ClubMatch[];
  boardCount: number;
  handicapBoards: number[];
};

export function draw(
  entries: Entrant[],
  boardCount: number,
  accessible: number[],
  closed: number[],
  bestOfLegs: number,
): Plan {
  const n = entries.length;
  if (
    n < 6 ||
    n > 78 ||
    new Set(entries.map((p) => normalizeName(p.name))).size !== n ||
    new Set(entries.map((p) => p.id)).size !== n ||
    entries.some(
      (p) =>
        !p.name.trim() ||
        p.name.includes("|||") ||
        p.name === "__BYE__" ||
        !Number.isFinite(p.elo),
    )
  )
    throw Error("Vælg 6–78 forskellige spillere med gyldige navne og ELO.");
  if (
    !Number.isInteger(boardCount) ||
    boardCount < 1 ||
    boardCount > 99 ||
    ![1, 3, 5, 7, 9].includes(bestOfLegs)
  )
    throw Error("Kontrollér baner og kampformat.");
  const boards = Array.from({ length: boardCount }, (_, i) => i + 1).filter(
    (b) => !closed.includes(b),
  );
  const handicapBoards = boards.filter((b) => accessible.includes(b));
  const sizes = shufflePlayers(getCompactPoolSizes(n));
  const sorted = shufflePlayers(entries).sort((a, b) => b.elo - a.elo);
  const seeds = shufflePlayers(sorted.slice(0, sizes.length));
  const rest = shufflePlayers(sorted.slice(sizes.length));
  const groups = seeds.map((s) => [s]);
  const needs = (g: Entrant[]) =>
    g.filter((x) => x.requiresAccessibleBoard).length;
  // Spread accessible places before drawing the remaining seats.
  for (const p of rest.filter((p) => p.requiresAccessibleBoard)) {
    const i = shufflePlayers(groups.map((_, i) => i))
      .filter((i) => groups[i].length < sizes[i])
      .sort(
        (a, b) => needs(groups[a]) - needs(groups[b]) || sizes[a] - sizes[b],
      )[0];
    groups[i].push(p);
  }
  const other = rest.filter((p) => !p.requiresAccessibleBoard);
  const pools = groups.map((g, i) => {
    while (g.length < sizes[i]) g.push(other.pop()!);
    const entries = shufflePlayers(g);
    return {
      name: "Pulje " + String.fromCharCode(65 + i),
      players: entries.map((x) => x.name),
      jyden: { seed: g[0].id, entries },
    };
  });
  const matches: ClubMatch[] = [];
  const free = new Map(boards.map((b) => [b, 1]));
  const byName = new Map(entries.map((p) => [p.name, p]));
  for (const pool of [...pools].sort(
    (a, b) =>
      needs(b.jyden.entries) - needs(a.jyden.entries) ||
      b.players.length - a.players.length,
  )) {
    const width = pool.players.length - 2;
    const required = Math.min(width, needs(pool.jyden.entries));
    if (required > handicapBoards.length || width > boards.length)
      throw Error(
        "For få egnede baner. Kontrollér handicapbaner og lukkede baner.",
      );
    const available = [...boards].sort(
      (a, b) =>
        free.get(a)! - free.get(b)! ||
        Number(accessible.includes(a)) - Number(accessible.includes(b)),
    );
    const reserved = available
      .filter((b) => accessible.includes(b))
      .slice(0, required);
    const lanes = [
      ...reserved,
      ...available.filter((b) => !reserved.includes(b)),
    ].slice(0, width);
    const start = Math.max(...lanes.map((b) => free.get(b)!));
    lanes.forEach((b) => free.set(b, start + 3));
    createRoundRobin(pool.players).forEach((pairs, r) => {
      pairs
        .map((pair) => {
          const [a, b] = pair.split("|||").map((name) => byName.get(name)!);
          return {
            a,
            b,
            adapted: Boolean(
              a.requiresAccessibleBoard || b.requiresAccessibleBoard,
            ),
          };
        })
        .sort((x, y) => Number(y.adapted) - Number(x.adapted))
        .forEach(({ a, b, adapted }, i) => {
          const board = lanes[i];
          matches.push({
            id: "preview-" + matches.length,
            pool: pool.name,
            round: r + 1,
            order: matches.length + 1,
            scheduleSlot: start + r,
            player1: a.name,
            player1Id: a.id,
            player2: b.name,
            player2Id: b.id,
            board,
            boardType: accessible.includes(board) ? "handicap" : "normal",
            requiresAccessibleBoardForMatch: adapted,
            bestOfLegs,
            score1: 0,
            score2: 0,
            status: "pending",
          });
        });
    });
  }
  return { pools, matches, boardCount, handicapBoards };
}

export function ready(m: ClubMatch, all: ClubMatch[]) {
  const lanes = all
    .filter((x) => x.pool === m.pool && x.round === m.round)
    .map((x) => x.board);
  return (
    m.status !== "finished" &&
    !all.some(
      (x) =>
        x.scheduleSlot < m.scheduleSlot &&
        x.status !== "finished" &&
        (x.pool === m.pool || lanes.includes(x.board)),
    )
  );
}

export function ranking(
  pool: { name: string; players: string[] },
  all: ClubMatch[],
) {
  const rows = calculatePoolStandings(pool.name, pool.players, all);
  const enriched = rows.map((row) => {
    const tied = rows.filter((x) => x.wins === row.wins).map((x) => x.player);
    const mini = calculatePoolStandings(
      pool.name,
      tied,
      all.filter((x) => tied.includes(x.player1) && tied.includes(x.player2)),
    );
    return { ...row, head: mini.find((x) => x.player === row.player)!.wins };
  });
  const compare = (a: (typeof enriched)[number], b: typeof a) =>
    b.wins - a.wins ||
    b.head - a.head ||
    b.legsFor - b.legsAgainst - (a.legsFor - a.legsAgainst) ||
    b.legsFor - a.legsFor;
  return enriched
    .sort(compare)
    .map((x) => ({
      ...x,
      tied: enriched.some((y) => x !== y && !compare(x, y)),
    }));
}

export function result(m: ClubMatch, a: number, b: number): CompletedMatch {
  const target = (m.bestOfLegs + 1) / 2;
  if (
    !m.clubNightId ||
    !m.clubId ||
    m.status === "finished" ||
    ![a, b].every(Number.isInteger) ||
    Math.max(a, b) !== target ||
    Math.min(a, b) < 0 ||
    a === b
  )
    throw Error("Ugyldigt slutresultat");
  const stats = (
    name: string,
    playerId: string | undefined,
    legs: number,
  ): CompletedPlayerStats => ({
    name,
    playerId,
    legs,
    totalScored: 0,
    entries: 0,
    average: 0,
    checkouts: legs,
    checkoutAttempts: 0,
    checkoutPercent: 0,
    oneEighties: 0,
    fastestLegDarts: null,
  });
  return {
    ...m,
    score1: a,
    score2: b,
    winner: a > b ? m.player1 : m.player2,
    status: "finished",
    finishedAt: new Date().toISOString(),
    legsPlayed: a + b,
    players: [
      stats(m.player1, m.player1Id, a),
      stats(m.player2, m.player2Id, b),
    ],
  };
}
