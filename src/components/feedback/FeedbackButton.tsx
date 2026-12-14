"use client";

import { type ComponentProps, useEffect, useRef, useState } from "react";
import { IconChat } from "@/components/icons";
import { SetupDialog } from "@/components/settings/ConnectionTile";
import { RoundButton } from "@/components/ui/RoundButton";
import { FeedbackPrompt } from "./FeedbackPrompt";

/** Explicit feedback stays available even after an automatic prompt was answered or dismissed. */
export function FeedbackButton({ spot = "settings", question = "", noteTemplate, label = "Leave feedback", variant = "icon" }: {
  spot?: ComponentProps<typeof FeedbackPrompt>["spot"];
  question?: string;
  noteTemplate?: string;
  label?: string;
  variant?: "icon" | "text";
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const textarea = content.current?.querySelector("textarea");
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const dialog = content.current?.closest('[role="dialog"]');
      const controls = dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, [href], [tabindex="0"]');
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", trapFocus);
    const button = trigger.current;
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", trapFocus);
      button?.focus();
    };
  }, [open]);

  return (
    <>
      {variant === "text" ? (
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          data-part="feedback-button"
          className="cursor-pointer rounded-[4px] font-semibold text-prussian underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-wisteria"
        >
          {label}
        </button>
      ) : (
        <RoundButton ref={trigger} size={48} label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} data-part="feedback-button">
          <IconChat size={24} />
        </RoundButton>
      )}
      <SetupDialog open={open} title="Leave feedback for Orca" showTitle={false} onClose={() => setOpen(false)} data-part="feedback-dialog">
        {open && (
          <div ref={content}>
            <FeedbackPrompt heading="Leave feedback for Orca" spot={spot} always question={question} noteTemplate={noteTemplate} />
          </div>
        )}
      </SetupDialog>
    </>
  );
}
