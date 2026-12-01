"use client";

import { AnimatePresence, motion } from "motion/react";
import { MathText } from "@/components/ui/MathText";
import { InfoTip } from "@/components/ui/InfoTip";
import { fadeUp } from "@/lib/motion";

/**
 * A question's hints (owner, 2026-12-01), opened one at a time before answering: the formula or rule
 * to start from, then the next step, the last close to the answer. Hints already open stay after the
 * answer; the button goes once the question is answered or every hint is open. The runner records an
 * answer given after any hint as helped (half credit).
 */
export function QuestionHints({ hints, open, canOpen, onOpen }: { hints: string[]; open: number; canOpen: boolean; onOpen: () => void }) {
  const more = canOpen && open < hints.length;
  if (!open && !more) return null;
  return (
    <section data-part="hints" aria-label="Hints" className="mt-[18px] flex flex-col gap-[8px]">
      <AnimatePresence initial={false}>
        {hints.slice(0, open).map((h, i) => (
          <motion.p
            key={i}
            variants={fadeUp}
            initial="hidden"
            animate="show"
            data-part="hint-text"
            className="rounded-[16px] border-2 border-alice-deep bg-alice px-[18px] py-[12px] text-[16px] font-medium leading-[24px] text-prussian"
          >
            <span className="mr-[8px] font-bold text-wisteria-deep">Hint {i + 1}</span>
            <MathText text={h} />
          </motion.p>
        ))}
      </AnimatePresence>
      {more && (
        <span className="flex items-center gap-[6px]">
          <button type="button" onClick={onOpen} data-part="hint" className="text-[15px] font-bold text-wisteria-deep hover:underline">
            {open ? `Next hint (${open + 1} of ${hints.length})` : "Hint"}
          </button>
          {!open && <InfoTip label="About hints">An answer after a hint counts for half credit.</InfoTip>}
        </span>
      )}
    </section>
  );
}
