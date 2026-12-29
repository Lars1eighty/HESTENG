// Server-only policy for future subscription operations. Never accept a role
// or a user ID from a checkout request or a shared club-night snapshot.
type Membership = { userId: string; clubId: string; role: string };
type Lookup = (userId: string, clubId: string) => Promise<Membership | null>;

export async function checkClubBillingAccess(
  sessionUserId: string | undefined,
  clubId: unknown,
  lookup: Lookup,
) {
  if (!sessionUserId?.trim()) return { allowed: false, status: 401 } as const;
  if (typeof clubId !== "string" || !clubId || clubId.trim() !== clubId)
    return { allowed: false, status: 400 } as const;
  const membership = await lookup(sessionUserId, clubId);
  if (!membership || membership.userId !== sessionUserId ||
      membership.clubId !== clubId || membership.role !== "ADMIN")
    return { allowed: false, status: 403 } as const;
  return { allowed: true, userId: sessionUserId, clubId } as const;
}
