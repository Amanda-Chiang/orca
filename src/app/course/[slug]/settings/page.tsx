"use client";

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { type CourseSchedule, type ReviewConfig, NO_SCHEDULE } from "@/lib/data";
import { useCramming, useOrca } from "@/lib/store";
import { BackButton } from "@/components/layout/BackButton";
import { Screen } from "@/components/layout/Screen";
import { Card } from "@/components/ui/Card";
import { InfoTip } from "@/components/ui/InfoTip";
import { Button } from "@/components/ui/Button";
import { ConfigRow, REVIEW_LABELS } from "@/components/config/ConfigRow";
import { NotesForOrca } from "@/components/config/NotesForOrca";
import { ClassMeetings, meetingProblem } from "@/components/config/ClassMeetings";
import { ReviewDays } from "@/components/config/ReviewDays";
import { DeleteCourse } from "@/components/config/DeleteCourse";
import { classCadence } from "@/lib/mastery/review-days";
import { fadeUp, stagger } from "@/lib/motion";

type Draft = { config: ReviewConfig | null; notes: string; schedule: CourseSchedule };

/** Nothing set is stored as null, so a course without meetings or picked days reads as "not set". */
const storedSchedule = (s: CourseSchedule): CourseSchedule | null => (s.meetings.length === 0 && s.quickDays === null && s.deepDays === null ? null : s);

async function saveCourseSettings(body: { courseId: string; reviewConfig: ReviewConfig | null; schedule: CourseSchedule | null; notes: string | null }) {
  const response = await fetch("/api/course-settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Error(result?.error ?? "Orca couldn't save this course's settings.");
}

/** Course-only overrides. Saving never changes account defaults and deliberately stays on this page. */
export default function CourseSettingsPage({ params }: PageProps<"/course/[slug]/settings">) {
  const { slug } = use(params);
  const router = useRouter();
  const { courses, configs, configOverrides, courseNotes, schedules, defaultConfig, hydrated, refresh } = useOrca();
  const course = courses.find((item) => item.slug === slug);
  // Cram mode: every page of a cramming course is dark (owner, 2026-11-22).
  const cram = useCramming(course?.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The student changed the quick review's cadence by hand on this page: class times stop moving it. */
  const [quickSetByHand, setQuickSetByHand] = useState(false);

  if (!course) {
    return (
      <Screen bg="ocean">
        <header className="px-[24px] pt-[20px]"><BackButton /></header>
        {hydrated && <p className="p-[32px] text-[22px] font-bold text-prussian">We couldn&apos;t find that course.</p>}
      </Screen>
    );
  }

  const storedConfig = configOverrides[course.id] ?? null;
  const storedNotes = courseNotes[course.id] ?? "";
  const stored = schedules[course.id] ?? NO_SCHEDULE;
  const notes = draft ? draft.notes : storedNotes;
  const schedule = draft ? draft.schedule : stored;
  const problemWithTimes = meetingProblem(schedule.meetings);
  const config = draft ? draft.config ?? defaultConfig : configs[course.id] ?? defaultConfig;
  const inheritsConfig = draft ? draft.config === null : storedConfig === null;

  const change = (next: Partial<Draft>) => {
    setDraft({ config: draft ? draft.config : storedConfig, notes, schedule, ...next });
    setSaved(false);
  };
  const changeConfig = (next: ReviewConfig) => change({ config: next });
  // A saved daily quick review follows the class times as they're edited (owner, 2026-10-27): twice a
  // week with any class time, back to daily without one.
  const followsClass = !quickSetByHand && (configs[course.id] ?? defaultConfig).quick.cadence === "Daily";
  const changeMeetings = (meetings: CourseSchedule["meetings"]) => {
    const next = { ...schedule, meetings };
    if (!followsClass) return change({ schedule: next });
    const cadence = classCadence(meetings) ?? "Daily";
    change({ schedule: next, config: cadence === config.quick.cadence ? (draft ? draft.config : storedConfig) : { ...config, quick: { ...config.quick, cadence } } });
  };
  const save = async () => {
    const next = draft ?? { config: storedConfig, notes: storedNotes, schedule: stored };
    setSaving(true);
    setSaved(false);
    setProblem(null);
    try {
      await saveCourseSettings({ courseId: course.id, reviewConfig: next.config, schedule: storedSchedule(next.schedule), notes: next.notes.trim() || null });
      await refresh();
      setDraft(null);
      setSaved(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Orca couldn't save this course's settings.");
    } finally {
      setSaving(false);
    }
  };

  const status = problem ?? problemWithTimes;
  return (
    <Screen bg="ocean" className="h-screen-below-bar max-h-screen-below-bar" data-cram={cram ? "1" : undefined}>
      <header className="flex shrink-0 items-center gap-[12px] px-[24px] pt-[18px]">
        <BackButton href={`/course/${course.slug}`} />
        <h1 className="flex min-w-0 items-center gap-[10px] text-[32px] font-bold leading-none text-prussian">
          <span className="truncate">{course.name} settings</span>
          <InfoTip label="About course settings">Overrides for this course only. They take priority over your master settings, and your study preferences in Settings still apply.</InfoTip>
        </h1>
        <div className="ml-auto flex shrink-0 items-center gap-[12px]">
          {status && <span role="alert" className="text-[14px] font-semibold text-bad-text">{status}</span>}
          {saved && <span role="status" aria-label="Saved" className="text-[14px] font-semibold text-good-deep">Saved</span>}
          <Button size="sm" onClick={() => void save()} disabled={saving || problemWithTimes !== null}>{saving ? "Saving…" : "Save"}</Button>
        </div>
      </header>

      {/* Two columns that fit the window (owner, 2026-11-28): reviews on the left, the class's times and notes on the right. */}
      <motion.div variants={stagger(0.05, 0.08)} initial="hidden" animate="show" className="flex min-h-0 flex-1 items-start gap-[14px] px-[24px] pb-[16px] pt-[16px]">
        <div className="flex min-w-0 flex-1 flex-col gap-[14px]">
          <motion.div variants={fadeUp}>
            <Card className="flex flex-col gap-[12px] px-[22px] pb-[18px] pt-[18px]">
              <div className="flex items-center justify-between gap-[12px]">
                <h2 className="text-[20px] font-bold text-prussian">Review settings</h2>
                {inheritsConfig ? (
                  <span className="text-[13px] font-semibold text-wisteria-deep">Using your master settings</span>
                ) : (
                  <Button size="xs" variant="ghost" onClick={() => change({ config: null })}>Use master settings</Button>
                )}
              </div>
              <motion.div variants={stagger(0, 0.05)} className="flex flex-col gap-[10px]">
                {(["quick", "deep", "exam"] as const).map((key) => (
                  <div key={key} className="flex flex-col gap-[8px]">
                    <ConfigRow
                      compact
                      allowNever={key !== "exam"}
                      label={REVIEW_LABELS[key]}
                      row={config[key]}
                      onChange={(row) => {
                        if (key === "quick" && row.cadence !== config.quick.cadence) setQuickSetByHand(true);
                        changeConfig({ ...config, [key]: row });
                      }}
                    />
                    {key === "quick" && config.quick.cadence === "Daily" && classCadence(schedule.meetings) && (
                      <p className="pl-[104px] text-[12px] font-medium text-wisteria-deep">
                        Every day.
                        <button type="button" onClick={() => changeConfig({ ...config, quick: { ...config.quick, cadence: classCadence(schedule.meetings)! } })} className="ml-[8px] font-bold underline">
                          Review the day before class instead
                        </button>
                      </p>
                    )}
                    {key !== "exam" && (
                      <ReviewDays
                        compact
                        label={REVIEW_LABELS[key]}
                        cadence={config[key].cadence}
                        picked={key === "quick" ? schedule.quickDays : schedule.deepDays}
                        meetings={schedule.meetings}
                        onChange={(days) => change({ schedule: { ...schedule, [key === "quick" ? "quickDays" : "deepDays"]: days } })}
                      />
                    )}
                  </div>
                ))}
              </motion.div>
            </Card>
          </motion.div>
          <motion.div variants={fadeUp} className="flex">
            <DeleteCourse
              compact
              course={course}
              onDeleted={() => {
                router.replace("/");
                void refresh();
              }}
            />
          </motion.div>
        </div>
        <motion.aside variants={fadeUp} className="flex max-h-full w-[500px] shrink-0 flex-col gap-[14px] self-stretch">
          {/* The class times scroll inside their card once there are more than fit. */}
          <Card className="flex min-h-0 shrink flex-col gap-[12px] px-[22px] pb-[18px] pt-[18px]">
            <h2 className="flex items-center gap-[8px] text-[20px] font-bold text-prussian">
              Class times
              <InfoTip label="About class times">When this class meets each week. A twice-a-week or weekly review lands the day before class unless you pick its days.</InfoTip>
            </h2>
            <ClassMeetings fit meetings={schedule.meetings} onChange={changeMeetings} />
          </Card>
          <div className="shrink-0">
            <NotesForOrca scope="course" rows={3} value={notes} onChange={(v) => change({ notes: v })} />
          </div>
        </motion.aside>
      </motion.div>
    </Screen>
  );
}
