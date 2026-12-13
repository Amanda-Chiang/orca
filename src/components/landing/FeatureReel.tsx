"use client";

import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { IconBack, IconNext } from "@/components/icons";
import { fadeSwap } from "@/lib/motion";
import { cn } from "@/lib/cn";
import { CramVignette, IntegrationsVignette, MemoryVignette, ScheduleVignette, WeakSpotsVignette } from "./vignettes";

export interface ReelSlide {
  id: string;
  eyebrow: string;
  title: string;
  line: string;
  /** A drawn stand-in for the screen; replaced by `image` (a screenshot in `public/`) when one is given. */
  visual: ReactNode;
  image?: string;
}

export const SLIDES: ReelSlide[] = [
  {
    id: "weak-spots",
    eyebrow: "Weak spots first",
    title: "Orca finds what you don't know yet",
    line: "Circled notes, hard slides and missed answers become weak spots. Only those come due, so you never re-drill what you've got.",
    visual: <WeakSpotsVignette />,
  },
  {
    id: "memory",
    eyebrow: "Memory across AI",
    title: "Your AI tutor finally remembers",
    line: "Connect Claude and it knows what you missed last time, what's on the exam, and where to start. Orca keeps score.",
    visual: <MemoryVignette />,
  },
  {
    id: "integrations",
    eyebrow: "Works where you study",
    title: "Canvas, Drive, Notion, Claude, your calendar",
    line: "Import a whole Canvas course, pull from Google Drive or Notion, add the chats you studied in, and sync exams to your calendar.",
    visual: <IntegrationsVignette />,
  },
  {
    id: "schedule",
    eyebrow: "A plan that adapts",
    title: "Spaced reviews, a study timer, real progress",
    line: "Reviews land on your study days, every minute counts once across Orca, Claude and the timer, and you see it add up.",
    visual: <ScheduleVignette />,
  },
  {
    id: "cram",
    eyebrow: "Cram mode",
    title: "Exam in five days? Orca has a plan",
    line: "It maps the kinds of problem your past exams ask, splits your hours day by day, and saves a practice exam for a timed run.",
    visual: <CramVignette />,
  },
];

const AUTO_MS = 6000;

/** The landing page's carousel of Orca's main features: advances by itself, pauses on hover or focus. */
export function FeatureReel({ slides = SLIDES, compact = false }: { slides?: ReelSlide[]; compact?: boolean }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const go = useCallback((to: number) => setIndex(((to % slides.length) + slides.length) % slides.length), [slides.length]);

  useEffect(() => {
    if (paused) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return;
    const t = window.setTimeout(() => go(index + 1), AUTO_MS);
    return () => window.clearTimeout(t);
  }, [index, paused, go]);

  const slide = slides[index];

  return (
    <div
      className={cn("flex w-full flex-col gap-[16px]", compact ? "max-w-[520px]" : "max-w-[580px]")}
      data-part="feature-reel"
      aria-roledescription="carousel"
      aria-label="What Orca does"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") go(index + 1);
        if (e.key === "ArrowLeft") go(index - 1);
      }}
    >
      <div className="rounded-[28px] border-2 border-line bg-card p-[12px] lip-8 lip-alice">
        <div className={cn("relative w-full", compact ? "h-[300px]" : "h-[330px]")}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={slide.id} variants={fadeSwap} initial="hidden" animate="show" exit="exit" className="absolute inset-0" data-slide={slide.id}>
              {slide.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={slide.image} alt={slide.title} className="h-full w-full rounded-[18px] object-cover object-top" />
              ) : (
                <div aria-hidden className="h-full w-full">
                  {slide.visual}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      <div className="flex min-h-[132px] flex-col gap-[6px]" aria-live="polite">
        <span className="eyebrow">{slide.eyebrow}</span>
        <h3 className="text-[24px] font-bold leading-[1.15] text-prussian">{slide.title}</h3>
        <p className="text-[15px] leading-[1.45] text-prussian/80">{slide.line}</p>
      </div>

      <div className="flex items-center justify-between">
        <div className="flex gap-[8px]" role="tablist" aria-label="Choose a feature">
          {slides.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={s.eyebrow}
              onClick={() => go(i)}
              className={cn("h-[10px] rounded-pill transition-all", i === index ? "w-[28px] bg-wisteria" : "w-[10px] bg-alice-deep hover:bg-periwinkle")}
            />
          ))}
        </div>
        <div className="flex gap-[8px]">
          <button type="button" aria-label="Previous feature" onClick={() => go(index - 1)} className="pressable flex h-[40px] w-[40px] items-center justify-center rounded-[14px] border-2 border-line bg-card text-prussian lip-2 lip-alice">
            <IconBack size={20} />
          </button>
          <button type="button" aria-label="Next feature" onClick={() => go(index + 1)} className="pressable flex h-[40px] w-[40px] items-center justify-center rounded-[14px] border-2 border-line bg-card text-prussian lip-2 lip-alice">
            <IconNext size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}
