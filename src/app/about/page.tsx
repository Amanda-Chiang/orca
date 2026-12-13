import Link from "next/link";
import { Screen } from "@/components/layout/Screen";
import { LegalLinks } from "@/components/legal/LegalPage";
import { FeatureReel } from "@/components/landing/FeatureReel";
import { OrcaLogo } from "@/components/brand/OrcaLogo";

export const metadata = {
  title: "Orca · Mastery made easy",
  description: "Orca turns your class material into a map of what you know, finds your weak spots, and gives your AI tutor a memory.",
};

const PRIMARY = "pressable inline-flex items-center justify-center rounded-[20px] bg-wisteria px-8 py-4 text-[17px] font-bold leading-none text-parchment lip-5 lip-wisteria";
const SECONDARY = "pressable inline-flex items-center justify-center rounded-[20px] border-[2.5px] border-periwinkle-deep bg-parchment px-8 py-4 text-[17px] font-bold leading-none text-wisteria-deep lip-5 lip-periwinkle";

/** What Orca does that a flashcard app or a chatbot doesn't. */
const DIFFERENT: { title: string; body: string; not: string }[] = [
  {
    title: "Built from your class, not someone's deck",
    body: "Upload lecture slides, the syllabus, homework and past exams. Orca reads them, maps every topic and writes questions from the pages your professor taught.",
    not: "Flashcard apps start you from a blank deck or a stranger's.",
  },
  {
    title: "It goes after what you don't know",
    body: "Your circled notes, the slides you mark as hard and every answer you miss become weak spots. Reviews only chase those, until they stick.",
    not: "Most study apps re-quiz you on everything, including what you already know.",
  },
  {
    title: "Your AI keeps its memory",
    body: "Connect Claude and every chat starts where the last one ended: what you got wrong, what's on the exam, what's next. Orca grades and keeps the record.",
    not: "A chatbot forgets you the moment you open a new chat.",
  },
  {
    title: "One plan across every class",
    body: "Exams, class times and study days set when reviews come due. The timer and your Claude sessions count toward one picture of how much you've studied.",
    not: "Planners and quiz apps don't talk to each other.",
  },
];

const STEPS: { n: string; title: string; body: string }[] = [
  { n: "1", title: "Add a class", body: "Drop in files or a folder, import from Canvas, Google Drive or Notion, or paste a chat you studied in." },
  { n: "2", title: "Orca maps it", body: "Topics become an island; each topic holds objectives (“can do X”) with questions written from your material." },
  { n: "3", title: "Study what's weak", body: "Quick reviews, deep dives, or Claude as your tutor. Every answer moves your mastery, and cram mode takes over before an exam." },
];

export default function AboutPage() {
  return (
    <Screen bg="alice" className="overflow-y-auto" data-part="landing">
      {/* Hero */}
      <section className="mx-auto flex w-full max-w-[1194px] flex-col gap-[48px] px-[24px] py-[48px] md:flex-row md:items-center md:gap-[56px] md:px-[72px] md:py-[72px]">
        <div className="flex w-full max-w-[500px] flex-col gap-[24px]">
          <span className="eyebrow">Mastery made easy</span>
          <h1 className="text-[44px] font-bold leading-[1.05] text-prussian md:text-[60px]">Stop cramming. Start knowing.</h1>
          <p className="text-[20px] leading-[1.45] text-prussian">
            Orca turns your class material into a map of what you know, finds your weak spots, and gives your AI tutor a memory, so every study session picks up where you left off.
          </p>
          <div className="flex flex-wrap gap-[14px]">
            <Link href="/sign-up" className={PRIMARY} data-part="landing-sign-up">
              Get started
            </Link>
            <Link href="/sign-in" className={SECONDARY} data-part="landing-sign-in">
              Log in
            </Link>
          </div>
          <p className="text-[14px] font-semibold text-wisteria-deep">Works with Claude, Canvas, Google Drive, Notion and your calendar.</p>
        </div>
        <div className="flex flex-1 justify-center">
          <FeatureReel />
        </div>
      </section>

      {/* What's different */}
      <section className="bg-parchment">
        <div className="mx-auto flex w-full max-w-[1194px] flex-col gap-[32px] px-[24px] py-[64px] md:px-[72px]">
          <div className="flex max-w-[640px] flex-col gap-[10px]">
            <span className="eyebrow">Why Orca</span>
            <h2 className="text-[34px] font-bold leading-[1.1] text-prussian md:text-[40px]">What everything else misses</h2>
            <p className="text-[18px] text-prussian">Flashcards remember facts but not your class. Chatbots explain well but forget you. Orca is the part in between: it knows your course and it knows you.</p>
          </div>
          <div className="grid gap-[20px] md:grid-cols-2">
            {DIFFERENT.map((d) => (
              <div key={d.title} className="flex flex-col gap-[10px] rounded-[24px] border-2 border-alice-deep bg-card p-[24px] lip-6 lip-alice">
                <h3 className="text-[22px] font-bold leading-[1.2] text-prussian">{d.title}</h3>
                <p className="text-[16px] leading-[1.5] text-prussian">{d.body}</p>
                <p className="mt-auto border-t-2 border-line pt-[10px] text-[14px] font-semibold text-muted">{d.not}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="mx-auto flex w-full max-w-[1194px] flex-col gap-[32px] px-[24px] py-[64px] md:px-[72px]">
        <div className="flex flex-col gap-[10px]">
          <span className="eyebrow">How it works</span>
          <h2 className="text-[34px] font-bold leading-[1.1] text-prussian md:text-[40px]">Three steps to an island you&apos;ve mastered</h2>
        </div>
        <ol className="grid gap-[20px] md:grid-cols-3">
          {STEPS.map((s) => (
            <li key={s.n} className="flex flex-col gap-[10px]">
              <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-wisteria text-[20px] font-bold text-parchment lip-3 lip-wisteria">{s.n}</span>
              <h3 className="text-[22px] font-bold text-prussian">{s.title}</h3>
              <p className="text-[16px] leading-[1.5] text-prussian">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Closing call */}
      <section className="bg-prussian">
        <div className="mx-auto flex w-full max-w-[1194px] flex-col items-center gap-[20px] px-[24px] py-[64px] text-center">
          <OrcaLogo width={110} swim tone="pale" />
          <h2 className="text-[34px] font-bold leading-[1.1] text-parchment md:text-[40px]">Your next exam, mastered.</h2>
          <p className="max-w-[520px] text-[18px] text-alice">Add one class and see your weak spots in minutes.</p>
          <Link href="/sign-up" className={PRIMARY}>
            Create your account
          </Link>
        </div>
      </section>

      <footer className="mx-auto flex w-full max-w-[1194px] items-center justify-between px-[24px] py-[24px] md:px-[72px]">
        <LegalLinks />
        <span className="text-[14px] text-prussian">© {new Date().getFullYear()} Orca</span>
      </footer>
    </Screen>
  );
}
