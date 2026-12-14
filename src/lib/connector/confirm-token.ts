/**
 * The confirmation token of edit_topics and edit_objectives (owner, 2026-12-13: the student confirms every
 * change to their topics and objectives before it happens). A call without a token changes nothing and
 * returns a preview with this token; the same changes sent again with it apply. The token is an HMAC of
 * the student, course, kind, the exact changes, the course's topics and objectives as the preview saw them
 * (`state`), and when it was issued, so it fits nothing else: not other changes, not the same changes after
 * the course changed (the student never saw that before and after), and not after `CONFIRM_TTL_MS`.
 * It proves the preview came first; the tool's instructions have Claude ask the student in between.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** How long a preview's token holds. */
export const CONFIRM_TTL_MS = 30 * 60_000;

export interface ConfirmSubject {
  ownerId: string;
  courseId: string;
  kind: "topics" | "objectives";
  /** The changes in order, as they will be applied. */
  edits: readonly unknown[];
  /** A fingerprint of the course's structure the changes apply to (`structureState`). */
  state: string;
}

/** The course's topics and objectives as a preview sees them: names, review, placement and merges. */
export function structureState(structure: { topics: ReadonlyArray<{ id: string; name: string; review: string; mergedInto?: string }>; objectives: Readonly<Record<string, { id: string; topicId: string; name: string; review: string; mergedInto?: string }>> }): string {
  const topics = [...structure.topics].map((t) => [t.id, t.name, t.review, t.mergedInto ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const objectives = Object.values(structure.objectives).map((o) => [o.id, o.topicId, o.name, o.review, o.mergedInto ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256").update(JSON.stringify([topics, objectives])).digest("base64url");
}

function sign(key: Buffer, subject: ConfirmSubject, issued: number): string {
  return createHmac("sha256", key).update(JSON.stringify([subject.ownerId, subject.courseId, subject.kind, subject.edits, subject.state, issued])).digest("base64url").slice(0, 22);
}

export function confirmToken(key: Buffer, subject: ConfirmSubject, now: number = Date.now()): string {
  const issued = Math.floor(now / 1000);
  return `${issued.toString(36)}.${sign(key, subject, issued)}`;
}

export type TokenCheck = "ok" | "expired" | "mismatch";

export function checkToken(key: Buffer, subject: ConfirmSubject, token: string, now: number = Date.now()): TokenCheck {
  const [stamp, mac, extra] = token.split(".");
  if (!stamp || !mac || extra !== undefined || !/^[0-9a-z]{1,10}$/.test(stamp)) return "mismatch";
  const issued = parseInt(stamp, 36);
  const want = Buffer.from(sign(key, subject, issued));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "mismatch";
  const age = now - issued * 1000;
  return age < -60_000 || age > CONFIRM_TTL_MS ? "expired" : "ok";
}
