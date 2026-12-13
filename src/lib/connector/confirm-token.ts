/**
 * The confirmation token of edit_topics and edit_objectives (owner, 2026-12-13: the student confirms every
 * change to their topics and objectives before it happens). A call without a token changes nothing and
 * returns a preview with this token; the same changes sent again with it apply. The token is an HMAC of
 * the student, course, kind and the exact changes, so it can't be guessed and fits nothing else; it
 * proves the preview came first, and the tool's instructions have Claude ask the student in between.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface ConfirmSubject {
  ownerId: string;
  courseId: string;
  kind: "topics" | "objectives";
  /** The changes in order, as they will be applied. */
  edits: readonly unknown[];
}

export function confirmToken(key: Buffer, subject: ConfirmSubject): string {
  return createHmac("sha256", key).update(JSON.stringify([subject.ownerId, subject.courseId, subject.kind, subject.edits])).digest("base64url").slice(0, 22);
}

export function tokenMatches(key: Buffer, subject: ConfirmSubject, token: string): boolean {
  const want = Buffer.from(confirmToken(key, subject));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}
