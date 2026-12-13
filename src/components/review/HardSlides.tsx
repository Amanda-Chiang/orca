"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { Course, Material } from "@/lib/data";
import { objectivesOnPage } from "@/lib/course/slides";
import { canFlagHard } from "@/lib/mastery/flags";
import { overlayFade, popIn } from "@/lib/motion";
import { useMasteryByCourse, useOrca } from "@/lib/store";
import { browserSupabase } from "@/lib/supabase/browser";
import { IconClose } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { RoundButton } from "@/components/ui/RoundButton";
import { cn } from "@/lib/cn";
import { errorOf, pagePattern, reportClient } from "@/lib/client-log";

type PdfDoc = { numPages: number; getPage: (n: number) => Promise<{ getViewport: (o: { scale: number }) => { width: number; height: number }; render: (o: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void>; cancel: () => void } }> };

/** One page of a PDF drawn in the browser once it scrolls into view (uploads from before slide previews). */
function Thumb({ doc, n }: { doc: PdfDoc; n: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let drawn = false;
    let active = true;
    let rendering: { cancel: () => void } | undefined;
    const io = new IntersectionObserver((entries) => {
      if (drawn || !entries.some((e) => e.isIntersecting)) return;
      drawn = true;
      void doc.getPage(n).then(async (page) => {
        if (!active) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 300 / base.width });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("The browser could not create a drawing surface.");
        const task = page.render({ canvas, canvasContext: ctx, viewport });
        rendering = task;
        await task.promise;
      }).catch((e: unknown) => {
        if (!active) return;
        reportClient({ event: "client.load-fail", route: pagePattern(location.pathname), error: errorOf(e), data: { what: "slide-render" } });
        setError(`Orca couldn't draw slide ${n}. Close this window and try again.`);
      });
    });
    io.observe(canvas);
    return () => {
      active = false;
      io.disconnect();
      rendering?.cancel();
    };
  }, [doc, n]);
  return <>
    <canvas ref={ref} className="block h-auto w-full rounded-[8px] bg-alice" data-part="slide-canvas" aria-hidden />
    {error && <span role="alert" className="text-[13px] font-semibold text-bad-text">{error}</span>}
  </>;
}

type Pages = {
  /** Slide previews drawn on the server (2026-11-24): page number → a signed URL. */
  thumbs: Map<number, string> | null;
  /** The PDF itself, drawn in the browser, for uploads from before slide previews. */
  doc: PdfDoc | null;
  lines: Array<{ n: number; title: string; line: string }> | null;
  count: number;
  error: string | null;
};

/**
 * A material's pages, loaded the first time the dialog opens (not with every upload card): the slide
 * previews the server drew (`src/lib/server/thumbnails.ts`) when all of them are there, else the PDF
 * drawn from its stored file; a .pptx's slide titles and first lines (no rendered pages).
 */
function usePages(material: Material, open: boolean): Pages {
  const pptx = material.filename.toLowerCase().endsWith(".pptx");
  const [wanted, setWanted] = useState(open);
  if (open && !wanted) setWanted(true);
  const [state, setState] = useState<Pages>({ thumbs: null, doc: null, lines: null, count: 0, error: null });
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const db = browserSupabase();
    (async () => {
      if (pptx) {
        const { data, error } = await db.from("material_pages").select("n, text").eq("material_id", material.id).order("n");
        if (error) throw new Error(error.message);
        const lines = data.map((p) => {
          const [title = `Slide ${p.n}`, line = ""] = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
          return { n: p.n, title, line };
        });
        if (alive) setState({ thumbs: null, doc: null, lines, count: lines.length, error: null });
        return;
      }
      const thumbs = await previews(db, material.id);
      if (thumbs) {
        if (alive) setState({ thumbs, doc: null, lines: null, count: thumbs.size, error: null });
        return;
      }
      if (!material.storagePath) throw new Error("Orca has no file for this material.");
      const { data: blob, error } = await db.storage.from("materials").download(material.storagePath);
      if (error || !blob) throw new Error(error?.message ?? "the file couldn't be downloaded");
      const pdfjs = await import("pdfjs-dist");
      // The predev/prebuild script copies the matching worker without bundling it as server code.
      pdfjs.GlobalWorkerOptions.workerSrc = `/pdfjs/pdf.worker.${pdfjs.version}.min.mjs`;
      const doc = (await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise) as unknown as PdfDoc;
      if (alive) setState({ thumbs: null, doc, lines: null, count: doc.numPages, error: null });
    })().catch((e: unknown) => {
      if (!alive) return;
      reportClient({ event: "client.load-fail", route: pagePattern(location.pathname), error: errorOf(e), data: { what: "slide-pages" } });
      setState((s) => ({ ...s, error: `Orca couldn't open this file: ${e instanceof Error ? e.message : String(e)}` }));
    });
    return () => {
      alive = false;
    };
  }, [wanted, material.id, material.storagePath, pptx]);
  return state;
}

/** The server's slide previews for a material, signed for an hour; null unless there is one for every page. */
async function previews(db: ReturnType<typeof browserSupabase>, materialId: string): Promise<Map<number, string> | null> {
  const { data: session } = await db.auth.getSession();
  const owner = session.session?.user.id;
  if (!owner) return null;
  const folder = `${owner}/${materialId}`;
  const [listed, pages] = await Promise.all([
    db.storage.from("thumbnails").list(folder, { limit: 1000 }),
    db.from("material_pages").select("n", { count: "exact", head: true }).eq("material_id", materialId),
  ]);
  const count = pages.count ?? 0;
  if (listed.error || pages.error || count === 0 || (listed.data ?? []).length < count) return null;
  const paths = Array.from({ length: count }, (_, i) => `${folder}/${i + 1}.jpg`);
  const signed = await db.storage.from("thumbnails").createSignedUrls(paths, 3600);
  if (signed.error || signed.data.some((d) => !d.signedUrl)) return null;
  return new Map(signed.data.map((d, i) => [i + 1, d.signedUrl as string]));
}

/**
 * "Which slides were hard?" (weak points first, Plan C): the material's pages as a grid (a .pptx as a
 * list of its slides); tapping pages and Flag records a struggle flag (source `slide`) on every
 * objective of the topics each page teaches (`objectivesOnPage`: whole topics, wherever their
 * objectives are taught), except ones already being learned. A page with nothing to flag can't be tapped.
 */
export function HardSlides({ course, material, open, onClose }: { course: Course; material: Material; open: boolean; onClose: () => void }) {
  const { objectives, flagSlides } = useOrca();
  const mastery = useMasteryByCourse()[course.id];
  const pages = usePages(material, open);
  const [selected, setSelected] = useState<number[]>([]);
  const [done, setDone] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const submission = useRef<{ signature: string; id: string; selection: Array<{ page: number; objectiveIds: readonly string[] }> } | null>(null);
  const savingRef = useRef(false);
  const catalogue = objectives[course.id];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  /** Per page: the objectives a tap flags, and why a page can't be tapped. */
  const pageInfo = useMemo(() => {
    const info = new Map<number, { ids: string[]; why: string | null }>();
    for (let n = 1; n <= pages.count; n++) {
      const all = objectivesOnPage(material.id, n, catalogue ?? {}, course.topics);
      const ids = all.filter((id) => canFlagHard(mastery?.objectives.get(id)?.status ?? "unseen"));
      info.set(n, { ids, why: all.length === 0 ? "Nothing Orca tracks is taught here" : ids.length === 0 ? "Already in review" : null });
    }
    return info;
  }, [pages.count, material.id, catalogue, course.topics, mastery]);

  /** Every page a tap can flag; "Select all" picks these (owner, 2026-11-08). */
  const tappable = useMemo(() => [...pageInfo].filter(([, info]) => !info.why).map(([n]) => n), [pageInfo]);
  const allSelected = tappable.length > 0 && tappable.every((n) => selected.includes(n));
  const toggle = (n: number) => {
    setDone(false);
    setSaveError(null);
    setSelected((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n].sort((a, b) => a - b)));
  };
  const flag = async () => {
    if (savingRef.current) return;
    const selection = selected.map((page) => ({ page, objectiveIds: pageInfo.get(page)?.ids ?? [] }));
    const signature = JSON.stringify([course.id, material.id, selected]);
    if (submission.current?.signature !== signature) submission.current = { signature, id: crypto.randomUUID(), selection };
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setDone(false);
    try {
      await flagSlides(course.id, material.id, submission.current.selection, submission.current.id);
      submission.current = null;
      setSelected([]);
      setDone(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Couldn't save these weak spots. Try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div key="overlay" className="fixed inset-0 z-50 flex items-center justify-center bg-prussian/70 p-6" variants={overlayFade} initial="hidden" animate="show" exit="exit" onClick={onClose}>
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="hard-slides-title"
            variants={popIn}
            initial="hidden"
            animate="show"
            exit="exit"
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] w-[900px] max-w-full flex-col gap-[16px] rounded-[32px] bg-parchment px-[32px] pb-[24px] pt-[28px] lip-8 lip-alice"
            data-part="hard-slides-modal"
          >
            <RoundButton size={44} label="Close" onClick={onClose} className="absolute right-[24px] top-[24px]">
              <IconClose size={20} />
            </RoundButton>
            <div className="flex flex-col gap-[4px] pr-[48px]">
              <h2 id="hard-slides-title" className="text-[26px] font-bold text-prussian">
                Which slides were hard?
              </h2>
              <p className="text-[14px] font-medium text-wisteria-deep">{material.filename}: tap the ones you struggled with, and Orca will practise what they teach.</p>
            </div>
            {pages.error && (
              <p role="alert" className="text-[14px] font-semibold text-bad-text">
                {pages.error}
              </p>
            )}
            {saveError && <p role="alert" className="text-[14px] font-semibold text-bad-text">{saveError}</p>}
            {done && (
              <p role="status" className="text-[14px] font-semibold text-good-deep" data-part="slides-flagged">
                Orca will practise these with you.
              </p>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className={cn("grid gap-[12px]", pages.lines ? "grid-cols-1" : "grid-cols-5")}>
                {Array.from({ length: pages.count }, (_, i) => i + 1).map((n) => {
                  const info = pageInfo.get(n);
                  const on = selected.includes(n);
                  const line = pages.lines?.find((l) => l.n === n);
                  return (
                    <button
                      key={n}
                      type="button"
                      disabled={saving || !!info?.why}
                      title={info?.why ?? undefined}
                      aria-pressed={on}
                      onClick={() => toggle(n)}
                      data-part="slide-tile"
                      data-page={n}
                      className={cn(
                        "pressable flex min-w-0 flex-col gap-[6px] rounded-[14px] border-2 p-[8px] text-left",
                        on ? "border-wisteria-deep bg-periwinkle" : "border-alice-deep bg-alice",
                        info?.why && "cursor-not-allowed opacity-50",
                      )}
                    >
                      {pages.thumbs?.get(n) && (
                        // eslint-disable-next-line @next/next/no-img-element -- a signed Storage URL, already small
                        <img src={pages.thumbs.get(n)} alt="" className="block h-auto w-full rounded-[8px] bg-alice" data-part="slide-preview" />
                      )}
                      {pages.doc && <Thumb doc={pages.doc} n={n} />}
                      {line ? (
                        <span className="flex flex-col">
                          <span className="text-[15px] font-bold text-prussian">
                            {n}. {line.title}
                          </span>
                          {line.line && <span className="text-[13px] text-prussian/70">{line.line}</span>}
                        </span>
                      ) : (
                        <span className="text-[13px] font-bold text-prussian">Slide {n}</span>
                      )}
                      {info?.why && <span className="text-[12px] text-prussian/70">{info.why}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center justify-between gap-[12px]">
              <Button size="sm" variant="ghost" onClick={() => { setDone(false); setSaveError(null); setSelected(allSelected ? [] : tappable); }} disabled={saving || tappable.length === 0} data-part="select-all-slides">
                {allSelected ? "Clear" : "Select all"}
              </Button>
              <Button size="sm" onClick={() => void flag()} disabled={saving || selected.length === 0} data-part="flag-slides">
                {saving ? "Saving…" : selected.length === 0 ? "Flag slides" : `Flag ${selected.length} slide${selected.length === 1 ? "" : "s"}`}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
