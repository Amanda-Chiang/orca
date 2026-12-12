/**
 * set_preferences: the account's Notes for Orca (every class) and how the student marks confusion in
 * handwritten notes, saved as Settings saves them (PUT /api/account-notes, PUT /api/marker-notes):
 * cleaned and screened, a refusal naming the span, every hit logged. Also the account's default
 * review settings (`profiles.default_review_config`, as Settings saves them; null in the row means
 * Orca's defaults, `DEFAULT_CONFIG`).
 */
import type { Preferences } from "@/lib/connector/mcp";
import { DEFAULT_CONFIG, type ReviewConfig } from "@/lib/data";
import { LIMITS } from "@/lib/limits";
import { logEvent } from "@/lib/server/log";
import { screenNotes } from "@/lib/server/notes";
import { ReviewConfigSchema } from "@/lib/supabase/app-rows";
import type { Json } from "@/lib/supabase/database.types";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** The stored account default, or Orca's when none is stored. A stored one that doesn't parse throws (as the app's load does). */
export function reviewDefaultsOf(raw: Json | null): ReviewConfig {
  return raw === null ? DEFAULT_CONFIG : (ReviewConfigSchema.parse(raw) as ReviewConfig);
}

/** The review settings a course runs on: its own (`courses.review_config`) when set, else the account's. A stored one that doesn't parse throws. */
export function effectiveReview(own: Json | null, accountDefault: Json | null): { config: ReviewConfig; inherited: boolean } {
  return own === null ? { config: reviewDefaultsOf(accountDefault), inherited: true } : { config: ReviewConfigSchema.parse(own) as ReviewConfig, inherited: false };
}

/** As effectiveReview, but an unreadable stored setting is said, not thrown: a read tool still answers the rest. */
export function readReview(own: Json | null, accountDefault: Json | null, who: { userId: string; courseId: string }): { config: ReviewConfig; inherited: boolean } | { error: string } {
  try {
    return effectiveReview(own, accountDefault);
  } catch (e) {
    logEvent("warn", "connector.review-unreadable", { source: "connector", provider: "connector", ...who, reason: own === null ? "account-default-unreadable" : "course-config-unreadable", error: e, data: {} });
    return { error: "Orca can't read this course's review settings; the student can set them again in the course's settings." };
  }
}

export async function setPreferences(db: OrcaSupabase, ownerId: string, change: Partial<Preferences>): Promise<Preferences | { error: string }> {
  const row: { orca_notes?: string | null; marker_notes?: string | null; default_review_config?: Json } = {};
  if (change.notes !== undefined) {
    const notes = await screenNotes(db, ownerId, change.notes);
    if (!notes.ok) return { error: notes.error };
    row.orca_notes = notes.text;
  }
  if (change.markerNotes !== undefined) {
    const markers = await screenNotes(db, ownerId, change.markerNotes, { kind: "marker_notes", maxChars: LIMITS.markerChars });
    if (!markers.ok) return { error: markers.error };
    row.marker_notes = markers.text;
  }
  if (change.reviewDefaults !== undefined) row.default_review_config = ReviewConfigSchema.parse(change.reviewDefaults) as unknown as Json;
  const { data, error } = await db.from("profiles").update(row).eq("owner_id", ownerId).select("orca_notes, marker_notes, default_review_config").maybeSingle();
  if (error) throw new Error(`Couldn't save the preferences: ${error.message}`);
  if (!data) return { error: "Orca couldn't find this account." };
  return { notes: data.orca_notes, markerNotes: data.marker_notes, reviewDefaults: reviewDefaultsOf(data.default_review_config) };
}
