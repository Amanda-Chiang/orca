/**
 * A material and its pages, written in one transaction (`add_material_with_pages`, migration
 * 20261213090000): both rows or neither, so no "ready" material is left without its pages. The rpc's
 * generated arguments are plain Json, so this is the one typed way in: a misspelt column is a type
 * error here, and the function itself refuses a key it doesn't take (22023).
 */
import type { TablesInsert } from "@/lib/supabase/database.types";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** The columns the function takes; the rest keep their defaults. */
export type MaterialInsert = Pick<TablesInsert<"materials">, "id" | "owner_id" | "course_id" | "filename" | "type" | "assigned" | "due" | "reflect" | "status" | "content_hash" | "mime" | "held_back" | "stored_whole">;

export async function addMaterialWithPages(db: OrcaSupabase, material: MaterialInsert & { owner_id: string }, pages: ReadonlyArray<{ n: number; text: string }>) {
  return db.rpc("add_material_with_pages", { material, pages: pages.map((p) => ({ n: p.n, text: p.text })) });
}
