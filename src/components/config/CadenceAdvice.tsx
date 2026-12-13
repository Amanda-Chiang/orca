"use client";

import { useMemo } from "react";
import type { Cadence, ReviewConfig } from "@/lib/data";
import { useDayKey, useMasteryByCourse, useOrca } from "@/lib/store";
import { useNow } from "@/hooks/useNow";
import { cardExam, examObjectives } from "@/lib/course/exam-card";
import { type Linked, type Plan, type ReviewKind, cadenceHistory, cadencePhrase, cadencePlan, linkedCadence, openCredit } from "@/lib/mastery/cadence";
import { Button } from "@/components/ui/Button";
import { InfoTip } from "@/components/ui/InfoTip";

const SHORT: Record<Cadence, string> = { Daily: "daily", "3 times a week": "3 times a week", "Twice a week": "twice a week", Weekly: "weekly", "1 wk before exam": "in the exam's week", Never: "none" };
const ORDER: readonly Cadence[] = ["Never", "Weekly", "Twice a week", "3 times a week", "Daily"];
const NOUN: Record<ReviewKind, string> = { quick: "quick reviews", deep: "dives" };

/** "weekly", "weekly to twice a week": the linked cadence from hopeful to careful. */
function rangeText(linked: Linked): string | null {
  if (!linked.careful) return null;
  if (!linked.hopeful || linked.hopeful === linked.careful) return SHORT[linked.careful];
  return `${SHORT[linked.hopeful]} to ${SHORT[linked.careful]}`;
}

function covers(plan: Plan, config: Pick<ReviewConfig, "quick" | "deep">): boolean {
  const needed = linkedCadence(plan, "quick", config.quick.cadence).careful;
  return needed !== null && ORDER.indexOf(config.deep.cadence) >= ORDER.indexOf(needed);
}

/**
 * The course settings' recommended pace (owner, 2026-12-01): how often to run quick reviews and dives
 * to clear the next exam's weak spots before its cram week, linked so that changing one gives the
 * other. Derived from the student's evidence and finished sessions (`src/lib/mastery/cadence.ts`).
 */
export function CadenceAdvice({ courseId, config, changed, onUse }: { courseId: string; config: ReviewConfig; changed: ReviewKind; onUse: (pair: { quick: Cadence; deep: Cadence }) => void }) {
  const { courses, exams, objectives, results } = useOrca();
  const mastery = useMasteryByCourse()[courseId];
  const dayKey = useDayKey();
  const nowMs = useNow();
  const plan = useMemo(() => {
    const course = courses.find((c) => c.id === courseId);
    if (!course || !mastery) return null;
    const today = dayKey(new Date(nowMs).toISOString());
    const exam = cardExam(exams, courseId, today);
    const scope = exam ? new Set(examObjectives(exam, course.topics, objectives[courseId] ?? {})) : null;
    const inScope = (id: string) => scope === null || scope.has(id);
    const history = cadenceHistory({ events: mastery.events, foldOptions: mastery.foldOptions, results, courseId, inScope, now: new Date(nowMs) });
    const open = openCredit([...mastery.objectives.values()].filter((s) => inScope(s.objectiveId)));
    return cadencePlan({ today, exam: exam ? { title: exam.title, date: exam.date, cramming: exam.cramming } : null, open, history, config });
  }, [courses, exams, objectives, results, mastery, dayKey, nowMs, courseId, config]);

  if (!plan) return null;
  if (plan.kind === "no-exam") return <p data-part="cadence-advice" data-state="no-exam" className="text-[13px] font-medium text-wisteria-deep">Add an exam date to see a recommended pace.</p>;
  if (plan.kind === "cram") return <p data-part="cadence-advice" data-state="cram" className="text-[13px] font-medium text-wisteria-deep">{plan.exam} is within a week: the cram plan sets the pace.</p>;

  const other: ReviewKind = changed === "quick" ? "deep" : "quick";
  const linked = linkedCadence(plan, changed, config[changed].cadence);
  const range = rangeText(linked);
  const rec = plan.recommended;
  const isRecommended = rec !== null && rec.quick === config.quick.cadence && rec.deep === config.deep.cadence;
  const enough = covers(plan, config);
  const estimate = plan.estimated.newPerWeek || plan.estimated.quick || plan.estimated.deep;
  const date = new Date(`${plan.date}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <div data-part="cadence-advice" data-state={enough ? "covered" : "short"} className="flex flex-col gap-[8px] rounded-[16px] bg-alice px-[16px] py-[12px] ring-2 ring-inset ring-wisteria">
      <div className="flex items-center gap-[6px]">
        <span className="eyebrow text-wisteria-deep">Pace for {plan.exam} · {date}</span>
        <InfoTip label="How the pace is worked out" width={320}>
          {plan.weakSpots} weak spots open, plus about {Math.round(plan.newPerWeek * 10) / 10} new a week, to clear in the {Math.round(plan.weeks * 10) / 10} weeks before the exam&apos;s cram week. {estimate ? "An estimate until Orca has two weeks of your reviews." : "From your last four weeks of reviews."}
        </InfoTip>
      </div>
      {rec ? (
        <div className="flex items-center gap-[10px]">
          <p data-part="cadence-recommended" className="flex-1 text-[15px] font-bold text-prussian">
            Recommended: {cadencePhrase("quick", rec.quick)} and {cadencePhrase("deep", rec.deep)}
          </p>
          {!isRecommended && (
            <Button size="xs" data-part="cadence-use" onClick={() => onUse(rec)}>
              Use this
            </Button>
          )}
        </div>
      ) : (
        <p data-part="cadence-recommended" className="text-[15px] font-bold text-prussian">Even daily quick reviews and dives won&apos;t clear it all. Make sessions longer.</p>
      )}
      {rec && !isRecommended && (
        <p data-part="cadence-linked" className="text-[13px] font-medium text-wisteria-deep">
          {range
            ? `With ${cadencePhrase(changed, config[changed].cadence)}: ${NOUN[other]} ${range}.`
            : `With ${cadencePhrase(changed, config[changed].cadence)}, even daily ${NOUN[other]} won't cover it.`}
        </p>
      )}
    </div>
  );
}
