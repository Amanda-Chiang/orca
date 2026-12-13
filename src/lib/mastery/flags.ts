/** Struggle flags (docs/superpowers/specs/2026-11-04-weak-points-first-design.md). Pure. */
import type { ConfusionEvent, FlagSource, FlagStrength, ObjectiveState, ObjectiveStatus } from "./types.ts";

/** A flag's strength follows from its source: only Claude's flag_check (connector) asks for a check; Claude's struggled flag is struggled like the rest. */
export const FLAG_STRENGTH: Readonly<Record<FlagSource, FlagStrength>> = {
  homework: "struggled",
  "handwritten-marker": "struggled",
  slide: "struggled",
  manual: "struggled",
  connector: "check",
  "connector-struggled": "struggled",
};

export function flagStrength(e: Pick<ConfusionEvent, "flagSource">): FlagStrength {
  return FLAG_STRENGTH[e.flagSource];
}

/** The sources the browser may send through POST /api/evidence; slides use /api/evidence/slides. The others (handwritten-marker, connector, connector-struggled) are written on the server. */
export const BROWSER_FLAG_SOURCES = ["homework", "manual"] as const satisfies readonly FlagSource[];

const OUT_OF_ROTATION: ReadonlySet<ObjectiveStatus> = new Set(["unseen", "verified", "check-due"]);

/** In rotation: struggled-flagged, missed or partly right, or mastered before the weak-points rules. */
export function isInRotation(status: ObjectiveStatus): boolean {
  return !OUT_OF_ROTATION.has(status);
}

/** On the student's current or previous weak spots: in rotation, or a check waiting on one question. */
export function isWeakSpot(status: ObjectiveStatus): boolean {
  return isInRotation(status) || status === "check-due";
}

/** A manual mastery override clears the flag until the objective needs review again. */
export function isFlaggedWeakSpot(state: Pick<ObjectiveState, "status" | "markedByStudent">): boolean {
  return isWeakSpot(state.status) && !(state.markedByStudent && (state.status === "mastered" || state.status === "retired"));
}

/**
 * "This is hard" applies to any objective except one already being learned (learning or mixed up):
 * flagging that again would only wipe its progress toward the bar. A mastered, fading or retired
 * weak point can be flagged again.
 */
export function canFlagHard(status: ObjectiveStatus): boolean {
  return status !== "learning" && status !== "mixed-up";
}
