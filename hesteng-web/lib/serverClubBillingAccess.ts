import "server-only";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getPrisma } from "@/lib/prisma";
import { checkClubBillingAccess } from "@/lib/clubBillingAccess";

// Check current membership on every operation, including after an admin is demoted.
// Database and session errors propagate so the caller cannot proceed on failure.
export async function getClubBillingAccess(requestedClubId: unknown) {
  const session = await getServerSession(authOptions);
  return checkClubBillingAccess(session?.user?.id, requestedClubId, (userId, clubId) =>
    getPrisma().clubMembership.findUnique({
      where: { userId_clubId: { userId, clubId } },
      select: { userId: true, clubId: true, role: true },
    })
  );
}
