import { DEMO_CLUB_ID } from "@/data/clubs";
import { normalizeName } from "@/lib/playerIdentity";
import type { ClubMatch } from "@/lib/matchEngine";
import type { CompletedMatch } from "@/lib/matchStore";
import type { EloRatingEvent } from "@/lib/eloRatingEngine";
import type { SharedClubNightState } from "@/lib/serverClubNightStateStore";

const same = (a: string | undefined, b: string | undefined) =>
  typeof a === "string" && typeof b === "string" && !!normalizeName(a) && normalizeName(a) === normalizeName(b);
const club = (id?: string) => id ?? DEMO_CLUB_ID;

export function isRankedTournamentCompletion(match: CompletedMatch, fixture?: ClubMatch, nightId?: string, clubId?: string) {
  if (!fixture || fixture.eloEligibility !== "tournament-single" || !nightId ||
      match.id !== fixture.id || match.clubNightId !== nightId ||
      (fixture.clubNightId && fixture.clubNightId !== nightId) ||
      club(match.clubId) !== club(clubId) ||
      (fixture.clubId && club(fixture.clubId) !== club(clubId)) ||
      match.status !== "finished" || !same(match.player1, fixture.player1) ||
      !same(match.player2, fixture.player2) || same(match.player1, match.player2)) return false;
  const best = match.bestOfLegs;
  if (!Number.isInteger(best) || best < 1 || best % 2 !== 1 ||
      !Number.isInteger(match.score1) || !Number.isInteger(match.score2) ||
      match.score1 < 0 || match.score2 < 0) return false;
  const target = (best + 1) / 2;
  return (match.score1 === target && match.score2 < target && same(match.winner, match.player1)) ||
    (match.score2 === target && match.score1 < target && same(match.winner, match.player2));
}

export function sameEloMatchResult(a: EloRatingEvent, b: EloRatingEvent) {
  return club(a.clubId) === club(b.clubId) && a.matchId === b.matchId &&
    a.clubNightId === b.clubNightId && same(a.player1, b.player1) &&
    same(a.player2, b.player2) && same(a.winner, b.winner) && same(a.loser, b.loser);
}

export function isServerRankedEloEvent(event: EloRatingEvent, state: SharedClubNightState) {
  if (!event?.matchId || !event.clubNightId || typeof event.createdAt !== "string" || !Number.isFinite(Date.parse(event.createdAt))) return false;
  const night = state.clubNights.find(n => n.id === event.clubNightId && club(n.clubId) === club(event.clubId));
  if (!night || night.status === "aborted") return false;
  const fixture = night.matches.find(m => m.id === event.matchId);
  const completed = state.completedMatches.find(m => m.id === event.matchId && club(m.clubId) === club(event.clubId));
  if (!completed || fixture?.status !== "finished" || !isRankedTournamentCompletion(completed, fixture, night.id, night.clubId)) return false;
  if (!same(fixture.winner, completed.winner) || fixture.score1 !== completed.score1 || fixture.score2 !== completed.score2) return false;
  return same(event.player1, completed.player1) && same(event.player2, completed.player2) &&
    same(event.winner, completed.winner) &&
    same(event.loser, same(completed.winner, completed.player1) ? completed.player2 : completed.player1);
}
