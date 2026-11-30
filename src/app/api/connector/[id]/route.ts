import { z } from "zod";
import { parseLinkName } from "@/lib/connector/link-name";
import { LinkNameTakenError, disconnectConnectorLink, renameConnectorLink } from "@/lib/server/connector/links";
import { errorFields, requestLog } from "@/lib/server/log";
import { forStudent, reply } from "@/lib/server/student";

/**
 * One of the student's AI connector links.
 * PATCH { name } → 200 { link }; 400 bad name; 404 not theirs, disconnected or not an id; 409 name in use.
 * DELETE → 200 { disconnected: true }: a soft delete, the link stops working at once; 404 as PATCH.
 */
export const runtime = "nodejs";

const NO_LINK = "No such link. It may already be disconnected.";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return forStudent(request, async (student, db) => {
    const log = requestLog("connector.rename", { studentId: student.id });
    const refuse = (status: number, reason: string, error: string) => {
      log.set({ reason });
      log.end(status);
      return reply(status, { error });
    };
    try {
      if (!z.uuid().safeParse(id).success) return refuse(404, "no-link", NO_LINK);
      log.set({ linkId: id });
      const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
      const parsed = parseLinkName(body?.name);
      if ("error" in parsed) return refuse(400, "bad-name", parsed.error);
      const link = await log.step("update", () => renameConnectorLink(db, student.id, id, parsed.name));
      if (!link) return refuse(404, "no-link", NO_LINK);
      log.end(200);
      return reply(200, { link });
    } catch (e) {
      if (e instanceof LinkNameTakenError) return refuse(409, "name-taken", e.message);
      log.set({ reason: "error", ...errorFields(e) });
      log.end(500);
      throw e;
    }
  });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return forStudent(request, async (student, db) => {
    const log = requestLog("connector.disconnect", { studentId: student.id });
    const isId = z.uuid().safeParse(id).success;
    if (isId) log.set({ linkId: id });
    try {
      if (!isId || !(await log.step("update", () => disconnectConnectorLink(db, student.id, id)))) {
        log.set({ reason: "no-link" });
        log.end(404);
        return reply(404, { error: NO_LINK });
      }
      log.end(200);
      return reply(200, { disconnected: true });
    } catch (e) {
      log.set({ reason: "error", ...errorFields(e) });
      log.end(500);
      throw e;
    }
  });
}
