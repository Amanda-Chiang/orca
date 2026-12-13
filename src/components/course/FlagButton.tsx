"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { IconFlag } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { popIn } from "@/lib/motion";

/**
 * Flag a topic or objective as a weak spot (owner, 2026-12-13): one tap flags it; tapping a filled
 * flag asks first, then un-flags (every weak spot of a topic). A topic with only some objectives
 * flagged shows a half-filled flag ("partial"), and a tap flags the rest. The List view and Review share it.
 */
export function FlagButton({
  flagged,
  name,
  kind,
  onFlag,
  onUnflag,
  size = "md",
  disabled = false,
}: {
  flagged: boolean | "partial";
  name: string;
  kind: "topic" | "objective";
  onFlag: () => void;
  onUnflag: () => void;
  size?: "md" | "sm";
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => (flagged === true ? setAsking(true) : onFlag())}
        aria-pressed={flagged === "partial" ? "mixed" : flagged}
        aria-label={flagged === true ? `Un-flag ${name}` : flagged ? `Flag the rest of ${name} as weak spots` : `Flag ${name} as a weak spot`}
        title={flagged === true ? "Flagged as a weak spot" : flagged ? "Some objectives flagged: flag the rest" : "Flag as a weak spot"}
        data-part="flag"
        data-kind={kind}
        data-flagged={flagged === true ? "1" : flagged ? "partial" : undefined}
        className={cn(
          "pressable flex shrink-0 cursor-pointer items-center justify-center rounded-full lip-2 disabled:cursor-default disabled:opacity-40",
          size === "md" ? "h-[36px] w-[36px]" : "h-[28px] w-[28px]",
          flagged === true
            ? "bg-bad text-parchment lip-bad"
            : flagged
              ? "bg-bad-tint text-bad-text ring-2 ring-inset ring-bad lip-bad"
              : "bg-parchment text-prussian ring-2 ring-inset ring-alice-deep lip-alice",
        )}
      >
        <IconFlag size={size === "md" ? 18 : 15} filled={flagged === "partial" ? "half" : flagged} />
      </button>
      <AnimatePresence>
        {asking && (
          <motion.div
            key="unflag-confirm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-prussian/20 p-[20px]"
            role="alertdialog"
            aria-modal="true"
            aria-label={`Un-flag ${name}?`}
            data-part="unflag-confirm"
          >
            <motion.div variants={popIn} initial="hidden" animate="show" exit="exit" className="w-full max-w-[26rem] rounded-[20px] border-2 border-alice-deep bg-parchment p-[22px] text-prussian lip-4 lip-alice">
              <h2 className="text-[19px] font-bold">Un-flag {name}?</h2>
              <p className="mt-[6px] text-[15px] text-prussian/80">
                {kind === "topic" ? "Unflagging this topic will unflag all objectives within it." : "It leaves your reviews. A missed question brings it back."}
              </p>
              <div className="mt-[16px] flex justify-end gap-[10px]">
                <Button size="sm" variant="secondary" onClick={() => setAsking(false)} data-part="unflag-cancel">
                  Keep flagged
                </Button>
                <Button
                  size="sm"
                  autoFocus
                  onClick={() => {
                    onUnflag();
                    setAsking(false);
                  }}
                  data-part="unflag-yes"
                >
                  Un-flag
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
