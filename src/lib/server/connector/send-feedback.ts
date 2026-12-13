/**
 * send_feedback (2026-12-13): the student's feedback on Orca itself, sent by their AI when they say they
 * have some. Stored as the app's own feedback prompts are (`recordFeedback`, spot "chat"), under the same
 * `feedback` rate action (no limit since #145). The note arrives trimmed and screened; the log line carries its length, never it.
 */
import type { FeedbackSent } from "@/lib/connector/mcp";
import { recordFeedback } from "@/lib/server/feedback";
import { logEvent } from "@/lib/server/log";
import { rateLimit } from "@/lib/server/rate-limit";
import type { OrcaSupabase } from "@/lib/supabase/server";

export async function sendFeedback(db: OrcaSupabase, ownerId: string, linkId: string | null, input: { note: string | null; rating: "up" | "down" | null }): Promise<FeedbackSent | { error: string; code?: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, route: "/api/mcp/[token]" } as const;
  const verdict = await rateLimit(db, ownerId, "feedback");
  if (!verdict.ok) return { error: verdict.message, code: "rate-limited" };
  const id = await recordFeedback(db, ownerId, { spot: "chat", rating: input.rating, note: input.note, page: null, dismissed: false });
  logEvent("info", "connector.feedback", { ...logged, ids: { ...(linkId ? { linkId } : {}), feedbackId: id }, data: { rating: input.rating, chars: input.note?.length ?? 0 } });
  return { recorded: true, id };
}
