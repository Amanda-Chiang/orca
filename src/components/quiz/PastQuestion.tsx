"use client";

import { motion } from "motion/react";
import type { QuizQuestion } from "@/lib/data";
import type { GradeResult } from "@/lib/grading";
import type { Outcome } from "@/lib/mastery/types";
import { AnswerOption, type AnswerState } from "@/components/ui/AnswerOption";
import { MathText } from "@/components/ui/MathText";
import { Feedback } from "@/components/quiz/Feedback";
import { TruthTable } from "@/components/quiz/TruthTable";
import { fadeUp, stagger } from "@/lib/motion";

const LETTERS = "ABCDEFGH";

/**
 * An answered question as it stood when the student moved on (owner, 2026-12-01: Enter pressed too
 * fast lost a solution): what they answered, the solution and the mastery line of that moment. Kept
 * by the quiz so "Back" can show it again; read-only, so nothing here is graded or recorded again.
 */
export interface PastAnswer {
  question: QuizQuestion;
  /** Its number in the run (1-based), as the header showed it. */
  position: number;
  /** The option picked first, the second-try pick that was checked (null when none). */
  selected: number | null;
  retryPick: number | null;
  /** A typed answer, as submitted. */
  response: string | null;
  grade: GradeResult | null;
  outcome: Outcome;
  objectiveName: string;
  before: number | null;
  after: number | null;
  reviewLine: string;
}

export function PastQuestion({ past }: { past: PastAnswer }) {
  const q = past.question;
  const stateFor = (i: number): AnswerState => (i === q.answer ? "correct" : i === past.selected || i === past.retryPick ? "wrong" : "dimmed");
  const tagFor = (i: number): string | undefined =>
    i === past.selected ? "Your answer" : i === past.retryPick ? "Second try" : i === q.answer ? "Correct answer" : undefined;
  return (
    <motion.div variants={stagger(0.05, 0.07)} initial="hidden" animate="show" exit="exit" className="flex max-w-[800px] flex-col" data-part="past-question">
      <motion.h1
        variants={fadeUp}
        className={q.deep ? "whitespace-pre-line text-[18px] font-bold leading-[1.55] text-prussian" : "text-[34px] font-bold leading-tight text-prussian"}
      >
        <MathText text={q.prompt} />
      </motion.h1>
      {q.figure && (
        <motion.div variants={fadeUp} className="mt-[18px] inline-flex max-w-full self-start overflow-hidden rounded-[18px] border-2 border-alice-deep bg-white p-[10px] lip-3 lip-alice">
          {/* eslint-disable-next-line @next/next/no-img-element -- figures may be data URLs rendered on-device */}
          <img src={q.figure.src} alt={q.figure.alt} className="max-h-[260px] w-auto max-w-full object-contain" />
        </motion.div>
      )}
      {q.table && (
        <div className="mt-[20px] flex justify-center">
          <TruthTable table={q.table} />
        </div>
      )}
      {q.kind === "Short answer" ? (
        <motion.div variants={fadeUp} className="mt-[24px] flex flex-col gap-[6px] rounded-[18px] border-2 border-alice-deep bg-card px-[20px] py-[14px]" data-part="past-response">
          <span className="eyebrow text-wisteria-deep">Your answer</span>
          <p className="whitespace-pre-line text-[18px] font-medium text-prussian">{past.response?.trim() ? past.response : "No answer"}</p>
        </motion.div>
      ) : (
        <div className="mt-[24px] flex flex-col gap-[12px]">
          {q.options.map((opt, i) => (
            <AnswerOption key={opt} letter={LETTERS[i]} state={stateFor(i)} tag={tagFor(i)} disabled>
              <MathText text={opt} />
            </AnswerOption>
          ))}
        </div>
      )}
      <Feedback
        question={q}
        outcome={past.outcome}
        grade={past.grade}
        objectiveName={past.objectiveName}
        wrongPicks={[past.selected, past.retryPick].filter((i): i is number => i !== null && i !== q.answer)}
        before={past.before}
        after={past.after}
        reviewLine={past.reviewLine}
      />
    </motion.div>
  );
}
