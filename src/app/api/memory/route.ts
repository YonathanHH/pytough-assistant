import { type NextRequest } from "next/server";
import { countMemories, forget, listRecent } from "@/lib/memory/store";

/**
 * GET  /api/memory?sessionId=&limit=   recent exchanges, newest first
 * DELETE /api/memory?sessionId=        forget one session, or everything
 *
 * Deleting is unscoped by design when no session is given: "forget everything" has to
 * be reachable, because memory persists across restarts and a user who wants it gone
 * should not have to delete a directory by hand.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const sessionId = params.get("sessionId") ?? undefined;
  const limit = Math.min(Number(params.get("limit") ?? 50) || 50, 200);

  try {
    const [entries, total] = await Promise.all([listRecent(limit, sessionId), countMemories()]);
    return Response.json({ total, entries });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not read memory." },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get("sessionId") ?? undefined;
  try {
    await forget(sessionId);
    return Response.json({ ok: true, scope: sessionId ? "session" : "all" });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not clear memory." },
      { status: 500 },
    );
  }
}
