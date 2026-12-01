import { z } from "zod";
import { LIMITS } from "@/lib/limits";
import { CourseScheduleSchema, ReviewConfigSchema } from "@/lib/supabase/app-rows";
import { acceptNotes } from "@/lib/server/notes";
import { forStudent, reply } from "@/lib/server/student";

export const runtime = "nodejs";

/**
 * Course overrides are intentionally a separate endpoint from account-wide profile defaults. Notes for
 * Orca are screened here (src/lib/server/notes.ts). The schedule (when the class meets, the review
 * weekdays) is course-only; null = not set.
 */
const requestSchema = z.object({
  courseId: z.uuid(),
  reviewConfig: ReviewConfigSchema.nullable(),
  schedule: CourseScheduleSchema.nullable(),
  notes: z.string().max(LIMITS.notesChars).nullable(),
});

/** JSON with object keys sorted, so a jsonb column read back (Postgres reorders keys) compares equal to what was sent. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
}

export async function PUT(request: Request) {
  return forStudent(request, { event: "course.settings", route: "/api/course-settings" }, async (student, db, log) => {
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid" });
      return reply(400, { error: "Those course settings aren't valid (notes are at most 1,000 characters; each class ends after it starts)." });
    }
    log.set({ courseId: parsed.data.courseId });
    // The course as stored: whether it's theirs (as ownsCourse reads it), and what the save changes.
    const { data: course, error: readError } = await log.step("read", async () => await db.from("courses").select("review_config, schedule, orca_notes").eq("owner_id", student.id).eq("id", parsed.data.courseId).is("deleted_at", null).maybeSingle());
    if (readError) throw new Error(`Couldn't read the course: ${readError.message}`);
    if (!course) {
      log.set({ reason: "no-course" });
      return reply(404, { error: "No such course." });
    }
    const notes = await acceptNotes(db, student.id, parsed.data.notes);
    if (!notes.ok) {
      log.set({ reason: "injection" });
      return notes.response;
    }
    const { error } = await log.step("save", async () =>
      await db
        .from("courses")
        .update({ review_config: parsed.data.reviewConfig, schedule: parsed.data.schedule, orca_notes: notes.text })
        .eq("owner_id", student.id)
        .eq("id", parsed.data.courseId),
    );
    if (error) {
      log.set({ reason: "save-failed" });
      return reply(500, { error: "Orca couldn't save this course's settings." });
    }
    const changed = [
      ...(stable(course.review_config) !== stable(parsed.data.reviewConfig) ? ["reviewConfig"] : []),
      ...(stable(course.schedule) !== stable(parsed.data.schedule) ? ["schedule"] : []),
      ...(course.orca_notes !== notes.text ? ["notes"] : []),
    ];
    log.milestone("course.settings", { changed });
    return reply(200, { reviewConfig: parsed.data.reviewConfig, schedule: parsed.data.schedule, notes: notes.text });
  });
}
