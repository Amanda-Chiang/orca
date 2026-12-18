# Backend roadmap

How Orca gets a real backend. Decided 2026-10-04: build the backend in this repo, using Orca's own
learner model (`docs/MASTERY-PLAN.md`), and port the parts of `ai-native-learning-platform` that fit
(`docs/BACKEND-NOTES.md` maps them). The platform repo is a reference, not a dependency.

Each phase gets its own plan in `docs/superpowers/plans/` when it starts (Phases 1–4 have one;
larger features since have their own plans and specs there too).
Open questions live in `docs/TO-DISCUSS.md`.

## Staged uploads (implemented behind an opt-in flag)

See [UPLOAD-PIPELINE.md](UPLOAD-PIPELINE.md) for execution and rollout. Preparation overlaps across
files; extraction/reconciliation holds one course lane; question writing releases that lane.
Conditional revision checks protect stale snapshots without replacing semantic reconciliation.

New persistence is intentionally operational: manifest/session rows preserve selection order and
Canvas continuation identity before bytes arrive; task rows own fenced leases and act as the
outbox; checkpoints and response caches preserve paid work across retries; warm-up rows prevent
per-file duplication; flag intents bridge structure and evidence commits; objective/flavor claims
coordinate uploads with top-ups/dives; call/page reservations protect shared budgets. Question
goals live in task checkpoints rather than a second queue. Internal child tables inherit ownership
through task/course FKs and have no browser grants. These records do not change learner evidence
or mastery. Retention and explicit cutover/rollback constraints are documented with the operator
commands. Default processing remains legacy until activation.

## Decisions

**Course structure**
- **Unit of mastery is the objective** ("can do X"): course → topic → objective → questions.
  Objectives are course data, created once per course (at upload) and never regenerated. Concepts
  from extraction are tags on objectives, used for duplicate detection and grounding, not shown
  as the unit students see.
- **Ids are random and permanent; nothing is deleted.** Topics, objectives and questions get a
  random UUID when created, never derived from text, position or filename: every answer points at its
  question by id, and the mastery fold uses that id to find the question's current objective and
  to count distinct questions. Questions and objectives are archived or merged, never deleted,
  so no answer outlives what it answered. An archived (rejected) objective stays so it can be
  restored, so the mastery fold can skip its answers explicitly, and so duplicate detection
  drops it when a later upload proposes it again. A merged one keeps a pointer to the survivor
  (`mergedInto`), so an exact match on its name stands for the survivor. Duplicate detection is
  separate from identity: a normalised prompt (`promptKey`) for questions, names then reconciliation for
  objectives, and it checks archived and merged ones too. Where a question came from is a field
  (`materialId`), not part of its id.
- **Every topic and objective has a weight**, starting at a neutral 1.0. Claude records signals
  (coverage, material type, explicit emphasis, what builds on what); code turns them into weights
  with a fixed formula (Phase 2).
- **Relations between topics** (used-in, has-a-kind, alternative-to, related; between objectives
  until 2026-10-06, see Phase 2 below) are extracted with uploads and by the link step, because
  weights need "how many topics this is used in". Relation mastery comes later (Phase 5).
- **Nothing ships seeded.** Every course is created by the student and filled from uploads: no
  built-in courses, due items, calendar events, materials or streak. (Phase 1 kept ALD as a
  labelled sample; it was removed after Phase 1.)

**Learner state**
- **Derived, never written.** Every graded answer appends an evidence event; objective state,
  topic progress, island level, the due list and the streak are computed from the events and the
  clock. An answer counts toward its question's current objective, so merging or re-tagging
  questions re-files past answers.
- **Mastery is a decision, not an average:** 3 credited answers on 3 different questions, on at
  least 2 days, last two correct, no open mix-up, and at least 2 of the credit from graded (not
  self-marked) answers. The bar is the same for every objective: weights
  change priority (what gets practiced first), never what counts as mastered. Spacing after that is **FSRS** (`ts-fsrs`,
  Anki's scheduler): fed every answer from the first, 90% target recall, intervals capped at 60
  days; retired at 60-day stability with 3 passed checks. Details: `docs/MASTERY-PLAN.md` §2.5.
- **A check coming due means fading.** When a mastered objective's spaced check comes due (or is
  missed), it's `fading` and stops counting as mastered until answered correctly again. States
  table: `docs/MASTERY-PLAN.md` §2.3.
- **Self-reported confusion un-masters.** A homework reflection like "I didn't understand K-map
  grouping" is matched to objectives (the student confirms uncertain matches) and recorded as a
  confusion event, which resets a mastered objective all the way to learning. Claims of
  understanding never raise mastery.
- **Computed by folding.** The mastery rule is a step function, `applyAnswer(state, answer)`, plus
  `stateAt(state, now)`. On-device it replays the log; in Supabase the state is a stored snapshot
  updated with each answer (event sourcing with snapshots), rebuilt only when rules change or
  questions are re-filed.
- **Topics are not gates.** Every topic is playable; the trail shows progress, not locks.
- **Islands show mastery.** Four fixed looks by the share of weak points (objectives in rotation)
  mastered, since 2026-11-05 (thresholds provisional, see TO-DISCUSS).

**Practice**
- **Questions are generated ahead, sessions are assembled at start.** Each objective gets 2
  questions at upload and 2 more after a session while it's still being learned and has fewer than
  2 unseen (changed 2026-10-18 from a stock of about 6; Phase 3 below). Pressing start
  assembles the session instantly from that stock: spread across the highest-priority objectives,
  unseen questions first, at least one mechanism question, sized to the course's quick-review
  time budget with per-type time estimates (default 10 minutes). Never a placeholder question.
- **Deep review follows each course's own cadence** from its configuration. Its question mix
  follows the student's Notes for Orca where they speak to it (e.g. exam-length problems like the
  past exams); the material-type sliders were removed 2026-10-25.
- **No in-app AI chat.** The tutor-agent pieces of the platform are not ported. The MCP connector
  (Phase 7, first version 2026-11-04) lets the student's own Claude ask Orca's questions and record
  the answers it grades (as self-marked); logging study activity as a priority signal is still to do.
- **Priority omits the "current topic" boost and the distance discount** until discussed.
- **One server model for every call:** OpenAI (`gpt-6.1-sol` by default) or Anthropic
  (`claude-opus-5-5`), picked in `src/lib/model-config.ts` (2026-10-06). Settings → Your AI (a
  student's own key) is hidden; whether to bring it back is open in `docs/TO-DISCUSS.md`.

**Infrastructure**
- **Files go in object storage** (Supabase Storage, private bucket, per-student folders, signed
  uploads straight from the browser), never on the app server or in database rows.
- **Day boundaries are the student's local days**, on the device and on the server.
- **No silent placeholders anywhere.** Missing data is an explicit empty or error state.

## Process

- Plan and build each phase with the superpowers skills: `superpowers:brainstorming` when a phase
  still has open design questions, then `superpowers:writing-plans`, then
  `superpowers:subagent-driven-development`.
- Not Spec Kit. The platform ran both flows side by side; one is enough here.
- Ported from the platform in Phase 1: its engineering invariants (into `CLAUDE.md`), its
  `learner-graph` and `assessment-pipeline` skills (rewritten for objectives and Claude as
  `.claude/skills/learner-evidence` and `.claude/skills/assessment`), and its typecheck-on-edit hook. Not ported: `concept-atlas` and Spec Kit skills. The Trigger.dev skills
  come over only if Phase 4 picks Trigger.dev.

## Phases

### Phase 1 — Mastery core, on-device ✅
Plan: `docs/superpowers/plans/2026-10-04-orca-phase1-mastery-core.md`.
Remove the AI chat. Test runners (`node:test` units, Playwright browser walkthrough). Built-in ALD questions tagged with objectives, ALD kept as a
labelled sample course, fabricated seed data removed. Evidence log in the store; the mastery rule
as a step function; topic progress, island level, due list and streak derived.
The quiz writes evidence; the trail and islands read derived state. Still localStorage.

### Phase 2 — Uploads create the course structure, on-device ✅
Plan: `docs/superpowers/plans/2026-10-05-orca-phase2-uploads.md`. Built 2026-10-05: the pipeline
in `src/lib/pipeline/` (extract → match duplicates → generate → check), `/api/pipeline/[step]`,
the review screen, the per-course objective list, homework reflection with confusion events, and
`npm run score:extraction`. Not yet done: the evaluation has not been run against the real decks
(it needs `ANTHROPIC_API_KEY`), so no baseline is recorded and the weight constants are untuned.
Decisions made while building it (also in the plan): topics get random ids too; questions are
checked in batches per topic (one blind-solve call, one ambiguity call, one agreement call per
batch of up to 30) rather than one call per question; "Syllabus" is a material type; a "skipped"
emphasis gives weight 0, unclamped; an objective merge across topics moves the loser's questions
(undoable), a topic merge isn't undoable; homework and exam coverage counts as coverage weighted
by its slider (no separate "tested" field).

Real uploads become the way courses get content, testable before accounts exist. Runs through the
current on-device path (pdf.js in the browser → model route → store) and saves in the browser;
Phase 4 moves it server-side.

For each upload:
1. **Extraction** (Claude) reads the material together with the course's existing topics,
   objectives, and proposes new topics, new objectives, which existing objectives the
   material covers, relations between topics, and weight signals. It may use general knowledge
   of the subject. Relations link topics, not objectives (owner, 2026-10-06), and are the Concept
   Atlas's edges: used-in, has-a-kind, alternative-to, and related (an unlabelled edge). The same
   extraction call proposes them between the new and existing topics, and a focused link step
   (`src/lib/pipeline/link.ts`: topic names and summaries only, general knowledge allowed) then
   checks every pair involving a new topic, since extraction alone missed obvious links. "Find
   connections" on the Atlas (`POST /api/relink`) runs the link step over the whole course. A
   topic's node grows with the topics it's used in (`topicUses`), and so do its objectives' weights.
   *Stricter links (owner, 2026-10-17):* both calls share `LINK_RULES` in `prompts.ts`: be precise,
   not thorough; "used-in" means a prerequisite (not motivation or a choice it informs); "related"
   only when one topic fixes or works around a limitation of the other, or the subject deliberately
   contrasts them ("commonly confused" is a student's state, not the material's, so it isn't a
   link). Every link carries one specific sentence, `relations.reason`, shown when the student
   hovers the link on the Atlas; a link without one is dropped. "used-in" and "has-a-kind" never
   form a loop: a link that would close one is dropped with why in the run (`closesLoop`,
   `src/lib/course/links.ts`), not relabelled; the Atlas layout still copes with a loop in older
   data. No cap on links per topic: a cap would drop true links and make the map lie. "Find
   connections" also gives old links (made before reasons) their reason when the model returns them.
   *Handwritten and scanned pages (owner, 2026-10-18):* a PDF page whose text layer is a notes app's
   rough recognition, or missing, is read from its image by the server's model (`transcribe` step:
   pages rendered whole, 4 a call, at the start of the upload job; the clean text replaces the page's;
   drawn by pdf.js + @napi-rs/canvas until 2026-11-29, by PDFium + sharp since, see the dependency note). Plan: `docs/superpowers/plans/2026-10-18-handwritten-notes.md`.
   Typed slides that draw a figure (detected from pdf.js's drawing operations, no model) keep their
   exact text and get the `describe` step's description of the figure appended ("[Figures: …]").
   *Question feedback (owner, 2026-10-18):* thumbs up / down on each question (`question_feedback`,
   one per student per question, an optional reason on a down). A thumbs-down question is never asked
   again for that student and counts as used for top-ups and dives (so it's replaced); a thumbs down
   before answering skips it (nothing recorded) and the session brings in another for the same
   objective. Ratings never touch evidence or mastery. Owner-only under RLS; Orca reads across
   students with the secret key (SQL in docs/SETUP-HOSTED.md §7). Plan: `docs/superpowers/plans/2026-10-18-question-feedback.md`.
   A thumbs down opens a popup with the reasons and an optional note (300 characters). Every
   question-writing call (upload, top-up, dive) gets the course's recent thumbs-downs (question,
   reason, note) as a `student_feedback` data block: up to 6 on its own objectives, 4 from the rest
   (`src/lib/pipeline/flagged.ts`); a note that screens as an instruction to an AI is dropped.
   *Resumable sessions (owner, 2026-10-19):* a quick review or dive saves its progress after every
   question (`session_progress`: the questions, position, score and misses so far); reopening it
   within a day asks "Pick up where you left off?". Resume keeps the session id, so it's recorded as
   one session. Plan: `docs/superpowers/plans/2026-10-19-resume-sessions.md`.
   *Answering and grading (owner, 2026-10-20):* "Don't know" beside Check records a wrong answer
   graded `self` (no credit, back to learning, never a mix-up) and shows the solution. Multiple-choice
   options are shuffled each time a question is shown (the key remapped; "all/none of the above"
   stays last), since generated keys leaned to A. Prose grading uses the server's model unless
   `ORCA_GRADE_MODEL` names another; it marks understanding, not wording, never asks the student to
   restate the question's givens or a detail beyond the question, and rubrics require only what the
   material teaches. Feedback is asked for under 300 characters and shown whole if longer (OpenAI's
   strict format can't enforce a length, so limits go in each field's description).
   *Sidebar quick-review count (owner, 2026-10-25):* the card reads "Covers N objectives", where N
   is how many due objectives the course's time budget fits, planned exactly as the session plans
   it (`src/lib/askable.ts`, `assembleQuickReview`). The full due count isn't shown: it counted every
   unseen objective and overstated what one session covers. The "Dive in" card has no detail line.
   Two topics get at most one link, the most specific kind (has-a-kind, used-in, alternative-to,
   related): a pair the course already links is skipped, a more specific kind replaces one made
   earlier in the same upload, and the Atlas draws one edge per pair for older data that has two.
2. **Duplicate detection**, cheapest first: normalised names match exactly (a merged-away name
   stands for its survivor); the
   prompt is told to reuse existing ids; reconciliation (one Claude call per still-new item, against
   the closest existing ones with full descriptions) answers `same | new | uncertain`. Topics and
   objectives have no aliases (dropped 2026-10-25).
3. **Review:** the student confirms new topics; `uncertain` matches are highlighted. Nothing waits
   on review to be practiced (confirmation rule below).
4. **Questions** are generated per objective (2 at upload since 2026-10-18; about 6 before). They used to be checked by a
   second model (blind solve, ambiguity, rubric agreement); the owner dropped those checks on
   2026-10-06 for speed and cost. Code still refuses rule-breaking output (untrusted-text rules,
   anchors to slides that don't exist, wrong objective, bad structure). Deep reviews write their own
   harder questions when they start (`POST /api/deep-review`), marked `deep` and asked only there;
   the material-type sliders no longer shape a deep review's mix.

Rules:
- **Every objective belongs to the course whose material was uploaded**, and records the upload
  and extraction run that created it, even when it has no source anchor. No cross-course list.
- **Inferred objectives are allowed, flagged.** One from general knowledge rather than the material
  is `origin: "inferred"` and its questions carry no anchor, so they never claim to be
  course-specific. Material-backed ones are `"material"` with anchors; built-in ones `"authored"`.
- **Confirmation follows the platform's model.** Status `proposed | confirmed | archived`. An
  objective under a confirmed topic auto-confirms unless reconciliation said `uncertain`; inferred
  objectives follow the same rule. `proposed` objectives are quizzable everywhere with an
  "unreviewed" tag; `archived` ones never get questions or appear anywhere.
- **Material type limits what an upload creates.** Lectures and syllabi create topics and
  objectives. Homework and exams mostly attach to existing objectives (adding coverage, "tested"
  marks and practice-style questions) and create a new objective only when it's clearly new.
- **Weights:** see "Weight signals and formula" below.
- **Homework reflection:** the "reflect" note is matched to objectives; uncertain matches are
  shown to the student to confirm; each match records a confusion event (resets mastery to
  learning; raises priority if not yet mastered).
- **Objective list per course:** every objective with its origin, review status, weight and
  mastery state, with reject and merge actions. This is where an inferred objective the course
  never covers gets rejected.
- **Evaluation:** upload the real ALD decks (`docs/samples/ald/`) and score the extracted
  objectives and questions against Sophia's authored set (objectives in `docs/OBJECTIVES-ALD.md`;
  the 69 authored questions are in git history at `src/lib/content/ald.ts`, last present in
  commit 89e042b), following the platform's scoring harness (`scripts/score-extraction.ts`).

#### Weight signals and formula
Claude reports facts; code computes weights. Per objective and per upload, extraction records:
- **Coverage:** distinct places that genuinely teach or use the objective (a slide or section on
  it, a worked example, a homework or exam problem that requires it), each with an anchor. A
  passing mention of the term doesn't count.
- **Material type** of the upload (recorded; since 2026-10-25 it no longer scales a place).
- **Explicit emphasis**, only when the material states it ("this will be on the exam" → tested;
  "you won't be tested on this" → skipped), quoting the text, or the student's Notes for Orca say
  so, quoting the note.
- **Builds on:** "B requires A" only when the material shows A being used to do B.
- Inferred objectives have no coverage and stay at 1.0 unless explicitly emphasised.

Weight = 1.0 × coverage factor (coverage summed across uploads, every place worth 1, on a
diminishing-returns curve) × builds-on factor (how many objectives build
on it) × emphasis (×1.5 tested, ×0 skipped), clamped to 0.5–2 and recomputed when an upload adds
signals. A topic's weight is the mean of its objectives'. Constants (provisional, in
`src/lib/course/weights.ts` `WEIGHT_RULES`): every place is worth 1 (the material-type sliders
were removed 2026-10-25); coverage factor = 0.75 + 0.75 × (1 − e^(−s/1.5)); builds-on factor = 1 + 0.1 × min(n, 5);
"skipped" is 0 and not clamped.

Carry-overs from the Phase 1 review, both resolved before Phase 2 by the "ids are random and
permanent" decision: extracted questions get UUIDs plus `materialId`, and imports skip prompts the
course already has (`promptKey`), so re-uploading a file can't collide or double-count. There are
no orphaned answers to surface because nothing is deleted; Phase 2's reject and merge actions must
archive or set `mergedInto`, never remove.

### Phase 3 — Scheduling, on-device ✅
Plan: `docs/superpowers/plans/2026-10-05-orca-phase3-scheduling.md`. Built 2026-10-05 (branch `phase-3`, merged
into `backend-implementation`): priority with reason sentences (`src/lib/mastery/priority.ts`), the per-course agenda
(`agenda.ts`: ranked due list, quick- and deep-review cadence, poor-session review to-dos and
next-day re-quizzes), session assembly (`session.ts`), top-up after every finished session
(`src/lib/pipeline/topup.ts`, reusing the upload's write-and-check step), `/session/[slug]`, the
study page and sidebar to-do cards. Finished sessions are recorded (`results`, with `mode` and
`sessionId`), because "the last deep review" can't be derived from answers alone; uploads keep
their page text (`materialPages`) so questions can be topped up later, which is why the store
holds it (no new persistence layer). Deep review counts as a spaced check stretched 1.5× (`MASTERY_RULES.deepReviewStretch`, decided 2026-10-05). Not done: slide images in the review to-do (needs stored files,
Phase 4), exam proximity in priority (Phase 5). Never run against a real model yet.
- **Priority** (`docs/MASTERY-PLAN.md` §2.6 minus the parked terms), with objective weight as its
  importance term and confusion signals as a boost; a reason sentence per term.
- **Due list** extended from reviews to new and weak material, ranked by priority.
- **Quick-review sessions** assembled at start from the question stock: time budget from the
  course's quick-review duration, per-type time estimates (about 30 s multiple choice, 45 s exact
  answer, 90 s one sentence), spread across objectives, unseen first, at least one mechanism
  question. An objective with no unseen questions reuses its oldest-seen one, says so, and queues
  a top-up.
- **Top-up** after each session for objectives below 3 unseen questions. *Changed 2026-10-18
  (owner):* questions follow practice instead of a stock. *Changed again 2026-11-06 (weak points
  first):* an upload writes questions only for objectives marked in it; a flag writes them for its
  objectives (a flag top-up). An upload writes 2 per objective (one that
  does the skill, one "why or how" where there is one), so it finishes sooner and objectives never
  studied cost nothing more; after a session, objectives still being learned (not mastered or
  retired) get 2 more once they have fewer than 2 unseen (`TOP_UP_RULES`). Dive In still writes its
  own. No wait screen for a top-up in progress: a quick review leaves out what was practised today
  and dives write their own questions, so a session can't run into an unfinished top-up.
- **Deep review** due per course from its configured cadence (next due one cadence after the last
  completed one; stays due if missed), with its question mix shaped by the Notes for Orca.
  At its start the student picks how many minutes (the Settings length is the suggestion) and
  sees what that covers; every objective gets one question, highest priority first, before any
  gets a second. The end card offers another deep review (decided 2026-10-05).
- **Poor-quiz loop:** a Review to-do with the slide range and missed explanations, and a re-quiz
  the next day. *Removed 2026-10-10 (owner's decision):* missed objectives join the course's normal
  quick-review queue instead, and anything practiced today waits until the next quick review (never
  the same day). The study page and the `requiz` session are gone; old `requiz` evidence and results
  still load.

### Phase 4 — Supabase ✅ (live)
Plan: `docs/superpowers/plans/2026-10-05-orca-phase4-supabase.md` (approved 2026-10-05; Tasks 1–9
built on branch `phase-4` by 2026-10-06, every check green against the local stack). Live since
2026-10-12 on Vercel (now https://orca.us.com) with hosted Supabase project
`fbbimuspcsytjhbqlzzc` (production moved to `orsowfuojejxhyukqihy` on 2026-12-16), jobs inline (`ORCA_JOBS=inline`; the Deploy workflow can deploy the
Trigger.dev tasks since 2026-11-04, but its secrets aren't set yet), OpenAI as the model. Not
recorded as done (as of 2026-11-04): Task 10's scripted live checks (`check:isolation` against the
production project), custom SMTP for emails, the dead-run cron (no `vercel.json` yet: it waits on
the plan; `docs/SETUP-HOSTED.md` §5).
- Auth screens in Orca's style; `proxy.ts` session refresh (Next 16's name for middleware).
  Email + password through Supabase Auth (email confirmation, password reset, custom SMTP before
  real students); Google sign-in later as a second provider (decided 2026-10-05).
- Tables for everything above, `owner_id = auth.uid()` RLS on every table. Start from the
  platform's migrations (0001/0003/0004/0012/0015/0016/0017) and policies; its `artifacts` bugs
  (no student UPDATE policy; `status` excluded from the column grant) are the checklist. The
  source-anchor check constraint becomes "at least one unless inferred".
- **Files in Supabase Storage**: private bucket, signed uploads from the browser, filename
  sanitising (ported). Since 2026-10-18: stored at `<owner>/<material id>`, 50 MB limit since 2026-11-07, was 30 (uploads
  over it are refused before sending), PDFs and .pptx decks. A file the course already has (same SHA-256) is answered
  "already has this file" with **Upload again** (owner, 2026-11-07): the copy is a second material,
  read and built like any upload (migration `20261107110000` made the hash index non-unique).
- **Snapshots:** an `objective_state` row per objective holding the accumulator, updated in the
  same transaction as each evidence insert, with a rules version. A rules change marks every
  snapshot stale (rebuilt lazily on read); a merge or re-tag marks only the objectives involved.
  Reads never replay the log otherwise.
- The student's **timezone** on their profile, used for every day boundary.
- Model calls on the server use Orca's key only (decided 2026-10-05); student keys later, if kept.
- The extraction pipeline moves server-side, as **Trigger.dev** tasks (decided 2026-10-05):
  uploads and top-ups outlive Vercel's function limits once textbooks arrive, and Trigger.dev
  gives durable, retried, observable jobs with live progress to the browser, without running our
  own queue or worker.
- **Material storage** (decided 2026-10-05): the original file in Supabase Storage is the source
  of truth; on upload a task reads it once into a `material_pages` table (one row per page or
  slide: number, text, later a rendered image and section heading), keyed by a content hash so a
  re-upload is recognised. Model calls get only the pages they need, found through the anchors
  objectives already record. No third-party document or search service: the data is small and
  relational; pgvector inside Supabase if textbooks ever need search. Browser storage of page
  text (`materialPages`, Phase 3 stopgap) is removed.
- Swap the store's persistence behind `useOrca()` so screens don't change.
- localStorage data is not imported at first sign-in: accounts start fresh (decided 2026-10-05).
- Carry-overs from Phase 1: `localDayKey` uses the host's timezone, so server-side folding must
  pass the student's; stored accumulators need a rules version so a rule change (e.g. a new field
  like `checkDueAt`) rebuilds them; old `orca:v3`/`orca:v4` localStorage keys can be removed.
- Verify live: push migrations, prove RLS with two users, run a real upload.
- **Dependencies added** (plan decision 14): `@supabase/supabase-js` (the database, Auth and
  Storage client; the routes write evidence with it) and `@supabase/ssr` (reads the session from
  Next's cookies on the server). They came in with Task 3 rather than Task 4 because
  `/api/evidence` and `/api/state` must know who is signed in and write with the service role;
  nothing in the project already talks to Supabase. `supabase` (CLI) is a dev dependency since
  Task 1.
  `@trigger.dev/sdk` (Task 7a): the jobs run as Trigger.dev tasks in production (decided above:
  durable, observable, outlive Vercel's function limits) and nothing in the project already
  queues work. The tasks (`src/trigger/jobs.ts`) only call the jobs; locally and in tests
  `ORCA_JOBS=inline` runs the same jobs inside the route, so the SDK is used only to define and
  enqueue tasks. Production still runs them inline (2026-11-04; `docs/SETUP-HOSTED.md` §2).
  `pdfjs-dist` (Task 6; it was the browser's PDF reader since Phase 2) now also runs on the server,
  on a worker thread, to read uploads into `material_pages`: the same library, no new one.
  `@hyzyla/pdfium` and `sharp` (2026-11-29, PRs #107–#109): whole pages for the `transcribe` and
  `describe` steps and the slide previews are drawn with PDFium (Google's PDF renderer, WebAssembly,
  MIT wrapper) and encoded with sharp (Apache-2.0; already installed as Next's optional dependency,
  now declared). pdf.js couldn't do it within the 0.5 GB Trigger.dev workers: a notes-app page of pen
  strokes took about 230 MB, and whole handwritten files 450–600 MB, so uploads were killed out of
  memory; PDFium draws the same images in about 170 MB per file. MuPDF was rejected for its AGPL
  licence; decoding JPEGs smaller with sharp alone wouldn't have helped, since the files that
  crashed were vector strokes, not scans. Question figures stay on pdf.js (they need its text
  positions to paint sentences over).
- **Built (local only, nothing hosted):** the local stack; the schema with owner-only RLS, Storage
  and `save_structure`; `objective_state` snapshots with `record_evidence` and stale marks;
  `POST /api/evidence`, `GET /api/state`; auth; the store on Supabase; uploads into Storage read
  into `material_pages`; the pipeline as server jobs (inline locally; Trigger.dev tasks written,
  never run); grading behind sign-in; the cost guard; the injection defences; CI with the stack.
- **Cost guard (decision 10, built 2026-10-06):** `model_usage` (every call's tokens and cost, from
  `src/lib/pricing.ts`), `rate_limits` with `hit_rate_limit` (fixed windows counted in Postgres: no
  other service), daily budgets per student (300 pages of uploads, 2,000,000 tokens, the student's
  day) and `ORCA_DAILY_BUDGET_USD` for everyone, checked when a job claims its run (`waiting` with
  why, resumed by `resumeNext` when the student's jobs finish, when they start one while nothing of
  theirs runs, and hourly on Trigger.dev), one job at a time per student (a unique index on running
  runs; dead runs judged from `started_at`; since 2026-10-26 a Dive In runs beside the queue, not
  behind an upload, because the student is waiting on it and it only adds questions), bounded calls (timeout, 2 retries of transient failures
  only, spend-limit answers never retried, a cut-off reply still metered). Both tables are
  service-role only. No new dependency: the SDK's own retries are off and `completeJson` retries
  itself. The whole-branch review (2026-10-06) fixed the page budget counting the running job twice
  and runs that could stay queued or waiting for ever (plan status block, Wave 3).
- **Injection defences (decision 13, built 2026-10-06):** `security_events` (service-role only; one
  row per finding, rated `strong` or `weak`, from a trigger on `pipeline_runs.security`, from the
  reflect route and one per flagged answer from the grader), `pipeline_runs.security`, and no model
  pre-screen (Watch). Only strong hits refuse generated text, warn or count against a student. Prompts send untrusted text as
  JSON data blocks; outputs are validated and refused, never repaired. The prompt format changed on
  every step, so `score:extraction` must be rerun with a key before anything is tuned.
- **Also recorded:** `pipeline_runs.objective_ids` (a top-up's request, so a queued run can start
  later); upload cleanup (`src/lib/material/cleanup.ts`, `npm run cleanup:uploads`, a daily
  Trigger.dev schedule) removing abandoned uploads and old failed reads; PDFs parsed on a worker
  thread so the read budget is real; emailed links from `SITE_URL`; token-hash links accepted by the
  callback. Dependencies: none added in Tasks 7b–9 (`worker_threads` and `Intl` are Node's).

### Since Phase 4 (owner's decisions; the 2026-10-18 to 10-25 ones are under Uploads above)

**Adaptive learning progress (2026-12-13, owner; `docs/ADAPTIVE-PROGRESS.md`).** New evidence no longer meets a fixed
bar: assessments (from the chat AI, the app's grader in the same grading call, or the choice/exact rule) set progress and
mastery. Two tables were added, both service-role only: `assessment_receipts` (one row per accepted assessment key, so a
retry returns the original result: idempotency can't be derived from the append-only log alone once later evidence moves
the state) and `grade_assessments` (the grader's judgment between `POST /api/grade` and `POST /api/evidence`, so the
browser never carries an assessment; single use, cleared after 24 hours).
Exams have their own table (`exams`: course, title, date, optional `topic_ids`), edited from the
course page and shown on the calendar; hand-added exam calendar entries moved into it. Dives (deep
review) write their questions when they start, course-wide or for one topic. Course review settings
are overrides of account defaults kept on the profile (null inherits). Relations are
between topics (see Uploads above). No new dependency or persistence layer was added for any of it.

2026-10-25 (Amanda): extraction's text has no length limit and its topics and objectives no count
limit (they were 60–400 characters, 8 topics, 40 objectives). The schema let a topic summary run to
400 characters while the validator refused it past 240, and a refused topic took all its objectives
with it ("its topic was rejected"). Validators still refuse URLs, HTML, links and instruction-like
text, never length. The extract step may write 32,000 tokens (was 16,000). Uploads queued together
now start oldest first even when their requests race, so a later file maps onto the earlier one's
topics. Extraction's prompt drops its "2 to 6 topics per lecture" and "3 to 8 objectives per topic": it says
what a topic and an objective are, that a course rarely has more than about 200 topics (scale, not a
limit), gives topics at the right grain for a few kinds of course, and asks it to cover every section
that teaches something. The course-size caps on step inputs (200 topics, 1,000 objectives, 400 for a
reflection or a dive) are gone. A Dive In is as long as the student picks (no 80-minute or
4-per-objective cap); questions are written in rounds of at most 8 per call (16 for quick-review
questions), each round told what the last wrote. Uploads are mapped through a course index (spec: `docs/superpowers/specs/2026-10-25-course-index-design.md`):
part by part, each part against the course's table of contents, then one topic's objectives at a
time; `topics.source` lists every file and page range a topic is taught on, and questions are
written from each objective's own pages. The 180,000-character cut on the material is gone.
Pages have no character limit any more (they were cut at 20,000 when read and refused past
6,000 by the extract, generate and describe steps), nor do transcribed pages. Other limits stay until
reviewed.

2026-10-25 (Amanda, plan `docs/superpowers/plans/2026-10-25-notes-for-orca.md`): **Notes for Orca
replace the material-type weight sliders.** Students know their professor ("the exam will be very
similar to past exams", "no proofs, only applications"), so they write it down: once for every class
(Settings, `profiles.orca_notes`) and once per class (the course's settings, `courses.orca_notes`),
1,000 characters each. The writing steps (map, objectives, generate, deep, so uploads, top-ups and
dives) get both as a `student_notes` data block; a fixed system-prompt paragraph per step says what
notes may shape there (topic naming; which skills and their wording, plus emphasis tested/skipped
quoting the note; the question mix, style and difficulty; a dive's problems), that many notes are
about other steps and are ignored there, and that they never change the task, the output format,
the rules, what counts as correct or the material's facts. The grader never sees them (a note can't
lower the bar), nor do link, reconcile, reflect, transcribe and describe. Defences: saved only
through `PUT /api/account-notes` and `PUT /api/course-settings`, which sanitise and screen them and
refuse a strong injection hit with the quoted span (logged as `security_events` kind `orca_notes`);
jobs screen them again when they load them, so a note written straight through RLS is held to the
same rules. The slider columns (`profiles.default_weights`, `courses.weights`) are dropped; every
covering place now counts 1.

**Questions filed by objective (2026-10-26).** A question's topic is its objective's current topic,
following objective and topic merges, and an objective's topic follows topic merges; both are
worked out when a course loads (`fileQuestions`, `withCurrentTopics` in
`src/lib/mastery/catalogue.ts`: the browser, the server's fold and the jobs). Why: a job (a dive,
an upload, a top-up) writes rows from the structure it read when it started, so a merge the student
made meanwhile left questions and objectives under the old topic, and `objectivesForTopic` threw
for the whole course. Merges no longer move questions; they re-file the bank. Every question has
an objective (`questions.objective_id` not null; both hosted projects had none without one) and the
"unsorted" bucket is gone. `questions.topic_id` is still written but never read for filing;
dropping it is a follow-up (plan: `docs/superpowers/plans/2026-10-26-questions-by-objective.md`).

**Class times and review days (2026-10-27).** A course can say when it meets (weekday, start and
end; asked optionally on the new-course page, edited under "Class times" in its settings), stored
in `courses.schedule` with the student's own review weekdays (`quickDays`, `deepDays`). It's
course-only and never inherited from the account. The new "Twice a week" cadence joins Daily,
Weekly and "1 wk before exam". A "Twice a week" or "Weekly" quick review or dive falls on the day
before the week's first one or two classes (a once-a-week class: the day before and 3 days later),
or on the days the student picks in the course's settings. With class times, a daily quick review
becomes Twice a week (the course's own setting). It's due from that day until one is finished, so a missed one stays due.
Without class days or picks it rolls on from the last one finished (7 days, or 3 for twice a week).
The rule is `reviewWeekdays` (`src/lib/mastery/review-days.ts`), used by `courseAgenda`, so the
calendar follows. Meeting times are stored and shown but don't schedule anything yet.

**Uploads in bulk (2026-10-27).** An upload takes several files or a whole folder; three or more
is a bulk upload, whose dates hide behind "Add dates". Until 2026-11-08 a bulk upload (and a Canvas
import posted all at once) also asked "How far has the class got?" and held later files back as
`materials.upcoming` until "Mark covered"; the owner dropped it (2026-11-08: the distinction was
unnecessary), so every material counts as covered and the column is gone. Typed notes are
a material type. Pasted AI chats are kept whole and stored as ~12,000-character pages.

**Controlling uploads (2026-10-28).** A queued upload can be paused and resumed (run status
`paused`); a running one stopped ("Stopped by you"); a failed one retried from its saved file
(Try again, `POST /api/materials/:id/process`); and material removed from a course
(`DELETE /api/materials/:id`: its file, pages and calendar entry go, the row stays as `removed`,
and objectives and topics only it taught are archived with `archived_with_material`). Migrations
`20261031100000`–`20261031120000`.

**Weak points first (designed 2026-11-04, Plan A built 2026-11-05, Plans B and C 2026-11-06).** Only
objectives in rotation come due: a struggled flag (a homework reflection, "This is hard" on an
objective or a topic, a passage marked in handwritten notes, a tapped slide), an
answer short of fully right anywhere, or mastery reached before `MASTERY_RULES.rotationSince`.
Unflagged objectives are `unseen` ("Not flagged") or `verified` (answered right) and are never due;
a *check me* flag (`check-due`, from the connector's `flag_check`) asks one question. Islands, topic rows and
the course header count weak points mastered. With nothing due, "You're caught up" offers Practice
other topics (and Practice exam topics in an exam's week): dives over unflagged objectives. Flags are
`confusion` evidence with `flag_source` and `page` (migration `20261105090000`); `RULES_VERSION` 2.
Every live objective holds state with or without questions. Uploads write questions only for
objectives marked in them; any other flag starts a top-up for its objectives with none (one per
batch, `POST /api/top-up` without a session), and every top-up catches up flagged objectives still
without questions. Handwritten markers: Settings describes the student's marks
(`profiles.marker_notes`), the page reader tags marked passages and the objectives step names them
(checked by code). Tapped slides: "Which slides were hard?" on an upload card flags the whole topics
taught on each tapped page, every objective of each (owner, 2026-11-07). Spec: `docs/superpowers/specs/2026-11-04-weak-points-first-design.md`;
plans: `docs/superpowers/plans/2026-11-04-weak-points-plan-a.md`,
`docs/superpowers/plans/2026-11-05-weak-points-plans-b-c.md`. On `main` since 2026-11-05 (Plan A) and 2026-11-07 (B and C).

Math in questions (Amanda, 2026-11-08): the writing steps put math in LaTeX between `\( \)` or
`\[ \]` (`QUIZ_RUBRIC`); exact answers stay plain text, since they're compared with what the
student types. The quiz draws it with KaTeX (`src/components/ui/MathText.tsx`, prompt, options,
solution, key and result banner); question validation refuses math in what a question shows (not extraction text or source excerpts) that doesn't parse or uses a
command KaTeX would have to trust (`\href`, `\htmlClass`…), and the one `react/no-danger`
exception is KaTeX's own output. New dependency: `katex`, since nothing in the project rendered
math. Older questions stay plain text.

### Admin logs (2026-11-30, owner)

New persistence: `app_logs`, one row per warn or error line and per milestone, so a failure can be debugged from
the admin view (`/admin/logs`) instead of from stdout logs the app can't query. Server-only (service role, no
student policy), kept forever, one index `(user_id, at desc)`. Design: `docs/superpowers/specs/2026-11-30-admin-logs-design.md`.

### Connector chats and their changes (2026-12-13, owner)

New persistence: `connector_chats` and `connector_changes` (migrations `20261214090000`, `20261214090100`). A chat is
the unit of a recap ("what did this study session do?"), and MCP sessions don't identify one: Claude.ai shares one
session across a user's chats, and the route keeps none. So Orca hands out its own chat id (`course_state`), the
model sends it back on every call, and the chat row holds its course or Orca off. Rows a chat writes carry `chat_id`
(stamped by the database from the server's `x-orca-chat` header, set once), so the recap reads them back instead of
keeping a second record. `connector_changes` records the updates and deletes the server makes during a chat (tool,
request id, short fields before and after); it is a connector-only subset of the planned audit log
(`docs/superpowers/plans/2026-10-27-activity-logs-soft-delete.md`), which would cover the app's own edits too.

### Phase 5 — Relation mastery, exams, calendar (not started)
Already built ahead of it: the `exams` table, exams and scheduled reviews on the calendar. Not
built: everything below, and the exam review itself (the "Exam review" setting is stored, but no
session uses it).
Connection questions record evidence on a relation, which gets its own derived state (weak or
strong). (Relations are between topics since 2026-10-06, so the `implies` shielding below needs
rethinking: there is no objective-level `implies` any more.) `implies` shielding: a correct answer
on an objective counts as a partial review of the objectives it implies. A miss triggers one diagnostic question on what it builds on. Exam tier
(port `stage-boundaries.ts`): retired objectives in scope come back; retrieval → mixed → transfer.
Calendar shows deep reviews, exam blocks and material due dates.

### Phase 6 — Drills and exact checkers for ALD (not started)
Generators for the procedural objectives in `docs/OBJECTIVES-ALD.md`; Boolean answers checked by
truth-table equivalence.

### Phase 7 — MCP connector (first version built 2026-11-04)
Moved up after the owner's ALD midterm (a week of studying in a Claude chat that did everything Orca
does except remember): Claude teaches, Orca keeps score. `POST /api/mcp/<token>` is an MCP server
with `course_state`, `set_exam`, `questions_for` and `record_answer` (`src/lib/connector/mcp.ts`);
the token comes from Settings → Claude connector. Answers Claude grades are recorded as self-marked
(decision in `docs/TO-DISCUSS.md`). Still to do: OAuth instead of a secret URL, exam scope with a
source and confidence per entry (today an exam's `topic_ids`), a "study notes per class" field, and
the original activity signals (`log_study`) as priority.

### Canvas import (built 2026-11-04)
Onboarding without uploads: connect Canvas once, import a course, and its files, assignments,
exam dates and syllabus arrive through the normal upload pipeline (plan
`docs/superpowers/plans/2026-11-04-canvas-import.md`; assumptions in `docs/TO-DISCUSS.md`).

## Offered, not decided (2026-10-25)
Proposals an agent made that the owner hasn't accepted or refused; don't build them unasked.
- Store each student's answer text with its evidence, and bring a missed question back after ~3
  days (today a miss only puts the objective back in the quick-review queue).
- Two-stage upload: build topics and objectives first, write questions after the student reviews
  them.
- DAU/WAU: SQL in `docs/SETUP-HOSTED.md`, or Vercel Analytics. (Since planned in detail, not
  started: `docs/superpowers/plans/2026-10-27-activity-logs-soft-delete.md`.)
- Raise route `maxDuration` to 800 s on Vercel Pro. (Deploying the Trigger.dev tasks from CI was
  built 2026-11-04; it runs once its two secrets are set.)
- Pass the server's real error message through to failed uploads (today a generic one).
- CI: browser tests against `next build` + `next start` instead of `next dev`. (Gabarito is
  served from the repo since 2026-11-04: the Google Fonts fetch blocked two deploys in one day.)
- Courses map: the number beside each course counts its due sidebar cards (0–2); show the
  quick review's "Covers N", label it, or hide 0.
