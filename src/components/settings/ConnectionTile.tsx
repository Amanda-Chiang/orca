"use client";

import { type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { IconClose, IconDown } from "@/components/icons";
import { RoundButton } from "@/components/ui/RoundButton";
import { overlayFade, popIn } from "@/lib/motion";

/** A connection in the shared list, with details and existing actions revealed on demand. */
export function ConnectionTile({ title, info, summary, status, actions, confirm, problem, ...rest }: {
  title: string;
  info: ReactNode;
  /** Compact status shown even when the details are collapsed. */
  summary: string;
  status: ReactNode;
  actions: ReactNode;
  confirm?: ReactNode;
  problem?: string | null;
} & { id?: string; [attribute: `data-${string}`]: string | undefined }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const headingId = useId();

  return (
    <div className="min-w-0 border-b border-alice-deep last:border-b-0" {...rest}>
      <h2>
        <button
          type="button"
          id={headingId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full cursor-pointer items-center gap-[16px] rounded-[14px] px-[20px] py-[20px] text-left text-prussian transition-colors hover:bg-alice/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-wisteria"
          data-part="connection-toggle"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-[20px] gap-y-[4px]">
            <span className="text-[18px] font-bold leading-tight">{title}</span>
            <span className="text-[13px] font-semibold text-wisteria-deep" data-part="connection-summary">{problem ? "Needs attention" : summary}</span>
          </span>
          <IconDown size={18} className={`shrink-0 text-wisteria-deep transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
        </button>
      </h2>
      <div id={panelId} role="region" aria-labelledby={headingId} hidden={!open} data-part="connection-details">
        <div className="flex flex-col gap-[12px] px-[20px] pb-[20px]">
          <p className="text-[13px] font-medium leading-relaxed text-wisteria-deep">{info}</p>
          <div className="break-words text-[13px] font-semibold leading-snug text-prussian">{status}</div>
          <div className="flex flex-wrap items-center gap-[10px] pt-[2px]">{actions}</div>
          {confirm}
        </div>
      </div>
      {problem && <p role="alert" className="px-[20px] pb-[16px] text-[13px] font-semibold text-bad-text">{problem}</p>}
    </div>
  );
}

/** The "are you sure?" row a connection shows before disconnecting. */
export function ConfirmRow({ children, ...rest }: { children: ReactNode } & { [attribute: `data-${string}`]: string | undefined }) {
  return (
    <div className="flex flex-wrap items-center gap-[8px] rounded-[14px] border-2 border-alice-deep bg-alice px-[12px] py-[8px]" {...rest}>
      {children}
    </div>
  );
}

const noSubscribe = () => () => {};

/** A connection's setup (a form, or a link shown once), over the page; Escape or the X closes it. */
export function SetupDialog({ open, title, showTitle = true, onClose, children, ...rest }: { open: boolean; title: string; showTitle?: boolean; onClose: () => void; children: ReactNode } & { [attribute: `data-${string}`]: string | undefined }) {
  // False on the server and while hydrating, true after: the portal needs document.body.
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!mounted) return null;
  // On document.body: the settings section animates with a transform, which would pin a fixed overlay to it.
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div key="overlay" className="fixed inset-0 z-50 flex items-center justify-center bg-prussian/70 p-6" variants={overlayFade} initial="hidden" animate="show" exit="exit" onClick={onClose}>
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            variants={popIn}
            initial="hidden"
            animate="show"
            exit="exit"
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-full w-[520px] max-w-full flex-col gap-[14px] overflow-y-auto rounded-[24px] bg-parchment px-[28px] pb-[24px] pt-[24px] text-left lip-6 lip-alice"
            {...rest}
          >
            <RoundButton size={44} label="Close" onClick={onClose} className="absolute right-[16px] top-[16px] z-10">
              <IconClose size={16} />
            </RoundButton>
            {showTitle && <h2 className="pr-[52px] text-[20px] font-bold leading-tight text-prussian">{title}</h2>}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
