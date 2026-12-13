/**
 * The two reads `POST /api/materials/[id]/process` makes only to name its log line. Neither may
 * change the response: a read that errors or throws answers "unknown" (the milestone is skipped).
 */
import type { OrcaSupabase } from "@/lib/supabase/server";

/** The material's latest upload run before processing: `{ known: false }` when it couldn't be read. */
export async function priorRunStatus(db: OrcaSupabase, ownerId: string, materialId: string): Promise<{ known: true; status: string | null } | { known: false }> {
  try {
    const { data, error } = await db.from("pipeline_runs").select("status").eq("owner_id", ownerId).eq("material_id", materialId).eq("kind", "upload").order("at", { ascending: false }).limit(1).maybeSingle();
    if (error) return { known: false };
    return { known: true, status: data?.status ?? null };
  } catch {
    return { known: false };
  }
}

export interface MaterialFacts {
  course_id: string;
  type: string;
  mime: string | null;
  size_bytes: number | null;
  held_back: boolean;
  handwritten: boolean;
}

/** The material's row after it was read (its real size and mime), or null when it couldn't be read. */
export async function materialFacts(db: OrcaSupabase, ownerId: string, materialId: string): Promise<MaterialFacts | null> {
  try {
    const { data, error } = await db.from("materials").select("course_id, type, mime, size_bytes, held_back, handwritten").eq("owner_id", ownerId).eq("id", materialId).maybeSingle();
    return error ? null : data;
  } catch {
    return null;
  }
}
