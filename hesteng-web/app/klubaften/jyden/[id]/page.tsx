"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useKlubaften } from "@/context/KlubaftenContext";
import { useOptionalCurrentUser } from "@/context/CurrentUserContext";
import { getPlayerRegistry } from "@/lib/playerRegistry";
import {
  applyEloForCompletedMatch,
  DEFAULT_ELO,
  getEloRatings,
} from "@/lib/eloRatingEngine";
import { getCompletedMatchInClub, saveCompletedMatch } from "@/lib/matchStore";
import { normalizeName } from "@/lib/playerIdentity";
import { draw, ranking, ready, result, type Plan } from "@/lib/jyden";
import type { ClubMatch } from "@/lib/matchEngine";
import styles from "./night.module.css";

export default function Jyden() {
  const { id } = useParams<{ id: string }>();
  const { currentClubId } = useKlubaften();
  return <Night key={currentClubId + id} id={id} />;
}

function Night({ id }: { id: string }) {
  const {
    clubNights,
    currentClubId,
    isSharedStateReady,
    createClubNight,
    updateClubNight,
    finishClubNight,
  } = useKlubaften();
  const user = useOptionalCurrentUser();
  const router = useRouter();
  const [tv, setTv] = useState(false);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [count, setCount] = useState(12);
  const [leg, setLeg] = useState(5);
  const [lanes, setLanes] = useState<Record<number, number>>({});
  const [preview, setPreview] = useState<Plan>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const night = clubNights.find(
    (n) => n.id === id && n.clubId === currentClubId && n.pools[0]?.jyden,
  );
  const admin =
    user?.currentUser.memberships.some(
      (m) => m.clubId === currentClubId && m.role === "ADMIN",
    ) && !tv;
  const setup = id === "ny";
  const data = setup ? preview : night;
  const matches = data?.matches ?? [];
  const pools = data?.pools ?? [];
  const pages = Math.max(1, Math.ceil(pools.length / 2));
  useEffect(() => {
    if (new URLSearchParams(location.search).get("tv") === "1") setTv(true);
  }, []);
  useEffect(() => {
    if (!tv) return;
    const t = setInterval(() => setPage((i) => (i + 1) % pages), 12000);
    return () => clearInterval(t);
  }, [tv, pages]);
  if (!isSharedStateReady) return <p>Henter klubaften…</p>;
  if ((setup && !admin) || (!setup && !night))
    return (
      <Link href="/klubaften">
        Tilbage til Klubaften · Kontrollér klub og adgang
      </Link>
    );
  const ratings = getEloRatings(currentClubId);
  const players = getPlayerRegistry(currentClubId).map((p) => ({
    ...p,
    elo:
      (
        ratings.find((x) => x.playerId === p.id) ??
        ratings.find((x) => normalizeName(x.player) === normalizeName(p.name))
      )?.elo ?? DEFAULT_ELO,
  }));
  const open = night?.status === "active" && admin;
  const done = matches.filter((m) => m.status === "finished").length;
  const search = (name: string) =>
    normalizeName(name).includes(normalizeName(filter));
  const boards = Array.from(
    { length: Math.min(99, Math.max(0, count)) },
    (_, i) => i + 1,
  );
  function generate() {
    try {
      const entries = players.filter((p) => selection.includes(p.id));
      if (entries.length !== selection.length)
        throw Error("Kontrollér tilmeldingerne igen.");
      setPreview(
        draw(
          entries,
          count,
          boards.filter((b) => lanes[b] === 1),
          boards.filter((b) => lanes[b] === 2),
          leg,
        ),
      );
      setFilter("");
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function approve() {
    if (!preview || !admin || busy) return;
    setBusy(true);
    const date = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Copenhagen",
    }).format(new Date());
    const created = createClubNight({
      name: "Jyden 2027 · Fase 1",
      date,
      jyden: preview,
    });
    router.replace("/klubaften/jyden/" + created.id);
  }
  function startRound(m: ClubMatch) {
    if (!open || !ready(m, matches)) return;
    updateClubNight(id, (n) => ({
      ...n,
      matches: n.matches.map((x) =>
        x.pool === m.pool && x.round === m.round && x.status === "pending"
          ? { ...x, status: "live", startedAt: new Date().toISOString() }
          : x,
      ),
    }));
  }
  function record(m: ClubMatch, score: string) {
    if (!open || !ready(m, matches) || !score) return;
    const [a, b] = score.split("-").map(Number);
    if (
      !confirm(
        m.player1 +
          " " +
          a +
          " – " +
          b +
          " " +
          m.player2 +
          "? Resultatet tæller i ELO.",
      )
    )
      return;
    try {
      const saved = getCompletedMatchInClub(currentClubId, m.id);
      if (saved && (saved.score1 !== a || saved.score2 !== b))
        throw Error(
          "Kampen har allerede et andet resultat. Kontrollér historikken.",
        );
      const completed = saved ?? result(m, a, b);
      if (!saved) saveCompletedMatch(completed);
      applyEloForCompletedMatch(completed);
      updateClubNight(id, (n) => ({
        ...n,
        matches: n.matches.map((x) =>
          x.id === m.id
            ? {
                ...x,
                status: "finished",
                score1: a,
                score2: b,
                winner: completed.winner,
                finishedAt: completed.finishedAt,
              }
            : x,
        ),
      }));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <main className={styles.night} data-tv={tv}>
      <nav>
        <Link href="/klubaften">← Klubaften</Link>
        {night && (
          <>
            <button
              onClick={() => {
                setFilter("");
                setPage(0);
                setTv(!tv);
              }}
            >
              {tv ? "Luk storskærm" : "Storskærm"}
            </button>
            <button onClick={() => window.print()}>Udskriv alle</button>
          </>
        )}
      </nav>
      <header>
        <div>
          <small>HESTENG CLUB　 /　 {night?.date ?? "NY KLUBAFTEN"}</small>
          <h1>Jyden 2027 · Fase 1</h1>
        </div>
        {data && (
          <strong>
            {done} / {matches.length} kampe · {pools.length} puljer{" "}
            {tv && " · " + (page + 1) + "/" + pages}
          </strong>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {setup && !preview && (
        <section>
          <h2>Tilmelding · {selection.length} spillere</h2>
          <label>
            Baner{" "}
            <input
              type="number"
              min={1}
              max={99}
              value={count || ""}
              onChange={(e) => setCount(Number(e.target.value))}
            />
          </label>
          <select
            aria-label="Kampformat"
            value={leg}
            onChange={(e) => setLeg(+e.target.value)}
          >
            {[1, 3, 5, 7, 9].map((n) => (
              <option key={n} value={n}>
                Bedst af {n}
              </option>
            ))}
          </select>
          <p>Tryk på banen for at skifte mellem normal, handicap og lukket.</p>
          {boards.map((b) => (
            <button
              key={b}
              onClick={() =>
                setLanes({ ...lanes, [b]: ((lanes[b] || 0) + 1) % 3 })
              }
            >
              {b} {["", "♿", "Lukket"][lanes[b] || 0]}
            </button>
          ))}
          <nav>
            <input
              placeholder="Søg spiller"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button onClick={() => setSelection(players.map((p) => p.id))}>
              Vælg alle
            </button>
            <button onClick={() => setSelection([])}>Ryd</button>
            <button className={styles.primary} onClick={generate}>
              Træk lod
            </button>
          </nav>
          <div className={styles.players}>
            {players
              .filter((p) => search(p.name))
              .map((p) => (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    checked={selection.includes(p.id)}
                    onChange={(e) =>
                      setSelection(
                        e.target.checked
                          ? [...selection, p.id]
                          : selection.filter((x) => x !== p.id),
                      )
                    }
                  />{" "}
                  {p.name} {p.requiresAccessibleBoard && "♿"} · {p.elo}
                </label>
              ))}
          </div>
        </section>
      )}
      {preview && (
        <nav>
          <button onClick={() => setPreview(undefined)}>Ret tilmelding</button>
          <button onClick={generate}>Træk om</button>
          <button disabled={busy} className={styles.primary} onClick={approve}>
            Godkend og start
          </button>
        </nav>
      )}
      {night && !tv && (
        <nav>
          <input
            value={filter}
            placeholder="Find min pulje"
            onChange={(e) => setFilter(e.target.value)}
          />
          {open && done === matches.length && (
            <button
              onClick={() => {
                if (confirm("Afslut fase 1 og arkivér?")) finishClubNight(id);
              }}
            >
              Afslut fase 1
            </button>
          )}
        </nav>
      )}
      {data && (
        <p>
          ★ Seedet · K kampe · V sejre · DartConnect{" "}
          {open && " · Vælg slutresultat i kampens rækkefølge"}
        </p>
      )}
      <div className={styles.grid}>
        {pools.map((pool, i) => {
          const list = matches.filter((m) => m.pool === pool.name);
          const finished = list.every((m) => m.status === "finished");
          return (
            <article
              key={pool.name}
              className={
                (tv ? Math.floor(i / 2) !== page : !pool.players.some(search))
                  ? styles.hidden
                  : ""
              }
            >
              <header>
                <h2>{pool.name}</h2>
                <strong>
                  Bane {[...new Set(list.map((m) => m.board))].join(" + ")}
                </strong>
              </header>
              <table>
                <thead>
                  <tr>
                    <th>Spiller</th>
                    <th>K</th>
                    <th>V</th>
                    <th>Legs</th>
                    <th>+/−</th>
                  </tr>
                </thead>
                <tbody>
                  {ranking(pool, matches).map((r, index) => {
                    const p = pool.jyden?.entries.find(
                      (x) => x.name === r.player,
                    );
                    return (
                      <tr key={r.player}>
                        <td>
                          {finished && r.tied ? "=" : index + 1}{" "}
                          {p?.id === pool.jyden?.seed && "★ "}
                          {r.player} {preview && p?.elo}
                        </td>
                        <td>{r.played}</td>
                        <td>{r.wins}</td>
                        <td>
                          {r.legsFor}–{r.legsAgainst}
                        </td>
                        <td>{r.legsFor - r.legsAgainst}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {finished && ranking(pool, matches).some((r) => r.tied) && (
                <p>Ligelig placering · Turneringslederen afgør rækkefølgen</p>
              )}
              {list.map((m) => {
                const active = ready(m, matches);
                const target = (m.bestOfLegs + 1) / 2;
                return (
                  <div className={styles.match} key={m.id}>
                    <div>
                      <small>
                        R{m.round} · B{m.board}{" "}
                        {m.requiresAccessibleBoardForMatch && "♿"} ·{" "}
                        {pool.players.length === 4
                          ? "Selvtælling"
                          : "Tæller " +
                            pool.players.find(
                              (x) => x !== m.player1 && x !== m.player2,
                            )}
                      </small>
                      <br />
                      {m.player1} – {m.player2}
                    </div>
                    {m.status === "finished" ? (
                      <b>
                        {m.score1}–{m.score2}
                      </b>
                    ) : (
                      <>
                        <span className={styles.paper}>___ – ___</span>
                        <div className={styles.screen}>
                          {active && open ? (
                            <>
                              {m.status === "pending" && (
                                <button onClick={() => startRound(m)}>
                                  Start runde
                                </button>
                              )}
                              <select
                                aria-label={
                                  "Resultat " + m.player1 + " mod " + m.player2
                                }
                                value=""
                                onChange={(e) => record(m, e.target.value)}
                              >
                                <option value="">
                                  {m.status === "live" ? "I gang" : "Resultat"}
                                </option>
                                {Array.from({ length: target }, (_, i) => [
                                  target + "-" + i,
                                  i + "-" + target,
                                ])
                                  .flat()
                                  .map((x) => (
                                    <option key={x}>{x}</option>
                                  ))}
                              </select>
                            </>
                          ) : active ? (
                            m.status === "live" ? (
                              "I gang"
                            ) : (
                              "Klar"
                            )
                          ) : (
                            "Venter"
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>
    </main>
  );
}
