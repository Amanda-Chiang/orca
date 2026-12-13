"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { DiveModal } from "@/components/quiz/DiveModal";
import { durationSeconds } from "@/lib/mastery/session";
import { weakSpotStatus, type WeakSpotStatus } from "@/lib/mastery/progress";
import { isFlaggedWeakSpot, isWeakSpot } from "@/lib/mastery/flags";
import { rejectObjective } from "@/lib/course/ops";
import { FlagButton } from "@/components/course/FlagButton";
import { MASTERY_LABEL, TextAction } from "@/components/review/parts";
import { Select } from "@/components/ui/Select";
import { StatusSlider } from "@/components/course/StatusSlider";
import { TopicHistory } from "@/components/course/TopicHistory";
import type { QuizQuestion } from "@/lib/data";
import { Button } from "@/components/ui/Button";
import { AtlasSwitch } from "@/components/atlas/AtlasSwitch";
import { UploadsLink } from "@/components/course/UploadsLink";
import { AppShell } from "@/components/layout/AppShell";
import { BackButton } from "@/components/layout/BackButton";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { DEFAULT_CONFIG, trailTopics } from "@/lib/data";
import { useCourse, useCramming, useMasteryByCourse, useOrca } from "@/lib/store";
import { CramBanner } from "@/components/course/CramBanner";
import { fadeUp, popIn, stagger } from "@/lib/motion";

/**
 * List (owner, 2026-11-10): every topic with weak spots, in course order, with its status (needs
 * review, in progress, mastered; colours from the Atlas) and a play button that opens its dive.
 * The status is a 3-stop slider (owner, 2026-11-22): moving it to Mastered marks the topic's weak
 * spots mastered (MarkEvent, rules v5), to Needs review flags them hard again; a pop-up confirms.
 * All, Current and Previous tabs (owner, 2026-11-22): mastered topics move to Previous, with the day
 * they were mastered; All lists the current ones first, then the mastered.
 * History (owner, 2026-11-25): each row opens its topic's past attempts (TopicHistory).
 * Views and flags (owner, 2026-12-13): a drop-down picks All topics (every topic, flagged or not),
 * All weak spots, Current weak spots or Previous (mastered ones). Each row's flag flags the topic's
 * objectives as weak spots (half-filled when only some are), or (filled, after a pop-up) un-flags them all; its objectives open
 * under the row, each with its own flag and Reject.
 */
type View = "topics" | "weak" | "current" | "previous";
const VIEWS: readonly View[] = ["topics", "weak", "current", "previous"];
const VIEW_LABEL: Record<View, string> = { topics: "All topics", weak: "All weak spots", current: "Current weak spots", previous: "Previous weak spots" };

export default function ListPage({ params }: PageProps<"/course/[slug]/list">) {
  const { slug } = use(params);
  const [diving, setDiving] = useState<{ id: string; name: string } | null>(null);
  const closeDive = useCallback(() => setDiving(null), []);
  const router = useRouter();
  const { hydrated, configs, markMastered, flagObjectives, unflagObjectives, editStructure, objectives, questionBank } = useOrca();
  // Topics whose objectives are open under their row.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // History (owner, 2026-11-25): a topic's past attempts, opened from its row.
  const [history, setHistory] = useState<{ id: string; name: string } | null>(null);
  const closeHistory = useCallback(() => setHistory(null), []);
  // A status the student dragged a topic to: waiting for the pop-up's answer, then (confirmed) held on
  // the slider until the server's snapshots say the same, since status is read from them, not from
  // the event the browser just sent.
  const [pending, setPending] = useState<{ topicId: string; name: string; to: WeakSpotStatus; ids: string[]; confirmed: boolean } | null>(null);
  // Null until the course is known: then Current weak spots, or All topics when there are none.
  const [chosen, setView] = useState<View | null>(null);
  const course = useCourse(slug);
  const mastery = useMasteryByCourse();
  // Cram mode (owner, 2026-11-22): only the exam's topics, the rest behind "Show N other topics".
  const cram = useCramming(course?.id);
  const [showOthers, setShowOthers] = useState(false);
  const m = course ? mastery[course.id] : undefined;
  const bank = course ? questionBank[course.id] : undefined;
  const questionsById = useMemo(() => new Map<string, QuizQuestion>(Object.values(bank ?? {}).flat().map((q) => [q.id, q])), [bank]);
  const settled = pending?.confirmed && m ? weakSpotStatus(m.topicObjectives.get(pending.topicId) ?? [], m.objectives) === pending.to : false;
  useEffect(() => {
    if (!pending?.confirmed) return;
    // The server's state arrived; or the save failed and won't (the store says so): show what's true.
    const t = setTimeout(() => setPending(null), settled ? 0 : 10_000);
    return () => clearTimeout(t);
  }, [pending, settled]);

  // Picked once the course's state is here (set while rendering, so it doesn't flash), then kept: a
  // flag in All topics mustn't jump the list to Current.
  if (chosen === null && course && m) {
    const anyCurrent = trailTopics(course).some((t) => {
      const st = weakSpotStatus(m.topicObjectives.get(t.id) ?? [], m.objectives);
      return st !== null && st !== "mastered";
    });
    setView(anyCurrent ? "current" : "topics");
  }

  if (!course) {
    return (
      <AppShell bg="ocean">
        <div className="flex h-full flex-col items-start gap-4 p-[32px]">
          <BackButton />
          {hydrated && <p className="text-[22px] font-bold text-prussian">We couldn&apos;t find that island.</p>}
        </div>
      </AppShell>
    );
  }
  if (!m) throw new Error(`No mastery computed for course ${course.id}`);

  const catalogue = objectives[course.id] ?? {};
  const everyTopic = trailTopics(course).map((topic) => {
    const ids = m.topicObjectives.get(topic.id) ?? [];
    const status = weakSpotStatus(ids, m.objectives);
    const progress = m.topics.get(topic.id);
    if (!progress) throw new Error(`No progress computed for topic ${topic.id}`);
    const states = ids.map((id) => {
      const s = m.objectives.get(id);
      if (!s) throw new Error(`No state computed for objective ${id}`);
      return s;
    });
    const weakSpots = states.filter((s) => isWeakSpot(s.status));
    const flaggedSpots = states.filter(isFlaggedWeakSpot);
    // When the topic became mastered: the last of its weak spots to get there (from the evidence; null if the log doesn't show it).
    const days = weakSpots.map((s) => m.masteredAt.get(s.objectiveId) ?? null);
    const masteredOn = status === "mastered" && days.length && days.every((d) => d !== null) ? days.reduce((a, b) => (a! > b! ? a : b)) : null;
    // A confirmed change shows at once (the slider holds it), so the row changes tab with it.
    const shown = pending?.confirmed && pending.topicId === topic.id ? pending.to : status;
    return { topic, status, shown, progress, states, weakSpots, flaggedSpots, masteredOn, offExam: !!cram && !cram.topics.has(topic.id) };
  });
  const allRows = everyTopic.filter((r) => r.status !== null);
  const visible = <T extends { offExam: boolean }>(xs: T[]) => (cram && !showOthers ? xs.filter((r) => !r.offExam) : xs);
  const rows = visible(allRows);
  const topicRows = visible(everyTopic);
  const counted = allRows.filter((r) => !r.offExam).length;
  const current = rows.filter((r) => r.shown !== "mastered");
  const previous = rows.filter((r) => r.shown === "mastered");
  const view: View = chosen ?? (current.length ? "current" : "topics");
  const others = (view === "topics" ? everyTopic : allRows).filter((r) => r.offExam);
  // All weak spots: what still needs work first, then what's mastered, each in course order.
  const listed = view === "topics" ? topicRows : view === "current" ? current : view === "previous" ? previous : [...current, ...previous];
  const counts: Record<View, number> = { topics: topicRows.length, weak: rows.length, current: current.length, previous: previous.length };

  // The same header as Path (title, line, progress bar, then the pills), so the pills sit at the same height on every tab.
  const trail = trailTopics(course).map((t) => {
    const p = m.topics.get(t.id);
    if (!p) throw new Error(`No progress computed for topic ${t.id}`);
    return p;
  });
  const weak = trail.reduce((sum, p) => sum + p.weak, 0);
  const pct = weak ? trail.reduce((sum, p) => sum + p.mastered, 0) / weak : 0;

  return (
    <AppShell bg="ocean" cram={!!cram}>
      {cram && <CramBanner course={course} exam={cram.exam} />}
      <div className={`absolute inset-0 overflow-auto px-[28px] pb-[28px] ${cram ? "pt-[76px]" : "pt-[28px]"}`}>
        {/* The list sits in the header's column, so it lines up with the title and the Path pill. */}
        <div className="flex items-start gap-[16px]">
          <motion.div variants={fadeUp} initial="hidden" animate="show">
            <BackButton href={`/course/${course.slug}`} />
          </motion.div>
          <div className="flex min-w-0 max-w-[720px] flex-1 flex-col">
            <motion.header variants={stagger()} initial="hidden" animate="show" className="flex flex-col gap-[6px] pt-[2px]">
              <motion.h1 variants={fadeUp} className="text-[34px] font-bold leading-none text-prussian">
                {course.name}
              </motion.h1>
              <motion.p variants={fadeUp} className="text-[15px] font-medium text-wisteria-deep" data-part="list-summary">
                {cram
                  ? `${counted} exam topic${counted === 1 ? "" : "s"} with weak spots`
                  : rows.length
                    ? `${rows.length} topic${rows.length === 1 ? "" : "s"} with weak spots`
                    : "No weak spots flagged yet"}
              </motion.p>
              <motion.div variants={fadeUp} className="mt-[6px] w-[240px]">
                <ProgressBar value={pct} height={12} label="Course progress" track="parchment" />
              </motion.div>
              <motion.div variants={fadeUp} className="mt-[4px] flex items-center gap-[10px]">
                <AtlasSwitch slug={course.slug} current="list" />
                <UploadsLink course={course} />
                {everyTopic.length > 0 && (
                  <div className="ml-auto" data-part="list-views">
                    <Select
                      size="sm"
                      label="Which topics"
                      value={view}
                      options={VIEWS}
                      labels={Object.fromEntries(VIEWS.map((v) => [v, `${VIEW_LABEL[v]} · ${counts[v]}`]))}
                      onChange={setView}
                      data-part="list-view"
                    />
                  </div>
                )}
              </motion.div>
            </motion.header>

            {listed.length === 0 ? (
              <p className="mt-[40px] text-[16px] text-wisteria-deep" data-part="list-empty">
                {view === "topics"
                  ? "No topics yet. Add material to map this course."
                  : rows.length === 0
                  ? "Flag what's hard, or miss a question, and its topic shows up here."
                  : view === "current"
                    ? "Nothing to work on right now. Topics you've mastered are under Previous."
                    : "Topics you master show up here."}
              </p>
            ) : (
              <motion.ul key={view} variants={stagger()} initial="hidden" animate="show" className="mt-[24px] flex flex-col gap-[12px]" data-part="weak-list">
                {listed.map(({ topic, status, shown, progress, states, weakSpots, flaggedSpots, masteredOn, offExam }) => (
                  <motion.li
                    key={topic.id}
                    variants={fadeUp}
                    data-part="weak-row"
                    data-status={status ?? "none"}
                    data-topic={topic.id}
                    data-off-exam={offExam ? "1" : undefined}
                    // Faint through its children: the entrance animation drives the row's own opacity.
                    className={`${offExam ? "[&>*]:opacity-40 " : ""}flex flex-col rounded-[20px] bg-parchment px-[22px] py-[14px] lip-4 lip-alice`}
                  >
                    <div className="flex items-center gap-[16px]">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[19px] font-bold text-prussian">{topic.name}</p>
                      <p className="text-[14px] text-wisteria-deep">
                        {status === null ? (
                          <span>Not flagged</span>
                        ) : shown === "mastered" ? (
                          <span data-part="mastered-on">{masteredOn ? `Mastered ${new Date(masteredOn).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "Mastered"}</span>
                        ) : (
                          <>
                            {progress.mastered} of {progress.weak} weak spot{progress.weak === 1 ? "" : "s"} mastered
                          </>
                        )}
                        {weakSpots.some((s) => s.markedByStudent) && <span data-part="marked-by-you"> · marked by you</span>}
                        {states.length > 0 && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              onClick={() => toggleOpen(topic.id)}
                              aria-expanded={open.has(topic.id)}
                              data-part="weak-row-objectives"
                              className="cursor-pointer font-bold text-wisteria-deep hover:underline"
                            >
                              {states.length} objective{states.length === 1 ? "" : "s"} {open.has(topic.id) ? "▴" : "▾"}
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                    {status !== null && <StatusSlider
                      status={status}
                      pending={pending?.topicId === topic.id ? pending.to : null}
                      label={`${topic.name} status`}
                      // Mastered marks what isn't held yet; Needs review flags every weak spot again. In progress
                      // is where answers take a topic, not a place to put it by hand.
                      canPick={(to) => to !== "in-progress"}
                      onPick={(to) =>
                        setPending({
                          topicId: topic.id,
                          name: topic.name,
                          to,
                          confirmed: false,
                          ids: weakSpots.filter((s) => to === "needs-review" || !(s.status === "mastered" || s.status === "retired")).map((s) => s.objectiveId),
                        })
                      }
                    />}
                    <FlagButton
                      kind="topic"
                      name={topic.name}
                      flagged={flaggedSpots.length === 0 ? false : flaggedSpots.length === states.length ? true : "partial"}
                      disabled={states.length === 0}
                      // Empty or half-filled: flag the objectives whose flags are clear.
                      onFlag={() => flagObjectives(course.id, states.filter((s) => !isFlaggedWeakSpot(s)).map((s) => s.objectiveId))}
                      onUnflag={() => unflagObjectives(course.id, flaggedSpots.map((s) => s.objectiveId))}
                    />
                    <button
                      type="button"
                      onClick={() => setHistory({ id: topic.id, name: topic.name })}
                      data-part="weak-row-history"
                      className="pressable shrink-0 rounded-pill bg-parchment px-[14px] py-[7px] text-[13px] font-bold text-prussian ring-2 ring-inset ring-alice-deep lip-2 lip-alice"
                    >
                      History
                    </button>
                    {!offExam && <button
                      type="button"
                      onClick={() => setDiving({ id: topic.id, name: topic.name })}
                      aria-label={`Dive into ${topic.name}`}
                      data-part="weak-row-play"
                      className="pressable flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-wisteria text-parchment lip-3 lip-wisteria"
                    >
                      <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
                        <path d="M2 1.5v13l11-6.5z" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                      </svg>
                    </button>}
                    </div>
                    {open.has(topic.id) && (
                      <motion.ul variants={stagger(0.03)} initial="hidden" animate="show" className="mt-[12px] flex flex-col gap-[8px]" data-part="row-objectives">
                        {states.map((s) => {
                          const o = catalogue[s.objectiveId];
                          if (!o) throw new Error(`Objective ${s.objectiveId} isn't in the course's catalogue`);
                          return (
                            <motion.li key={o.id} variants={fadeUp} className="flex items-center gap-[12px] rounded-[14px] bg-alice px-[14px] py-[8px]" data-part="row-objective" data-objective={o.id}>
                              <span className="min-w-0 flex-1 text-[15px] text-prussian">{o.name}</span>
                              <span className="shrink-0 text-[13px] text-prussian/60">{MASTERY_LABEL[s.status]}</span>
                              <TextAction tone="danger" onClick={() => editStructure(course.id, (st) => rejectObjective(st, o.id))}>
                                Reject
                              </TextAction>
                              <FlagButton
                                kind="objective"
                                size="sm"
                                name={o.name}
                                flagged={isFlaggedWeakSpot(s)}
                                onFlag={() => flagObjectives(course.id, [o.id])}
                                onUnflag={() => unflagObjectives(course.id, [o.id])}
                              />
                            </motion.li>
                          );
                        })}
                      </motion.ul>
                    )}
                  </motion.li>
                ))}
              </motion.ul>
            )}
            {cram && others.length > 0 && (
              <div className="mt-[16px]">
                <Button size="sm" variant="ghost" onClick={() => setShowOthers((v) => !v)} data-part="list-show-all">
                  {showOthers ? "Show exam topics only" : `Show ${others.length} other topic${others.length === 1 ? "" : "s"}`}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <AnimatePresence>
        {pending && !pending.confirmed && (
          <motion.div
            key="status-confirm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-30 flex items-center justify-center bg-prussian/20 p-[20px]"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="status-confirm-title"
            data-part="status-confirm"
          >
            <motion.div variants={popIn} initial="hidden" animate="show" exit="exit" className="w-full max-w-[26rem] rounded-[20px] border-2 border-alice-deep bg-parchment p-[22px] text-prussian lip-4 lip-alice">
              <h2 id="status-confirm-title" className="text-[19px] font-bold">
                {pending.to === "mastered" ? `Mark ${pending.name} as mastered?` : `Move ${pending.name} back to Needs review?`}
              </h2>
              <p className="mt-[6px] text-[15px] text-prussian/80">
                {pending.to === "mastered"
                  ? `${pending.ids.length === 1 ? "Its weak spot counts" : `Its ${pending.ids.length} weak spots count`} as mastered now. Orca checks back in a week.`
                  : "Its weak spots start over and come back in your reviews."}
              </p>
              <div className="mt-[16px] flex justify-end gap-[10px]">
                <Button size="sm" variant="secondary" onClick={() => setPending(null)} data-part="status-discard">
                  Discard
                </Button>
                <Button
                  size="sm"
                  autoFocus
                  onClick={() => {
                    if (pending.to === "mastered") markMastered(course.id, pending.ids);
                    else flagObjectives(course.id, pending.ids);
                    setPending({ ...pending, confirmed: true });
                  }}
                  data-part="status-confirm-yes"
                >
                  Confirm
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <TopicHistory topic={history} mastery={m} catalogue={objectives[course.id] ?? {}} questions={questionsById} onClose={closeHistory} />
      <DiveModal
        topic={diving}
        initialMinutes={durationSeconds((configs[course.id] ?? DEFAULT_CONFIG).deep.duration) / 60}
        onStart={(topicId, minutes) => router.push(`/session/${course.slug}?kind=deep&topic=${topicId}&minutes=${minutes}`)}
        onClose={closeDive}
      />
    </AppShell>
  );
}
