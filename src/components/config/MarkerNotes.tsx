"use client";

import { LIMITS } from "@/lib/limits";
import { Card } from "@/components/ui/Card";
import { InfoTip } from "@/components/ui/InfoTip";

/**
 * How the student marks confusion in their handwritten notes (weak points first, Plan B). When Orca
 * reads handwritten or scanned pages it looks for these marks, and what's marked becomes a weak point
 * to practise. Per account only; the save route screens it like Notes for Orca.
 */
export function MarkerNotes({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Card className="flex flex-col gap-[10px] px-[22px] pb-[16px] pt-[18px]" data-part="marker-notes">
      <h2 className="flex items-center gap-[8px] text-[20px] font-bold text-prussian">
        How do you mark confusion in your notes?
        <InfoTip label="About confusion marks">Orca looks for these marks when it reads your handwritten notes, and practises what you marked.</InfoTip>
      </h2>
      {/* The same box as Your study preferences (NotesForOrca): taller, scrolls, can be dragged taller. */}
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={LIMITS.markerChars}
        rows={4}
        aria-label="How you mark confusion in your notes"
        placeholder="e.g. ★ = lost, ? in the margin, red ink = ask in office hours"
        className="min-h-[100px] w-full resize-y overflow-y-auto rounded-[16px] border-2 border-alice-deep bg-parchment px-[16px] py-[12px] text-[16px] text-prussian outline-none focus:border-wisteria"
      />
      <p className="-mt-[4px] self-end text-[12px] font-semibold text-wisteria-deep">
        {value.length.toLocaleString()} / {LIMITS.markerChars.toLocaleString()}
      </p>
    </Card>
  );
}
