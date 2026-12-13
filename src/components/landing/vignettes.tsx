import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Small drawn stand-ins for the app's screens on the landing page's feature reel. They are
 * illustrations (sample course, sample numbers), not a student's data; a slide can take a real
 * screenshot instead (`image` in FeatureReel's slides).
 */

function Frame({ children, dark = false, className }: { children: ReactNode; dark?: boolean; className?: string }) {
  return (
    <div data-cram={dark ? "" : undefined} className={cn("relative flex h-full w-full flex-col gap-[10px] overflow-hidden rounded-[18px] bg-page p-[16px]", className)}>
      {children}
    </div>
  );
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex items-center justify-between gap-[10px] rounded-[12px] border-2 border-line bg-card px-[12px] py-[9px] text-[13px] font-semibold text-ink", className)}>{children}</div>;
}

const CHIP = {
  bad: "bg-bad-tint text-bad-text",
  warn: "bg-warn-tint text-warn-text",
  good: "bg-good-tint text-good-text",
  calm: "bg-alice text-wisteria-deep",
} as const;

function Chip({ tone, children }: { tone: keyof typeof CHIP; children: ReactNode }) {
  return <span className={cn("shrink-0 rounded-pill px-[9px] py-[3px] text-[11px] font-bold", CHIP[tone])}>{children}</span>;
}

/** Weak points first: flags from notes, slides and answers; only those come due. */
export function WeakSpotsVignette() {
  return (
    <Frame>
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-bold uppercase tracking-[1.2px] text-muted">Data Structures · weak spots</span>
        <span className="rounded-pill bg-wisteria px-[10px] py-[3px] text-[11px] font-bold text-parchment">3 due</span>
      </div>
      <Row>
        <span>Rebalance an AVL tree after insert</span>
        <Chip tone="bad">Mixed up</Chip>
      </Row>
      <div className="-mt-[6px] pl-[12px] text-[11px] font-semibold text-muted">Circled in your notes, p. 4</div>
      <Row>
        <span>Pick a hash table&apos;s load factor</span>
        <Chip tone="warn">Learning</Chip>
      </Row>
      <div className="-mt-[6px] pl-[12px] text-[11px] font-semibold text-muted">You tapped slide 17 as hard</div>
      <Row>
        <span>Trace Dijkstra on a weighted graph</span>
        <Chip tone="warn">Learning</Chip>
      </Row>
      <div className="-mt-[6px] pl-[12px] text-[11px] font-semibold text-muted">Missed in Tuesday&apos;s quick review</div>
      <Row className="opacity-60">
        <span>Big-O of binary search</span>
        <Chip tone="good">Verified</Chip>
      </Row>
    </Frame>
  );
}

/** The Claude connector: Claude teaches, Orca remembers. */
export function MemoryVignette() {
  return (
    <Frame>
      <div className="flex items-center gap-[8px] text-[12px] font-bold text-muted">
        <span className="h-[10px] w-[10px] rounded-full bg-good" />
        Claude · connected to Orca
      </div>
      <div className="self-end rounded-[16px] rounded-br-[4px] bg-wisteria px-[12px] py-[8px] text-[13px] font-semibold text-parchment">Can we pick up where we left off?</div>
      <div className="flex max-w-[92%] flex-col gap-[6px] rounded-[16px] rounded-bl-[4px] border-2 border-line bg-card px-[12px] py-[9px] text-[13px] text-ink">
        <span>
          Last time you got 2 of 3 on <b>AVL rotations</b> and mixed up left-right with right-left. Your midterm is in 6 days and it asks one every year.
        </span>
        <span>Let&apos;s start with one cold, no hints.</span>
      </div>
      <div className="mt-auto flex flex-wrap gap-[6px]">
        {["course_state", "next_questions", "check_answer", "log_session"].map((t) => (
          <span key={t} className="rounded-[8px] bg-alice px-[8px] py-[3px] font-mono text-[11px] text-wisteria-deep">
            {t}
          </span>
        ))}
      </div>
    </Frame>
  );
}

const SOURCES: { name: string; what: string }[] = [
  { name: "Claude", what: "Your tutor, with Orca's memory" },
  { name: "Canvas", what: "Files, syllabus and exam dates" },
  { name: "Google Drive", what: "Slides, PDFs and notes" },
  { name: "Notion", what: "Your class notes" },
  { name: "ChatGPT · Gemini", what: "Chats you studied in" },
  { name: "Calendar", what: "Exams and reviews, synced" },
];

/** Everything Orca connects to. */
export function IntegrationsVignette() {
  return (
    <Frame className="justify-center">
      <div className="grid grid-cols-2 gap-[8px]">
        {SOURCES.map((s) => (
          <div key={s.name} className="flex flex-col gap-[2px] rounded-[14px] border-2 border-line bg-card px-[12px] py-[10px] lip-2 lip-alice">
            <span className="text-[14px] font-bold text-ink">{s.name}</span>
            <span className="text-[11px] font-semibold text-muted">{s.what}</span>
          </div>
        ))}
      </div>
      <div className="text-center text-[12px] font-bold text-wisteria-deep">→ one map of what you know</div>
    </Frame>
  );
}

const DAYS = [
  { d: "M", parts: [40, 20, 0] },
  { d: "T", parts: [25, 0, 30] },
  { d: "W", parts: [0, 45, 15] },
  { d: "T", parts: [55, 10, 0] },
  { d: "F", parts: [20, 20, 20] },
  { d: "S", parts: [0, 0, 0] },
  { d: "S", parts: [35, 30, 10] },
];
const BAR = ["bg-study-sky", "bg-study-gold", "bg-study-rose"];

/** Scheduler, timer and progress. */
export function ScheduleVignette() {
  return (
    <Frame>
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-bold uppercase tracking-[1.2px] text-muted">This week</span>
        <span className="flex items-center gap-[6px] rounded-pill bg-prussian px-[12px] py-[5px] text-[12px] font-bold text-parchment">
          <span className="h-[8px] w-[8px] animate-pulse rounded-full bg-bad" />
          Studying · 24:10
        </span>
      </div>
      <div className="grid grid-cols-3 gap-[8px]">
        {[
          ["7h 40m", "studied"],
          ["12", "day streak"],
          ["31", "verified"],
        ].map(([n, l]) => (
          <div key={l} className="rounded-[12px] border-2 border-line bg-card px-[10px] py-[8px]">
            <div className="text-[18px] font-bold text-ink">{n}</div>
            <div className="text-[11px] font-semibold text-muted">{l}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-1 items-end justify-between gap-[8px] rounded-[12px] border-2 border-line bg-card px-[12px] pb-[8px] pt-[12px]">
        {DAYS.map((day, i) => (
          <div key={i} className="flex flex-1 flex-col items-center gap-[4px]">
            <div className="flex h-[90px] w-full flex-col-reverse overflow-hidden rounded-[6px] bg-alice">
              {day.parts.map((m, j) => (
                <div key={j} className={BAR[j]} style={{ height: `${(m / 80) * 100}%` }} />
              ))}
            </div>
            <span className="text-[11px] font-bold text-muted">{day.d}</span>
          </div>
        ))}
      </div>
      <div className="flex gap-[12px] text-[11px] font-semibold text-muted">
        <span className="flex items-center gap-[4px]"><span className="h-[8px] w-[8px] rounded-full bg-study-sky" />Data Structures</span>
        <span className="flex items-center gap-[4px]"><span className="h-[8px] w-[8px] rounded-full bg-study-gold" />Systems</span>
        <span className="flex items-center gap-[4px]"><span className="h-[8px] w-[8px] rounded-full bg-study-rose" />Calc III</span>
      </div>
    </Frame>
  );
}

/** Cram mode: the exam map and a day-by-day plan. */
export function CramVignette() {
  return (
    <Frame dark>
      <div className="flex items-center justify-between rounded-[12px] bg-cram px-[12px] py-[7px] text-[12px] font-bold tracking-[1.2px] text-ink">
        <span>CRAM MODE · MIDTERM 2</span>
        <span>5 days</span>
      </div>
      <span className="text-[12px] font-bold uppercase tracking-[1.2px] text-muted">What the exam asks</span>
      {[
        ["Trace a graph search", "on 4 of 4 past exams", 30],
        ["Analyse a recurrence", "on 3 of 4", 65],
        ["Design a hash function", "on 2 of 4", 90],
      ].map(([kind, on, pct]) => (
        <div key={kind as string} className="flex flex-col gap-[5px] rounded-[12px] border-2 border-line bg-card px-[12px] py-[8px]">
          <div className="flex justify-between text-[13px] font-semibold text-ink">
            <span>{kind}</span>
            <span className="text-[11px] text-muted">{on}</span>
          </div>
          <div className="h-[6px] overflow-hidden rounded-pill bg-line">
            <div className="h-full rounded-pill bg-wisteria" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ))}
      <div className="mt-auto grid grid-cols-5 gap-[6px] text-center text-[11px] font-bold">
        {["Today 2h", "Thu 3h", "Fri 1h", "Sat 3h", "Sun off"].map((d, i) => (
          <span key={d} className={cn("rounded-[8px] px-[4px] py-[5px]", i === 0 ? "bg-wisteria text-ink" : "bg-card text-muted")}>
            {d}
          </span>
        ))}
      </div>
    </Frame>
  );
}
