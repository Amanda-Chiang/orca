"use client";

import Link from "next/link";
import { use, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import type { Objective, PipelineRun, Topic } from "@/lib/data";
import { runFromRow } from "@/lib/supabase/app-rows";
import { browserSupabase } from "@/lib/supabase/browser";
import { useCourse, useCramming, useMasteryByCourse, useOrca } from "@/lib/store";
import { isFlaggedWeakSpot } from "@/lib/mastery/flags";
import { FlagButton } from "@/components/course/FlagButton";
import { courseUploads, pendingReview, uploadsInProgress } from "@/lib/course/review";
import { isFinished, useRun } from "@/hooks/useRun";
import { ReviewTabs, type ReviewTab } from "@/components/review/ReviewTabs";
import { UnbuiltCard } from "@/components/review/UnbuiltCard";
import { builtFromMaterial } from "@/lib/course/material-built";
import { UploadCard } from "@/components/review/UploadCard";
import { QueueControls } from "@/components/review/QueueControls";
import { IconUpload } from "@/components/icons";
import { confirmTopic, deleteChatSpot, keepChatSpot, rejectObjective, rejectTopic, renameTopic, resolveUncertain, resolveUncertainTopic } from "@/lib/course/ops";
import { Screen } from "@/components/layout/Screen";
import { BackButton } from "@/components/layout/BackButton";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { OriginPill, RenameField, TextAction } from "@/components/review/parts";
import { InfoTip } from "@/components/ui/InfoTip";
import { fadeUp, stagger } from "@/lib/motion";

/**
 * A course's uploads and what they need reviewed, as two tabs. Uploads: every upload, newest first,
 * building ones with live progress. Review: confirm, rename or reject new topics, and settle possible
 * duplicates. Opened for one upload (`?run=`, after uploading), that upload is pinned on top; a batch's
 * other uploads (`&also=id,id`) are pinned right below it, in the order they were added.
 * Flags (owner, 2026-12-13): new topics, their objectives and the AI chats' weak spots can be flagged
 * as weak spots or un-flagged here, as in the List view.
 */
export default function ReviewPage({ params, searchParams }: PageProps<"/course/[slug]/review">) {
  const { slug } = use(params);
  const sp = use(searchParams);
  const runId = typeof sp.run === "string" ? sp.run : undefined;
  const alsoIds = typeof sp.also === "string" ? sp.also.split(",").filter(Boolean) : [];
  const alsoKey = alsoIds.join(",");
  // The batch's other uploads, read straight from the database in one request (as useRun reads the
  // first), so the whole batch shows at once instead of waiting for the store's full reload.
  const [alsoFetched, setAlsoFetched] = useState<{ key: string; runs: PipelineRun[] } | null>(null);
  useEffect(() => {
    if (!alsoKey) return;
    let alive = true;
    void browserSupabase().from("pipeline_runs").select().in("id", alsoKey.split(",")).then(({ data }) => {
      if (alive) setAlsoFetched({ key: alsoKey, runs: (data ?? []).map(runFromRow) });
    });
    return () => { alive = false; };
  }, [alsoKey]);
  const { hydrated, objectives, materials, runs, questionBank, editStructure, refresh, flagObjectives, unflagObjectives } = useOrca();
  const mastery = useMasteryByCourse();
  const course = useCourse(slug);
  // Cram mode: every page of a cramming course is dark (owner, 2026-11-22).
  const cram = useCramming(course?.id);
  // The upload's job runs on the server; this follows it until it's done.
  const { run, missing } = useRun(runId);
  // An upload started a moment ago isn't in the store's runs yet: read the store again once, so the
  // course's uploads list and the course page's "uploading" count include it.
  const reloadedFor = useRef<string | null>(null);
  const known = !run || runs.some((r) => r.id === run.id);
  useEffect(() => {
    if (known || !run || reloadedFor.current === run.id) return;
    reloadedFor.current = run.id;
    void refresh();
  }, [known, run, refresh]);
  // A run held by the daily limit (`waiting`) resumes only when something asks the server to look
  // (a finishing job, the daily sweep). Opening the Uploads tab is a good moment to ask, once: the
  // check is budget-gated, so it starts the run only once the student's limit has reset (2026-11-08).
  const checkedWaiting = useRef(false);
  const anyWaiting = runs.some((r) => r.status === "waiting");
  useEffect(() => {
    if (!anyWaiting || checkedWaiting.current) return;
    checkedWaiting.current = true;
    void fetch("/api/runs/check", { method: "POST" }).then((res) => (res.ok ? refresh() : undefined)).catch(() => undefined);
  }, [anyWaiting, refresh]);

  if (!course) {
    return (
      <Screen bg="ocean">
        <div className="flex flex-col items-start gap-4 p-[32px]">
          <BackButton />
          {hydrated && <p className="text-[22px] font-bold text-prussian">We couldn&apos;t find that island.</p>}
        </div>
      </Screen>
    );
  }

  const catalogue = objectives[course.id] ?? {};
  const pending = pendingReview(course.topics, catalogue);
  // Every upload of the course, newest first; the page opens on them while one is building.
  const uploads = courseUploads(runs, course.id);
  // Saved and read (the store holds only ready materials), but never given a job: the saving request died first, or
  // the AI connector added it (the chat builds from it, no job). Listed with what links to it, so chat-built ones read as built.
  const unbuilt = materials.filter((m) => m.courseId === course.id && !runs.some((r) => r.materialId === m.id));
  const tab: ReviewTab = sp.tab === "uploads" || sp.tab === "review" ? sp.tab : uploads.some((u) => !isFinished(u)) && !runId ? "uploads" : "review";
  const material = run ? materials.find((m) => m.id === run.materialId) : undefined;
  // The batch's other uploads, once the store has them (the reload above brings in the whole batch).
  const fetchedAlso = alsoFetched?.key === alsoKey ? alsoFetched.runs : null;
  const alsoRuns = alsoIds.flatMap((id) => (id === runId ? [] : runs.find((r) => r.id === id) ?? fetchedAlso?.find((r) => r.id === id) ?? []));
  // The pinned batch appears together: the first card waits until the others are known too.
  const batchReady = alsoIds.length === 0 || fetchedAlso !== null || alsoIds.every((id) => id === runId || runs.some((r) => r.id === id));
  const pinned = new Set([runId, ...alsoIds]);
  const working = run && !isFinished(run);
  const topicName = (id: string) => course.topics.find((t) => t.id === id)?.name ?? "a topic";
  const objectivesIn = (topicId: string) => Object.values(catalogue).filter((o) => o.topicId === topicId && o.review !== "archived");
  const edit = editStructure.bind(null, course.id);
  // A manual mastery override clears the objective flag; topics are half-filled when only some objectives remain flagged.
  const states = mastery[course.id]?.objectives;
  const flagged = (objectiveId: string) => {
    const st = states?.get(objectiveId);
    return st !== undefined && isFlaggedWeakSpot(st);
  };
  const flagFor = (kind: "topic" | "objective", name: string, ids: string[], size: "md" | "sm" = "sm") => {
    const weak = ids.filter(flagged);
    return (
      <FlagButton
        kind={kind}
        size={size}
        name={name}
        flagged={weak.length === 0 ? false : weak.length === ids.length ? true : "partial"}
        // No state yet (just saved, the course's mastery not folded): nothing to flag against.
        disabled={ids.length === 0 || ids.some((id) => !states?.has(id))}
        onFlag={() => flagObjectives(course.id, ids.filter((id) => !flagged(id)))}
        onUnflag={() => unflagObjectives(course.id, weak)}
      />
    );
  };

  return (
    <Screen bg="ocean" className="overflow-y-auto" data-cram={cram ? "1" : undefined}>
      {/* Everything below the back button sits in the title's column, so it lines up with the course name. */}
      <div className="flex items-start gap-[16px] px-[28px] pt-[28px]">
        <BackButton href={`/course/${course.slug}`} />
        <div className="flex min-w-0 flex-col">
          <header className="flex flex-col pt-[2px]">
            <div className="flex flex-col gap-[4px]">
              <h1 className="text-[40px] font-bold leading-none text-prussian">{course.short}: uploads &amp; review</h1>
            </div>
          </header>

          <motion.div variants={stagger(0.06)} initial="hidden" animate="show" className="flex w-[760px] max-w-full flex-col gap-[24px] py-[28px]">
            {runId && missing && (
              <motion.div variants={fadeUp}>
                <Card radius={20} lip={4} className="px-[22px] py-[18px] text-[16px] font-semibold text-prussian" data-part="run-missing">
                  Orca can&apos;t find that upload&apos;s run.
                </Card>
              </motion.div>
            )}

            {run && batchReady && (
              <motion.div variants={fadeUp}>
                {/* From an upload's toast (`&slides=1`): "Which slides were hard?" opens with the card. */}
                <UploadCard run={run} material={material} focused openSlides={sp.slides === "1"} askFeedback />
              </motion.div>
            )}

            {batchReady && alsoRuns.length > 0 && (
              <motion.div variants={fadeUp} className="-mt-[10px] flex flex-col gap-[14px]" data-part="batch-runs">
                {alsoRuns.map((r) => (
                  <UploadCard key={r.id} run={r} material={materials.find((m) => m.id === r.materialId)} />
                ))}
              </motion.div>
            )}

            <motion.div variants={fadeUp} className="flex items-center justify-between gap-[12px]">
              <ReviewTabs slug={course.slug} current={tab} runId={runId} uploads={uploadsInProgress(runs, course.id)} toReview={pending.count} />
              <Link
                href={`/add-material?course=${course.slug}`}
                className="pressable flex items-center gap-[8px] rounded-pill bg-wisteria px-[16px] py-[9px] text-[14px] font-bold text-parchment lip-3 lip-wisteria"
                data-part="add-material"
              >
                <IconUpload size={16} />
                Add material
              </Link>
            </motion.div>

            {tab === "uploads" ? (
              <motion.section variants={fadeUp} className="flex flex-col gap-[14px]" data-part="uploads-list">
                <QueueControls courseId={course.id} uploads={uploads} />
                {unbuilt.map((m) => (
                  <UnbuiltCard key={m.id} material={m} slug={course.slug} built={builtFromMaterial(m.id, course.topics, catalogue, questionBank[course.id] ?? {})} />
                ))}
                {uploads.length === 0 && unbuilt.length === 0 ? (
                  <p className="text-[17px] font-semibold text-prussian">
                    No uploads yet.{" "}
                    <Link href={`/add-material?course=${course.slug}`} className="text-wisteria-deep hover:underline">
                      Add material
                    </Link>
                  </p>
                ) : (
                  uploads.filter((u) => !pinned.has(u.id)).map((u) => <UploadCard key={u.id} run={u} material={materials.find((m) => m.id === u.materialId)} />)
                )}
              </motion.section>
            ) : (
              <>
            {pending.count === 0 && !working && (
              <motion.div variants={fadeUp} className="flex flex-col items-start gap-[12px]">
                <p className="text-[20px] font-bold text-prussian">Nothing to review.</p>
                <Link href={`/course/${course.slug}`} className="text-[15px] font-bold text-wisteria-deep hover:underline">
                  Back to the island
                </Link>
              </motion.div>
            )}

            {pending.fromChat.length > 0 && (
              <motion.section variants={fadeUp} className="flex flex-col gap-[12px]" data-part="from-chat">
                <div className="flex items-center justify-between">
                  <h2 className="flex items-center gap-[8px] text-[22px] font-bold text-prussian">
                    From your AI chats
                    <InfoTip label="About weak spots from your AI chats">Weak spots Claude or ChatGPT found while you studied. They&apos;re already in your reviews; delete any that don&apos;t belong.</InfoTip>
                  </h2>
                  {pending.fromChat.length > 1 && (
                    <TextAction onClick={() => edit((s) => pending.fromChat.reduce((acc, o) => keepChatSpot(acc, o.id), s))}>Keep all</TextAction>
                  )}
                </div>
                <Card radius={18} lip={4} className="flex flex-col gap-[8px] px-[20px] py-[16px]">
                  {pending.fromChat.map((o) => {
                    const topic = course.topics.find((t) => t.id === o.topicId);
                    return (
                      <div key={o.id} className="flex items-center justify-between gap-[12px] rounded-[12px] bg-alice px-[12px] py-[8px]" data-part="chat-spot" data-id={o.id}>
                        <span className="flex min-w-0 flex-col">
                          <span className="text-[15px] text-prussian">{o.name}</span>
                          <span className="text-[13px] text-prussian/65">
                            {topic?.name ?? "a topic"}
                            {topic?.addedBy === "connector" && topic.review === "proposed" ? " · new topic" : ""}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-[14px]">
                          {flagFor("objective", o.name, [o.id])}
                          <TextAction onClick={() => edit((s) => keepChatSpot(s, o.id))}>Keep</TextAction>
                          <TextAction tone="danger" onClick={() => edit((s) => deleteChatSpot(s, o.id))}>
                            Delete
                          </TextAction>
                        </span>
                      </div>
                    );
                  })}
                </Card>
              </motion.section>
            )}

            {(pending.uncertainTopics.length > 0 || pending.uncertainObjectives.length > 0) && (
              <motion.section variants={fadeUp} className="flex flex-col gap-[12px]">
                <h2 className="text-[22px] font-bold text-prussian">Possible duplicates</h2>
                {pending.uncertainTopics.map((t) => (
                  <Duplicate
                    key={t.id}
                    kind="topic"
                    name={t.name}
                    other={topicName(t.uncertain!.candidateId)}
                    reasoning={t.uncertain!.reasoning}
                    onSame={() => edit((s) => resolveUncertainTopic(s, t.id, "same"))}
                    onSeparate={() => edit((s) => resolveUncertainTopic(s, t.id, "separate"))}
                  />
                ))}
                {pending.uncertainObjectives.map((o) => (
                  <Duplicate
                    key={o.id}
                    kind="objective"
                    name={o.name}
                    other={catalogue[o.uncertain!.candidateId]?.name ?? "another objective"}
                    reasoning={o.uncertain!.reasoning}
                    onSame={() => edit((s) => resolveUncertain(s, o.id, "same"))}
                    onSeparate={() => edit((s) => resolveUncertain(s, o.id, "separate"))}
                  />
                ))}
              </motion.section>
            )}

            {pending.topics.length > 0 && (
              <motion.section variants={fadeUp} className="flex flex-col gap-[12px]">
                <div className="flex items-center justify-between">
                  <h2 className="text-[22px] font-bold text-prussian">New topics</h2>
                  {pending.topics.length > 1 && (
                    <TextAction onClick={() => edit((s) => pending.topics.reduce((acc, t) => confirmTopic(acc, t.id), s))}>Confirm all</TextAction>
                  )}
                </div>
                {pending.topics.map((t) => (
                  <NewTopic
                    key={t.id}
                    topic={t}
                    objectives={objectivesIn(t.id)}
                    onRename={(name) => edit((s) => renameTopic(s, t.id, name))}
                    onConfirm={() => edit((s) => confirmTopic(s, t.id))}
                    onReject={() => edit((s) => rejectTopic(s, t.id))}
                    onRejectObjective={(id) => edit((s) => rejectObjective(s, id))}
                    flag={(kind, name, ids) => flagFor(kind, name, ids, kind === "topic" ? "md" : "sm")}
                  />
                ))}
              </motion.section>
            )}

            <motion.div variants={fadeUp}>
              <Link href={`/course/${course.slug}/objectives`} className="text-[15px] font-bold text-wisteria-deep hover:underline">
                See every objective in {course.short}
              </Link>
            </motion.div>
              </>
            )}
          </motion.div>
        </div>
      </div>
    </Screen>
  );
}

function Duplicate({ kind, name, other, reasoning, onSame, onSeparate }: { kind: "topic" | "objective"; name: string; other: string; reasoning: string; onSame: () => void; onSeparate: () => void }) {
  return (
    <Card radius={18} lip={4} className="flex flex-col gap-[10px] px-[20px] py-[16px]" data-part="duplicate">
      <span className="text-[16px] text-prussian">
        The new {kind} <strong>“{name}”</strong> might be the same as <strong>“{other}”</strong>.
      </span>
      <span className="text-[14px] text-prussian/70">{reasoning}</span>
      <div className="flex gap-[10px]">
        <Button size="sm" onClick={onSame}>
          Same {kind}: merge
        </Button>
        <Button size="sm" variant="secondary" onClick={onSeparate}>
          Keep separate
        </Button>
      </div>
    </Card>
  );
}

function NewTopic({
  topic,
  objectives,
  onRename,
  onConfirm,
  onReject,
  onRejectObjective,
  flag,
}: {
  topic: Topic;
  objectives: Objective[];
  onRename: (name: string) => void;
  onConfirm: () => void;
  onReject: () => void;
  onRejectObjective: (id: string) => void;
  flag: (kind: "topic" | "objective", name: string, ids: string[]) => React.ReactNode;
}) {
  return (
    <Card radius={18} lip={4} className="flex flex-col gap-[12px] px-[20px] py-[16px]" data-part="new-topic">
      <div className="flex items-center justify-between gap-[12px]">
        <RenameField name={topic.name} onSave={onRename} label={`New name for ${topic.name}`} />
        {flag("topic", topic.name, objectives.map((o) => o.id))}
      </div>
      {topic.summary && <p className="text-[14px] text-prussian/75">{topic.summary}</p>}
      {objectives.length > 0 ? (
        <ul className="flex flex-col gap-[8px]">
          {objectives.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-[12px] rounded-[12px] bg-alice px-[12px] py-[8px]">
              <span className="flex min-w-0 items-center gap-[8px]">
                <span className="text-[15px] text-prussian">{o.name}</span>
                <OriginPill origin={o.origin} addedBy={o.addedBy} />
              </span>
              <span className="flex shrink-0 items-center gap-[14px]">
                <TextAction tone="danger" onClick={() => onRejectObjective(o.id)}>
                  Reject
                </TextAction>
                {flag("objective", o.name, [o.id])}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[14px] text-prussian/60">No objectives yet.</p>
      )}
      <div className="flex gap-[10px]">
        <Button size="sm" onClick={onConfirm}>
          Confirm topic
        </Button>
        <Button size="sm" variant="danger" onClick={onReject}>
          Reject topic
        </Button>
      </div>
    </Card>
  );
}
