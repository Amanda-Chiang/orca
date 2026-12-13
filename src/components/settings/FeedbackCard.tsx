"use client";

import { FeedbackPrompt } from "@/components/feedback/FeedbackPrompt";
import { Card } from "@/components/ui/Card";

/** Settings → Feedback (owner, 2026-11-25): a place that's always there to tell us what to fix. */
export function FeedbackCard() {
  return (
    <Card id="feedback" className="flex flex-col gap-[12px] scroll-mt-[24px] px-[24px] pb-[22px] pt-[20px]" data-part="feedback-card">
      <FeedbackPrompt heading="Leave feedback for Orca" spot="settings" always question="" />
    </Card>
  );
}
