"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import type { Course, Material } from "@/lib/data";
import type { MaterialBuilt } from "@/lib/course/material-built";
import { useOrca } from "@/lib/store";
import { removeMaterial, retryUpload } from "@/lib/uploads";
import { DeleteUploadDialog } from "@/components/review/DeleteUploadDialog";
import { WhatItAdded } from "@/components/review/WhatItAdded";

/**
 * A material that was saved and read but has no job at all (the request that saved it died before
 * one was recorded, 2026-11-05): otherwise invisible on the Uploads tab, which lists jobs. Build
 * starts one, the same call Try again makes; Delete removes it, behind the same pop-up as a built
 * upload's (2026-11-24).
 *
 * Material the AI connector added has no job either, by design: the chat builds from it (add_topics,
 * add_questions), not Orca's model. So the card counts what links to the material (`built`) instead of
 * trusting the missing job, and offers Build only for material that isn't the chat's (2026-12-16).
 */
export function UnbuiltCard({ material, course, built }: { material: Material; course: Course; built: MaterialBuilt }) {
  const slug = course.slug;
  const router = useRouter();
  const { refresh } = useOrca();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteFile = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await removeMaterial(material.id);
      await refresh();
      setConfirming(false);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Couldn't delete the file.");
    } finally {
      setDeleting(false);
    }
  };
  const build = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const g = await retryUpload(material.id);
      await refresh();
      if ("runId" in g) router.replace(`/course/${slug}/review?run=${g.runId}`);
      else setProblem(g.state === "no-model" ? "No AI is connected, so nothing can be built from it." : "Orca found no text in it, so there's nothing to build from.");
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn't start the build.");
    } finally {
      setBusy(false);
    }
  };
  const hasBuilt = built.objectives > 0;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const status = hasBuilt
    ? `${built.byChat ? "Built in your AI chat" : "Built"}: ${plural(built.topics, "topic")} · ${plural(built.objectives, "objective")} · ${plural(built.questions, "question")}`
    : material.fromChat
      ? "Not built yet: ask your AI to build topics from it."
      : "Saved and read, but no topics or questions were built from it yet.";
  const canBuild = !hasBuilt && !material.fromChat;
  return (
    <Card className="flex flex-col gap-[8px] px-[20px] py-[16px]" radius={20} lip={5} data-part="unbuilt-card" data-material={material.id} data-built={hasBuilt ? "yes" : "no"}>
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <div className="min-w-0">
          <p className="truncate text-[17px] font-bold text-prussian">{material.filename}</p>
          <p className="text-[13px] font-semibold text-wisteria-deep" data-part="material-built">{status}</p>
        </div>
        <span className="flex shrink-0 items-center gap-[8px]">
          <button type="button" onClick={() => setConfirming(true)} disabled={busy} className="pressable shrink-0 cursor-pointer rounded-pill bg-bad px-[10px] py-[3px] text-[12px] font-bold text-parchment lip-2 lip-bad disabled:opacity-60" data-part="remove-material">
            Delete
          </button>
          {canBuild && (
          <button type="button" onClick={() => void build()} disabled={busy} className="pressable rounded-pill border-2 border-periwinkle-deep bg-parchment px-[14px] py-[6px] text-[13px] font-bold text-prussian lip-3 lip-periwinkle disabled:opacity-60" data-part="build-material">
            {busy ? "Starting…" : "Build"}
          </button>
          )}
        </span>
      </div>
      {hasBuilt && <WhatItAdded run={built.added} course={course} />}
      <DeleteUploadDialog open={confirming} filename={material.filename} built={hasBuilt} deleting={deleting} error={deleteError} onConfirm={() => void deleteFile()} onClose={() => !deleting && (setConfirming(false), setDeleteError(null))} />
      {problem && <span role="alert" className="text-[13px] font-semibold text-bad-text">{problem}</span>}
    </Card>
  );
}
