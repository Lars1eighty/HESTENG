import { NextRequest, NextResponse } from "next/server";
import {
  readSharedClubDataState,
  writeValidatedSharedClubData,
} from "@/lib/serverSharedClubDataStore";

export const runtime = "nodejs";

export async function GET() {
  const state = await readSharedClubDataState();
  return NextResponse.json(state);
}

export async function POST(request: NextRequest) {
  const body = await request.json();
  const state = await writeValidatedSharedClubData(body, body?.mode === "replace");

  return NextResponse.json(state);
}
