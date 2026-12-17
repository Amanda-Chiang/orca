# Orca — study app (v1 web prototype)

> **2026-12-13: adaptive learning progress.** For new evidence (rules v8) assessments, not the fixed bar, set
> progress and mastery: [ADAPTIVE-PROGRESS.md](docs/ADAPTIVE-PROGRESS.md). Older mastery-rule notes below are v1.

Orca turns every college class into an "island" on a knowledge map. Inside an island is a
Duolingo-style trail of topics; topics run quizzes; the orca mascot nudges reviews on a cadence the
student configures per class. Tagline: "Mastery Made Easy."

Design source of truth: Figma file `Xt9CiD6SpdN0BPma1q2pzZ` ("Orca – Study App Mockups"), read
through the Figma MCP (pages: Style Guide, Header & Nav Assets, Screens, Concept Atlas).
Reference renders live in `docs/figma/` (`screens.png` = the 11 screens before the 2026-10-06
redesign, `styleguide.png`, and the traced SVG assets in `docs/figma/assets/`; `docs/figma/README.md`
lists what still needs exporting). Frames are 1194×834 below an 88 px top bar; v1 ships as a laptop
website.

## Reporting to the owner

Keep replies short. End each piece of work with a brief: **Done** (what changed, with file
links), **Next** (the next step), **Notes** (only explanations or decisions the owner needs).
A few bullets each; no restating the plan, no long background, no option surveys. Answer a
question directly first, then stop.

## Staged upload processing (opt-in 2026-11-10; on in production since 2026-11-29)

`ORCA_UPLOAD_PIPELINE=staged` routes uploads through parallel preparation → per-course ordered
structure → parallel coordinated questions. The code's default is still legacy; **production runs
staged since 2026-11-29** (the database gate `pipeline_control.enabled` on, and the flag set on
Vercel Production and Trigger.dev Prod). The three must agree: the 2026-11-25/29 mismatches stalled
queues (a staged worker skips legacy runs) or failed uploads ("Staged pipeline is not enabled",
"Legacy worker disabled after staged cutover"); a Vercel flag change needs a redeploy. Read `docs/UPLOAD-PIPELINE.md`
for the call path, durable-state rationale, test commands, explicit backfill/enable procedure and
rollback constraints before changing workers or enabling it. Core code is `src/lib/server/staged/`;
folder and Canvas ingestion share manifest ordering. Never send protocol-2 runs to legacy workers.
Tests use disposable schema-only databases (`test:uploads:db`, `test:uploads:integration`), not a
reset of the owner's local stack. No measured production speedup is implied.

## Start here (handoff, updated 2026-11-04)

**Who it's for.** A college student who wants to actually master their classes, not cram. They
create a course, upload its material (lecture decks, syllabus, homework, past exams), and Orca
turns it into topics and objectives ("can do X") with quiz questions, then tracks mastery per
objective from their answers and spaces reviews (FSRS) until each one sticks. The first test course
was Advanced Logic Design (ALD, Columbia ELEN; its decks are local-only, `docs/samples/README.md`); the owner now tests with their
own courses (Data Structures, Fundamentals of Computer Systems) on the hosted project.

**Where things stand.**
- **Branches (keep this straight).** Since 2026-11-08 each change gets its own branch off `main`,
  named for the change (e.g. `latex-support`), and reaches `main` by pull request after the merge
  gate below; merging into `main` is the deploy (Deploy, below). Never commit straight to `main`.
  `phase-4` was the shared working branch until then (PRs #1–#7 came from it); others may still push
  there, so never force-move it, and don't base new work on it (it carries unrelated commits).
  `backend-implementation` is the **production branch**: the Deploy workflow pushes it (nobody else
  does) and deploys it to Vercel (project `orca`,
  https://orca.us.com since 2026-11-10) with the
  Vercel CLI. Since 2026-11-22 the repository is `Amanda-Chiang/orca` and the Vercel project has no
  Git connection, so Vercel builds nothing by itself and there are no branch previews. **Commit as whoever is running you**
  (the machine's git config; never pass `-c user.name/user.email`). Vercel refuses to build a
  commit whose author email isn't on the owner's GitHub account, but it only checks the commit at
  the top of `backend-implementation`, and the Deploy workflow authors that merge commit as the
  owner itself (`.github/workflows/deploy.yml`), so teammates' commits below it never block a
  deploy.
- Phases 1–4 are built (mastery core, uploads build the course, scheduling and sessions, Supabase
  with auth, RLS, Storage, server jobs, cost guard, injection defences, CI). See
  `docs/BACKEND-ROADMAP.md` and the Phase 4 plan's status notes for what each contains.
- **Built on top of Phase 4 since (2026-10-06; product decisions by the owner, recorded in
  `docs/BACKEND-ROADMAP.md` and `docs/TO-DISCUSS.md`):**
  - Generated questions are **no longer checked by a second model** (no solve/ambiguity/agreement
    steps); only the code validators refuse bad output.
  - **Dive in** (deep review): its harder questions are **written when it starts**
    (`POST /api/deep-review`, the `deep` pipeline step), course-wide or for **one topic** (a
    topic's play button on the path, or its Atlas node, opens "Dive into [topic]" to pick a length).
    Deep questions are marked `deep` and only dives ask them.
  - **Topic links**: relations connect topics (used-in, has-a-kind, alternative-to, related). The
    map calls propose some, and the **link step** (`src/lib/pipeline/link.ts`) runs after each
    upload and from "Find connections" on the Atlas (`POST /api/relink`).
  - **Concept Atlas** is a topic graph (`src/lib/course/topic-graph.ts`, `src/components/atlas/`):
    foundations on top, nodes sized by how many topics they're used in, strength glyphs.
  - **Course settings are overrides**: a course's `review_config` is null to inherit the account
    default on the profile (Settings page), set to override (the course's settings page, the gear on
    its page).
  - **Notes for Orca** (2026-10-25, replacing the material-type weight sliders): free text, one for
    all classes (`profiles.orca_notes`, Settings) and one per class (`courses.orca_notes`, the
    course's settings), at most 1,000 characters. The writing steps (map, objectives, generate,
    deep) get both as a `student_notes` data block with rules scoped to the step
    (`src/lib/pipeline/prompts.ts` `notesRules`); the grader, link, reconcile, reflect, transcribe
    and describe steps never see them. Saved only through `PUT /api/account-notes` and
    `PUT /api/course-settings`, which refuse a strong injection hit (`src/lib/pipeline/notes.ts`,
    `src/lib/server/notes.ts`); jobs screen them again when they load them.
  - **Exams** have their own table (each course's exams, dates, optional topics), edited with
    "Edit Exams" on the course page; they show on the calendar and drive the exam cadences.
  - Homework reflection is a text box on the upload page; the calendar (2026-11-24, owner) has
    Week and Month views, colour = course (`src/lib/course/colors.ts`, shared with /progress) and
    shape = type (exam solid, homework outlined, quick review a dot, dive a ring), a day pop-up for
    "+n more", and a Filter pop-up by course and type combined (`src/lib/course/calendar-view.ts`;
    view and filter kept in the URL).
- **Since 2026-10-18** (details in `docs/BACKEND-ROADMAP.md` §2 and the plan docs): handwritten
  and scanned PDF pages read from their images, figures on typed slides described; thumbs up/down
  on questions (a thumbs down skips and replaces it, its note feeds question writing); unfinished
  sessions resume (`session_progress`); "Don't know" beside Check (a self-graded wrong answer, then
  the solution); multiple-choice options are shuffled per showing; the prose grader judges
  understanding against rubrics built only from what the material teaches. The sidebar's
  quick-review card reads "Covers N objectives": N is planned exactly as the session plans it
  (`src/lib/askable.ts` + `assembleQuickReview`), not the full due count.
- **Since 2026-10-26** (details under "What exists"): every question has an objective (the
  unsorted bucket is gone); several files or a folder per upload (every file counts as covered
  since 2026-11-08: the "how far has the class got?" question is gone); typed notes; class times and review days
  ("Twice a week"); Dive In runs beside an upload; queued uploads pause and resume, a running one
  stops, material can be removed, a failed upload has Try again; the Claude connector (MCP) and
  Canvas import (2026-11-04). **Planned, not built:** activity logs with soft delete
  (`docs/superpowers/plans/2026-10-27-activity-logs-soft-delete.md`).
- **Since 2026-11-05: weak points first, Plan A** (spec
  `docs/superpowers/specs/2026-11-04-weak-points-first-design.md`, plan
  `docs/superpowers/plans/2026-11-04-weak-points-plan-a.md`; on `main` since 2026-11-05). Only
  objectives in rotation come due (see "Product model"); flags are `confusion` evidence with
  `flag_source` and `page` (migration `20261105090000`); `RULES_VERSION` 2 (3 since
  2026-11-08), with `MASTERY_RULES.rotationSince` = 2026-11-05 (set by the owner).
- **Since 2026-11-06: weak points first, Plans B and C** (plan
  `docs/superpowers/plans/2026-11-05-weak-points-plans-b-c.md`; on `main` since 2026-11-07). Every live objective holds state with or without questions (attribution; migration
  `20261106090000` left placeholders for older evidence). Uploads write questions only for objectives
  marked in them; any other flagged objective gets its questions from a flag top-up
  (`POST /api/top-up` without a session, one per batch of flags; `FlagTopUpWatcher` follows it), and
  every top-up catches up flagged objectives still without questions and queues one more (`followUp`)
  for flags that arrived while it ran. Passive flags: handwritten markers (Settings → "How do you mark
  confusion in your notes?", `profiles.marker_notes`, migration `20261106090200`; the page reader tags
  `[marked: …] … [/marked]`, the objectives step returns `struggled`, `src/lib/pipeline/marked.ts`
  checks them, the upload records `handwritten-marker` flags), the connector's `flag_check` (*check
  me*), and "Which slides were hard?" on an upload card (`src/components/review/HardSlides.tsx`,
  `objectivesOnPage` in `src/lib/course/slides.ts`; `slide` flags). The decisions this made are listed
  in the plan and in `docs/TO-DISCUSS.md`.
- **Since 2026-11-08:** Phases 0–2 of `docs/superpowers/plans/2026-11-08-logic-review-and-plan.md`
  (PR #6: connector v0.3 with `check_answer`, mastery rules v3, the warm-up, `ORCA_READ_MODEL`,
  pasted text, Canvas and queue fixes; details under "What exists"). Math in questions is LaTeX
  between `\( \)` / `\[ \]`, drawn by KaTeX (PR #8: `src/lib/math-text.ts`,
  `src/components/ui/MathText.tsx`); question validation refuses math that doesn't render, and exact
  answers stay plain text.
- **Since 2026-11-10: cram mode** (contract `docs/superpowers/specs/2026-11-10-cram-mode-contracts.md`; branch
  `cram-mode`): an exam is *cramming* (a flag, from Enter cram mode or `set_exam`) or within the 7-day window; Claude
  writes and grades during a cram, Orca stores, counts and schedules (connector v0.4, rules v4, migration
  `20261110130000`); past and practice exams are held back for a practice test. Details under "What exists".
- **Since 2026-11-22: Orca as the tutor's memory and exam map** (plan
  `docs/superpowers/plans/2026-11-22-tutor-memory-and-exam-map.md`; owner: Claude teaches, Orca makes sure it knows
  what's on the exam, where the student is and what happened last time; connector-first, the app is setup and a
  dashboard). Phase 1 is built (connector v0.5, twelve tools, no migration): `vault_material` gives the student's
  Claude a held-back exam's pages for planning, marked do-not-reveal (hidden from the student isn't hidden from the
  tutor; `src/lib/server/connector/vault-material.ts`); `scope.reservedMaterialId` keeps one exam unread even by
  Claude until it's sat timed (`forMock`); `scope.problemTypes` is the exam map Claude writes (the kinds of problem
  the past exams ask, each with its objectives and the exams it's on; `src/lib/course/exam-map.ts` orders them by
  recurrence and marks fewer than three exams uncertain); `scope.rules` holds the exam's rules. The cram page shows
  them ("What the exam asks", `cram-exam-map`) and a Reserve toggle per vault file. Phase 2 is built too: the
  session record (`study_sessions`, migration `20261122090000`, server-write only; tool `log_session`, thirteen tools;
  `course_state.lastSession`; `GET /api/study-log`; the cram page's "Where you left off", `cram-last-session`): a
  sitting's minutes count as study (the larger of what Claude logged and the estimate from its evidence, per day)
  and its bookmark and ordered next steps open the next chat. Phase 3 is built: readiness by kind of problem
  (`problem_attempts`, migration `20261122100000`; tool `log_problem`, fourteen tools; `course_state.readiness`,
  `src/lib/course/readiness.ts`: ready only after a cold solve, `measured` from the reserved exam's sitting); once
  an exam has a map the cram plan's units are its kinds of problem (`plan.unit`, `typePlanTopics`). Phase 4 is
  built: the tutor playbook (`PLAYBOOK`, the last part of the connector's `INSTRUCTIONS`; the owner's corrections
  as standing rules for the student's Claude). Small fixes built alongside: exact answers with units graded by
  value and unit (`quantityOf`), "I don't know" as a miss on choice and exact questions (`isDontKnow`),
  `course_state` `detail: "weak"`, and `scope.history` (who changed the scope or budget, and what;
  `src/lib/course/scope-history.ts`). The plan lists what wasn't built and why.
- **Since 2026-11-25: courses and preferences from the chat** (owner; connector v0.6, sixteen tools, no migration):
  `set_course` creates a course (no `courseId`; same slug, island look and map spot as the app, review settings
  inherited; a live course with the same name is refused with its id) or changes its name (the slug stays), schedule
  (class times and review days; a part left out keeps the stored one, null clears) and Notes for Orca. No delete from
  the chat. Claude confirms the name before creating and never creates one unasked. `set_preferences` sets the
  account's Notes for Orca and marker description (`profiles.orca_notes`, `marker_notes`); `course_state` with no
  course returns them as `preferences`. `course_state` for a course always carries `notes` (account and course, the
  course's winning), which the instructions tell Claude to follow. Every note is screened as Settings screens it
  (`screenNotes` in `src/lib/server/notes.ts`, shared with the routes) and again when read. Server code
  `src/lib/server/connector/set-course.ts`, `preferences.ts`; `createCourse` in `src/lib/server/courses.ts` is
  shared with the Canvas import.
- **Since 2026-12-11: weak spots, review settings and the calendar from the chat** (owner; connector v0.7,
  eighteen tools; plan `docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md`): `add_weak_spots`
  adds a weak spot the course has no objective for, on the AI's own (no confirm), under an existing topic or a new one
  made with it (`planWeakSpots` in `src/lib/course/weak-spots.ts`: matched by name, a live match is flagged instead, a
  rejected one refused), stored proposed, inferred and `added_by = 'connector'` (topics and objectives, migration
  `20261211090000`), then flagged (struggled by default); at most 20 a course a day (`LIMITS.weakSpotsPerDay`). No material teaches them, so Claude writes their questions (`add_questions`, unanchored): Orca starts no top-up for an objective no readable material teaches (`flag_check` says so, `next_questions` answers `needsQuestions`). Review
  lists them under "From your AI chats" (`pendingReview().fromChat`, `data-part="from-chat"`, rows `chat-spot`) with Keep
  (`keepChatSpot`) and Delete (`deleteChatSpot`, the rejection); the Objectives page labels them "From your AI chat".
  `set_preferences.reviewDefaults` and `set_course.review` (null inherits) set review settings; `course_state` returns
  `review { config, inherited }` and, with no course, `preferences.reviewDefaults`. `calendar` reads every course's
  exams, due dates, class meetings and review and dive days (following each course's cadence, as the agenda does) for a range (default today + 30 days, at most 92;
  `src/lib/calendar/days.ts`, `src/lib/server/connector/calendar.ts`). Assumptions in `docs/TO-DISCUSS.md`.
- **Since 2026-12-12: review, topics and the study timer from the chat** (owner; connector v0.8, twenty-one tools):
  `edit_topics` (confirm, reject, restore, rename, merge) and `edit_objectives` (confirm, reject, restore, merge) apply
  the app's own review operations through `applyTopicEdits` (`src/lib/course/topic-edits.ts`; a chat weak spot is kept or
  deleted as Review does), in order and all or nothing, saved through `save_structure`
  (`src/lib/server/connector/edit-structure.ts`). `course_state` carries `toReview` (`reviewList` in
  `src/lib/course/review.ts`: new topics, possible duplicates, weak spots from chats) and `timer` (the running study timer
  with its minutes). `study_timer` (start, stop, discard, status) is the app's timer: `timerAction` in
  `src/lib/server/study-timer.ts` serves both it and `POST /api/study-timer`. The instructions have Claude change
  structure only as the student decides (a merge or reject confirmed first) and offer the timer once when a sitting starts.
- **Chats, their course, and the recap (2026-12-12/13, owner; connector v0.9, twenty-four tools; plan
  `docs/superpowers/plans/2026-12-12-chat-recap.md`):** a chat is Orca's own id, since MCP sessions don't identify one
  (Claude.ai shares one across a user's chats). `connector_chats` (migration `20261214090000`) holds each chat with its
  link, client, first and last call, and its course (`course_id`) or Orca off (`off_at`); ChatGPT's own conversation id
  (`_meta["openai/session"]`) is kept as `external_id` and maps to a chat without asking. `course_state` hands out the id
  and every tool takes it back as `chatId` (`src/lib/connector/chat.ts`: `resolveChat`, `chatGate`). A call in a chat
  runs its tools on a service-role client whose `x-orca-chat` header (with the tool and request id) the database reads:
  `private.stamp_chat` sets `chat_id` on ten tables (evidence, questions, materials, topics, objectives, exams, study
  sessions, problem attempts, study timers, courses), once, on insert. `connector_changes` (`20261214090100`) records the
  updates and deletes the server makes during a chat, with the tool and request id; short fields keep old and new
  values, notes and settings only their column names. Refusals carry codes: `chat-id-missing`, `chat-id-unknown`,
  `chat-course-unset`, `chat-course-other`, `chat-off`; `chatId: "none"` goes through untagged and is counted
  (`connector.chat-none`). `set_chat_course` sets the chat's course as the student confirms it, or `"none"` for Orca off
  (account-wide saves, `send_feedback` and `chat_recap` need no course). `chat_recap` (`src/lib/connector/recap.ts`,
  `src/lib/server/connector/recap.ts`) shows what a chat did: weak spots added and still flagged, mastery replayed
  before the chat and now, what it added and changed (labelled), timer minutes; every read pages past PostgREST's 1,000
  rows and the rest is counted into `more`. The `study-session-recap` prompt asks for it. `session_id` stays
  `connector:<day>` because the mastery rules read it. Assumptions in `docs/TO-DISCUSS.md`.
- **"ORCA" in a chat** (2026-12-15, owner; connector v0.13, no migration): a student who writes ORCA in a Claude or ChatGPT
  chat has Claude flag what they were unsure of there as checks (`flag_check`, not struggled; `add_weak_spots` for what no
  objective covers), then reply with what was saved, one hint said a new way, and an offer to explain or practise. One
  paragraph of `INSTRUCTIONS`; dry-run on an AVL-tree chat before it was written.
- **Since 2026-12-13: courses built by the chat, and confirmed edits** (owner; connector v0.12 (v0.11 is main's record_assessment), twenty-seven tools,
  migration `20261214110000`). **Orca's model builds nothing from material added in the chat:** `add_material` (text or pages) stores the
  material and its pages and starts no upload job (`addTextMaterial` `build: false`); its reply tells Claude to build.
  `add_topics` is how the chat builds (`src/lib/server/connector/add-topics.ts`): each new or existing topic with all its
  objectives, each citing a stored material and pages (`from`, `to`; checked against `material_pages`), stored as the
  material's (origin `material`, a signal with `page N` / `pages a–b`; a new topic gets `source`), or inferred without
  pages; proposed, `added_by = 'connector'`, nothing flagged, no questions written. Duplicates are checked as an upload
  checks them with Claude as the reconciler (`src/lib/course/chat-topics.ts`): an exact name is reused, or refused when
  the student rejected it (`planWeakSpots`); a close one (`similar` in `match.ts`, Jaccard ≥ 0.4 on names) is held back
  as `possibleDuplicates` with what it's close to, and Claude sends it again with `notDuplicateOf` when it's new. The
  reply lists everything made, and Claude tells the student, who has it reject what isn't needed. An upload link's
  file (`file: true`) still goes through the app's upload page and Orca's pipeline. `edit_topics` and `edit_objectives`
  need the student's yes for every change: without `confirmToken` nothing changes and the reply is a preview with a
  token (an HMAC of the student, course, tool and exact changes, `src/lib/connector/confirm-token.ts`); the same changes
  with it apply. Log lines `connector.add-topics` (`held`, `anchored`), `connector.edit-structure` (`phase`,
  `token-mismatch`), `upload.start` with `build: "chat"`. **Text from the chat has no pages** (owner: no artificial
  page breaks): `add_material`'s `text` is stored whole as one `material_pages` row (`addTextMaterial` `whole: true`;
  only `pages: [{n, text}]` keeps the student's numbering). `add_topics` cites it with a `quote` per objective (a
  sentence, word for word; refused `quote-needed` / `no-quote`, a page cite `no-page`): Orca finds it once with one
  search of the stored text, forgiving whitespace, curly quotes, dashes and case (`findQuote`,
  `src/lib/material/quote.ts`), and keeps the place as `chars a–b` with the quote as its excerpt; the app shows the quote
  (`whereTaught`). Question writing (`pagesFor`: top-ups, dives) and `material_for` (pieces with `quoted`) send the text
  around the places, `QUOTE_CONTEXT` either side, never the whole material. No per-call caps: replies share one size
  bound, `REPLY_CHARS` (60,000, what MCP clients take; `src/lib/connector/text-window.ts`), and say what didn't fit:
  `material_for` names the objectives left for another call (`moreObjectiveIds`) and reads a whole material on by
  `continueFrom: { materialId, fromChar }` / `nextChar`; `vault_material` sends whole pages while they fit, then
  `nextPage` / `nextChar`; `course_state` too big for its detail answers with the summary and `detailNote`. What a
  top-up skipped is said to the chat: the run's `dropped` carries the objective's id, and `next_questions` /
  `flag_check` return `notWritten` (why) and leave those to Claude instead of starting another top-up
  (`src/lib/server/connector/not-written.ts`). After the PR #152 audit: `materials.stored_whole` (migration
  `20261214110000`, set only by `add_material_with_pages`) says a material was sent whole, so a one-page deck is never
  read as quoted text; `add_topics` refuses a held-back material (`held-back`: map it with `scope.problemTypes`), a quote
  of a paged one (`pages-needed`) and pages of a whole one (`quote-needed`). Confirm tokens carry their issue time and
  the course's structure fingerprint (`structureState`): one older than 30 minutes (`token-expired`) or from before
  another change (`token-mismatch`) is refused. Chat material is screened as an upload is (`security_events` kind
  `upload`, `upload.start` `screened`). Any argument a tool doesn't advertise is refused (`unknown-argument`; not
  `record_assessment`, `orca_help`); every refusal's code reaches the request's log line (`toolReason`).
- **Since 2026-11-22: cram mode you enter** (plan `docs/superpowers/plans/2026-11-22-cram-mode-immersive.md`; owner):
  while a course crams for an exam (`crammingExam` in `src/lib/course/exam-card.ts`: `cramming` and the date not past,
  so it ends by itself the day after; `useCramming(courseId)` in the store gives the exam and `examTopicIds`), its
  pages (Path, List, Atlas, the cram page, uploads & review, objectives, settings) are dark below the light top bar (`AppShell cram`, or `data-cram` on the cram page's Screen; `[data-cram]` in
  `globals.css` redefines the light tokens), the due sidebar goes (`AppShell sidebar={false}`), the course's to-do
  cards drop out everywhere (`useTodos`; the home count and the calendar's reviews too), the warm-up and the
  course-wide Dive in pill hide (topic dives stay, exam topics only), Path has a Weak spots / Exam / All switch (`path-cram-view`, Exam by default), Path and List show the exam's topics ("Show N
  other topics": faint, `data-off-exam`, not playable), the Atlas draws the others faint until a neighbour is
  hovered (`TopicGraph muted`), the red (`cram` token) CRAM MODE banner (`CramBanner`, `data-part="cram-banner"`) sits on top, the nav (calendar, add material, the course's settings) floats at the bottom right, the top bar over those pages is the blue of cram mode's path rims (`alice-deep` under its tokens), the logo's orca keeps its colours (`orca-body`, `orca-belly`), the dive covers the whole window, the home island (the rim of a not-started topic on cram mode's path, a purple ring inside it and a dark centre, `Island cram`) and its name take the dark look with the path's pulsing halo behind (`island-halo`, the spot `data-cramming`), the sidebar opens with a red cram card per cramming course (`CramCards`, `data-part="cram-card"`: the course, the exam, days left, % of its objectives verified, to the cram page), and the calendar marks the crammed exam red, with a Cramming key and "· cramming" in the filter. One exam per course crams at a time
  (the store's `updateExam` and the connector's `set_exam`). Assumptions in `docs/TO-DISCUSS.md`; e2e
  `e2e/cram-immersive.spec.ts`.
- **Leaving cram mode and the day's welcome** (2026-11-25, owner; branch `cram-exit-results`): Stop cramming (banner or
  cram page) opens the cram's results, `/course/<slug>/cram?ended=<examId>&at=<stop time>` (`cram-results`, still
  dark, the top bar too: `CramResults` + `useCramResults` cover only the cram, from `budget.since` to `at`: time
  studied against the hours planned through that day, % ready and objectives verified at the start and at Stop
  (mastery replayed from the evidence log at each end; readiness from the attempts before each), what moved per
  topic, the days, and "Since the cram started" by source (`useStudyDays` `until`); then "What the exam asks"), which save `cramming: false` on arrival, only when reached through Stop
  (`src/lib/cram-exit.ts`), so a reload or bookmark can't end a cram. Leaving them (Back, `cram-results-back`) plays the
  dive back up and the bubbles on the next page with an `AppShell` (`CramCurtain arrive`). The first time the cram page
  shows the plan on a day it opens on the day's welcome (`cram-welcome`: "Welcome to your cram" / "Welcome back", day N
  of M, `plan.line`, Start study timer (`cram-welcome-timer`) and See the full plan (`cram-welcome-go`, opens the tabs)
  beside the heading, the Today card as "Today's focus" beside "Cram with Claude, track it here"
  (`cram-welcome-claude`: Connect Claude until a token exists, See your progress), then the schedule); seen-for-the-day is kept in this browser (`orca.cramWelcome.<courseId>`). e2e students have it off unless
  `test.use({ cramWelcome: true })`. Assumptions in `docs/TO-DISCUSS.md`.
- **List view History** (2026-11-25, owner; branch `list-history`): each List row's History opens `TopicHistory`, the
  topic's attempts per objective, newest first (Orca questions, connector answers, Claude's work), with result, date,
  the display percent before → after (`objectiveHistory` in `src/lib/mastery/history.ts`, replayed from the evidence),
  and flags, marks and signals as marker rows; a row opens to the question, the student's answer, the key and the
  rubric grader's note. App answers now send `response` (and for rubric answers `graderNote` and `errorType`) to
  `POST /api/evidence`; `evidence_events.grader_note` (migration `20261125090000`) holds the note, never folded.
- **Flags in List and Review** (2026-12-13, owner; branch `flag-topics`): the List view's tabs became a drop-down
  (`list-view`: All topics, every topic flagged or not; All weak spots; Current weak spots; Previous), each row has a
  flag (`FlagButton`, `src/components/course/FlagButton.tsx`, `IconFlag`) and "N objectives" opening them under the row
  with a flag and Reject each; Review's new topics, their objectives and the AI chats' weak spots have the same flag.
  A topic's flag is filled when all its objectives are weak spots (`isWeakSpot`), half-filled when some are; tapping an
  empty or half-filled one flags the rest (`manual` flags), a filled one asks first, then un-flags its weak spots: an `unflag` evidence event
  (mastery rules v6, `applyUnflag`: out of rotation, credit kept; migration `20261213100000`, `POST /api/evidence`).
  Assumptions in `docs/TO-DISCUSS.md`.
- **Adaptive learning progress** (2026-12-13, owner; `docs/ADAPTIVE-PROGRESS.md`): `assessment` evidence
  (`applyAssessment`, `src/lib/mastery/assessment.ts`), recorded by `recordAssessment` (`src/lib/server/assessment.ts`;
  migration `20261214100000`, pgTAP 38) from MCP `record_assessment` or the app's prose grader (`gradeId`,
  `src/lib/server/grade-assessment.ts`); choice/exact answers use the rule in `applyAdaptiveAttempt`.
  `npm run check:assessments` (under the lock), `npm run eval:assessments` (real model, offline).
- **After a wrong answer** (2026-11-22, owner; `src/lib/quiz/after-miss.ts`, `src/components/quiz/AfterMiss.tsx`): the
  miss is recorded at once, then the solution waits: a second try (practice only, nothing recorded; `retry-prompt`,
  `show-solution`), then "What went wrong?" chips beside the key (shown against the grader's `errorType`, not saved;
  `spot-mistake`, `spot-skip`), then the Feedback card. A miss also slots another question on the same objective 3
  questions later, which counts. e2e specs pass a miss with `pastMiss(page)`. Assumptions in `docs/TO-DISCUSS.md`.
- **Notes on wrong options** (2026-11-29, owner; branch `option-notes`): choice questions carry `optionNotes`, one per
  option in the options' order (`""` for the right one): to a student who picked that wrong option, the belief behind it
  and the fact that corrects it (`questions.option_notes`, migration `20261129090000`, a check keeps it aligned with
  `options` and off short answers). After a miss the Feedback card leads with the note of each wrong option the student
  submitted (`feedback-pick-note`; a second-try tap left by Show solution isn't one), the List view's History shows it
  ("About your pick"), and the connector's key lists them and `check_answer`'s feedback ends with the picked one's.
  Notes move with their options when shuffled (`shuffleChoices`). Written by the generate step (`QUIZ_RUBRIC` and
  `docs/QUIZ-RUBRIC.md` #10–11: the explanation names the step that connects the givens to the answer) and by Claude
  (`add_questions`); validated like every generated string (`optionNoteFields` in `src/lib/pipeline/run.ts`). A
  malformed set costs only the notes in the pipeline (`pipeline.option-notes-dropped` log line; not the run's dropped
  list, which the upload card shows as "left out") and is refused with its reason from Claude. Older questions have none.
- **Hints** (2026-12-01, owner): questions carry up to three `hints` (`questions.hints`, migration `20261201090000`),
  written in the same call as the question (the formula or rule to start from, then the next step, the last close to the
  answer). The quiz's Hint button (`QuestionHints`, `data-part="hint"`) opens them one at a time before answering, and
  the answer after any of them is sent as `help: "hint"` (half credit under rules v4; no rules change). A bad set costs
  only the hints in the pipeline (`hintsProblem`, `pipeline.hints-dropped`) and is refused from Claude (`add_questions`).
  Older questions get hints, and choice questions their wrong-option notes, from `npm run backfill:question-help`
  (`src/lib/pipeline/backfill-help.ts`, one call per 10 questions of a course, metered as `top-up` / step
  `backfill-help`; counts only unless `--apply`; fills only empty columns, so it can be rerun). Run it against
  production once the migration is deployed (hosted env vars as in the script's header).
- **Your progress and the study timer** (2026-11-22, branch `study-time`): `/progress` (nav item "Your progress", a link in
  the home stats popover) adds up every minute studied: finished sessions in Orca, Claude's connector stretches and
  logged sittings, and the study timer, counted once where they overlap in a course (`src/lib/course/study-time.ts`);
  tiles, the last two weeks stacked by course color (`study-*` tokens in `globals.css`), sources, and each exam's time
  since the exam before it. The timer (`study_timers`, migration `20261123090000`, server-write only through
  `POST /api/study-timer`; `GET /api/study-time`) runs one at a time, counts at most 4 hours, and floats as a pill
  (`src/components/study/StudyTime.tsx`); a course page has Start study session. The cram plan counts the same minutes
  (`useStudyDays` scoped to the course from the cram's start, a running timer included), and the cram page's Your
  Progress uses the same tiles, source colors and timer (`src/components/study/StudyParts.tsx`); the connector's
  `course_state` still counts only Orca and Claude time.
- **Uploads, 2026-11-24 (owner; branch `upload-improvements`):** no daily upload limit (the 20 files a day of decision 10
  is gone, migration `20261124140000`; pages and tokens a day still bound model work) and **no duplicate check for
  files** (every file is a new copy: the add-material page sends `again: true`; pasted text, web and Canvas still
  skip what's already there; the duplicate UI is commented out). Uploads can be renamed (the part before the
  extension; `PATCH /api/materials/:id`, screened like notes, `src/lib/material/rename.ts`), deleted from any card
  state behind one pop-up (`DeleteUploadDialog`), and each finished card lists what it added (`WhatItAdded`, reject
  topics/objectives there). Card actions sit top right; Stop acts at once; Try again/Stop/Pause/Resume follow the run
  live. Staged fixes: `pipeline_snapshot` is ordered (topic positions followed heap order; migration
  `20261124120000`), waiting says "held by other calls" vs "used up" (`20261124130000`), a file uploaded again after
  its copy was deleted gets its own run (`20261124150000`), one inline loop per student with back-off and workers
  that stop on a stale lease (`src/lib/server/staged/schedule.ts`, `run.ts`), and a smaller per-image token
  reservation (`IMAGE_TOKEN_BOUND`, `src/lib/llm-server.ts`); the last 4 provider slots are kept for grading
  (other calls stop at `ORCA_MODEL_CONCURRENCY` - 4; migration `20261124160000`). The branch's `staged_upload_limits` migration was
  renumbered `20261124105000` (it clashed with main's `.docx` one).
- **Recommended pace** (2026-12-01, owner): a course's settings show, under the review rows, a highlighted
  quick review + dive cadence for the next exam (`CadenceAdvice`, `data-part="cadence-advice"`), with Use this; the two
  are linked (change one, the line gives the other as a range). Pure model in `src/lib/mastery/cadence.ts` (need in
  mastery credit over the weeks before the exam's window, rates from the student's last 28 days or labelled defaults);
  inside the window it defers to the cram plan. A "3 times a week" cadence came with it (on weekdays like
  Twice a week, `PER_WEEK` in `review-days.ts`). Assumptions in `docs/TO-DISCUSS.md`.
- **Upload toasts** (2026-11-08, `src/components/layout/UploadToasts.tsx`, mounted in `providers.tsx`): an upload
  that finishes (done or failed) while the app is open, from any tab or device, pops a toast unless the student is on
  that course's uploads; uploads of one course finishing while its toast is up share it. One upload's toast opens
  `/course/<slug>/review?run=<id>&slides=1` (the card pinned, "Which slides were hard?" open); several, the Uploads
  tab. "Which slides were hard?" also has Select all.
- **Courses can be deleted** (2026-11-08, soft delete): `courses.deleted_at` (migration
  `20261108090000`), set only by `DELETE /api/courses/:id`, which also stops the course's jobs;
  `my_data`, `course_structure` and every server course lookup leave deleted courses out, and
  their slug is free again. "Delete this course" is on the course's settings page. Assumptions in
  `docs/TO-DISCUSS.md`.
- **Onboarding tips** (2026-11-10, plan `docs/superpowers/plans/2026-11-10-onboarding-tips.md`): the orca points
  out what to do next in pop-up tips, each the first time its feature is on screen (no fixed tour).
  `src/lib/onboarding/tips.ts` lists them (page, the element each points at, copy); `OnboardingTips`
  (`src/components/onboarding/`, mounted in `providers.tsx`) shows them with the rest of the page muted. X or
  Next (`→`) marks one seen, `←` goes back, "Skip all tips" turns them off for good (no way back on). Saved on the
  account: `profiles.onboarding` (`{ seen, skipped }`, migration `20261110150000`). e2e students have them off
  unless a spec says `test.use({ tips: true })`. A new feature worth pointing out gets a tip there. Built from
  reusable pieces: `ui/AnchoredBubble` (a popover pointing at an element, placed by `src/lib/anchor-geometry.ts`),
  `ui/Spotlight`, `ui/Kbd`, `ui/InlineConfirm`, `Button size="xs"`, `useElementBox`.
- **Feedback and activity** (2026-11-25, owner: before Orca goes public): a small inline prompt
  (`src/components/feedback/FeedbackPrompt.tsx`: one line, a thumb, an optional note, X) on the
  built upload card opened from a toast, under a practice test's timed score,
  and always in Settings → Feedback (`FeedbackCard`). Answers and dismissals go to `app_feedback`
  (migration `20261125110000`, server-only; `POST /api/feedback`, `GET /api/feedback` says where each
  spot stands; a spot stops asking once answered or dismissed `LIMITS.feedbackDismissals` times).
  `FeedbackButton` opens that same form in the existing `SetupDialog`: left of the bottom-right
  navigation icons and beside “Leave feedback for Orca?” on every quiz/dive end screen (`QuizEnd`).
  It uses the Figma chat-bubble asset (`IconChat`). Explicit buttons stay available after prior
  answers or dismissals; navigation uses the existing `settings` spot, session ends `session-end`.
  The heartbeat also marks the UTC day in `activity_days` (`touch_activity`, backfilled from older
  rows); `/admin/feedback` lists what students said with active / came back / dropped off counts
  (`admin_activity_summary`), and each account's admin page shows its 90-day strip and gaps
  (`src/lib/admin/activity.ts`). `database.types.ts` covers its tables and functions (regenerated 2026-11-27).
- **Feedback from the chat** (2026-12-13, owner; branch `connector-feedback`): the connector's `send_feedback` (`note`, 1-1000
  characters in the student's words, screened like other chat text; optional `rating` up/down) stores a row in `app_feedback` with
  the new spot `chat` (migration `20261213120000`; `FEEDBACK_SPOTS` has it, `POST /api/feedback` keeps `APP_FEEDBACK_SPOTS`, so only
  the connector writes it; `/admin/feedback` labels it "From chat"), with no rate limit since #145
  (`src/lib/server/connector/send-feedback.ts`, log line `connector.feedback` with the note's length, never its words). The
  instructions have the AI mention, in its first reply of a chat that uses Orca, that the student can give feedback any time.

- **Integrations without OAuth** (2026-11-25, owner: as many ways in as possible; the Google and Notion
  sign-in flows wait for the owner's credentials). **Calendar feed:** Settings → Connections → "Google or
  Apple Calendar" mints a secret subscription link (`profiles.calendar_feed_token`, server-set, migration
  `20261125120000`; `/api/calendar-feed`), and `GET /api/calendar/feed/<token>.ics` answers exams, due
  dates, class meetings and review days as iCalendar (`src/lib/calendar/ics.ts`, pure). **Google Docs,
  Slides, Sheets and Drive links** pasted in Add material's link field (`src/lib/google-link.ts`) are
  fetched as files (a PDF export, or the Drive file) through `POST /api/materials/google`, the upload
  path; only "anyone with the link" sharing works and the route says so. **Notion:** Settings → Notion
  takes an internal-integration secret (`notion_connections`, encrypted like the Canvas token;
  `/api/notion`), `/import/notion` lists the pages shared with it (`/api/notion/pages`) and imports the
  ticked ones as text material named after the page (`/api/notion/import`, `src/lib/notion/api.ts` turns
  blocks into text; `notion_links` keeps importing again from duplicating). GoodNotes has no API: the
  upload page says to export as PDF. New rate limits: `calendarFeed`, `google`, `notionConnect`,
  `notionPages`, `notionImport`. The new tables and column are in `database.types.ts`.
- **Google Calendar and Drive sign-in** (2026-11-27): OAuth (web client, PKCE, offline) from Settings → Connections →
  Google, one feature at a time (`src/lib/google/oauth.ts`: `calendar.events.readonly` + `calendar.calendarlist.readonly`,
  `drive.file`). The refresh token is encrypted in `google_connections` (migration `20261127090000`, service-role only;
  `src/lib/server/google.ts`). **Calendar is read only** (owner, 2026-11-28: Orca reads the student's calendars; the
  writer that kept an "Orca" calendar in Google is gone, and the subscription feed puts Orca's dates in their calendar
  app): `GET /api/google/calendar/events` reads the shown days' events from every calendar they show in Google (not
  one named "Orca", the feed), never stored, and the calendar page draws them dashed (`src/lib/google/events.ts`). Since
  2026-11-28 (owner) they also plan (`src/lib/google/planning.ts`, read through `src/lib/google/client.ts`): cram
  setup shows each day's free hours (8:00–23:00 minus Busy events) and "Use my free time" (`cram-from-google`) fills the
  rows with half of it, at most 6 h; a course's settings has "Fill from Google Calendar" (`class-times-from-google`),
  which adds the weekly slots of events named after the course (name or short name) seen on two days in the next three
  weeks. Both only suggest; the student edits and saves. While a cram plan runs, the connector's `course_state` carries
  `calendarToday` (the Busy events still ahead today, `src/lib/server/connector/calendar-today.ts`; absent without
  Calendar), and the instructions have Claude ask plainly, one line each, "You have <title> from <start> to <end>. Are
  you attending?" before laying out the day (owner's wording); the answers aren't recorded.
  The `calendar_*` columns of `google_connections` are unused since. Public `/privacy` and `/terms` (for Google's
  Branding) must match the scopes. Drive: Add material's "Google Drive" opens Google's picker on My Drive's folders
  (select a folder's files; `drive.file` can't read a picked folder) (`src/lib/google-picker.ts`, a `drive.file` token from
  `/api/google/picker-token`) and `POST /api/materials/google-drive` downloads each pick (Google formats as PDF)
  through `addFetchedFile` (`src/lib/server/fetched-file.ts`, shared with share links). Env vars and the Google Cloud
  steps: `docs/SETUP-HOSTED.md` §11. Not tested against Google itself in CI.
- **Two hosted Supabase projects.** Production is `orsowfuojejxhyukqihy` (the live site's since
  2026-12-16, free plan; its keys are Vercel's and Trigger.dev's Production env vars). The old production
  project `fbbimuspcsytjhbqlzzc` stopped serving its API on 2026-12-15 (Realtime's change feed
  starved it) and was copied whole into the new one; it is kept untouched as a fallback. `mtztzsxgcopohlokragm` is a second hosted project Amanda
  uses for development. `.env` may point at either (it has pointed at each at different times):
  check `NEXT_PUBLIC_SUPABASE_URL` before anything that reads or writes hosted data. The Supabase
  CLI doesn't read `.env`: `db push` and `--linked` commands go to the project in
  `supabase/.temp/project-ref` (`npx supabase link --project-ref <ref>` changes it).
- **The owner runs `npm run dev` on port 3000 against a hosted project and a real OpenAI key**
  (`.env`, default model `gpt-6.1-sol`): uploads there spend money and write real data. Don't seed
  test users or test data there. Browser tests and screenshots use the local stack.
- **Hosted migrations:** production has every migration through `20261107130000_ai_chat_type`
  (the Deploy run of 2026-11-08). The Deploy workflow pushes
  pending migrations to production on every merge to `main` (its two secrets are set), so nobody
  pushes by hand; a new migration must be numbered after the newest one applied, or `db push`
  refuses it. The development project `mtztzsxgcopohlokragm` was brought up to date on 2026-11-10
  (everything through `20261110150000_onboarding_tips`, pushed from branch `onboarding`); later ones go there only by hand. A migration the code
  needs but the database lacks shows as "Could not find the table … in the schema cache". Check
  with `npx supabase migration list --linked` (read-only; from an IPv4-only network the CLI says
  "IPv6 is not supported" until `supabase link` is rerun). A migration that drops a column the
  running code still uses must land with that code, as the Deploy workflow does.
- **Tests never call a real model.** Unit tests inject fake step callers; the browser tests run
  against `e2e/fake-anthropic.ts` (a fake Messages API on port 3101; the test server gets
  `ANTHROPIC_BASE_URL` pointing there and a fake key). `npm run score:extraction` has no baseline yet
  and the weight constants are untuned.
- **CI** (`.github/workflows/ci.yml`) runs the whole merge gate on every pull request and every
  push to `main` and `phase-*`; green on `main` as of PR #6 (2026-11-08).
  Occasional failures come from the environment, not the product: `next dev` compiling a
  route mid-test (a save waits 5 s+ and an `expect.poll` gives up; the one CI retry usually
  passes) and the dev server taking over 120 s to start. (`next build` used to fail when the
  runner couldn't fetch Gabarito from Google Fonts; since 2026-11-04 the font is served from the
  repo, `@fontsource-variable/gabarito` through `next/font/local` in `src/app/layout.tsx`.) Read a
  failing run's trace (`gh run download <id> -n playwright-traces`) before changing a test.

**Next, in order.**
1. The 2026-11-08 plan (`docs/superpowers/plans/2026-11-08-logic-review-and-plan.md`): Phases
   0–2 are on `main`; Phase 3 (cost: measure, then switch models per step) is next. PR #7
   (`phase-4` → `main`, the Canvas import's file picker) is open.
2. Activity logs, edit history and soft delete: planned
   (`docs/superpowers/plans/2026-10-27-activity-logs-soft-delete.md`), not started; read its status
   block first (migration numbers and newer hard deletes changed since it was written).
3. Optional CI hardening offered to the owner, not decided: run the browser tests against
   `next build` + `next start` instead of `next dev`.
4. The open items in `docs/TO-DISCUSS.md` (the assumptions listed there want the owner's decision),
   exam review proper (the "Exam review" setting is stored but no session uses it yet; Phase 5),
   and the rest of Phase 5 per `docs/BACKEND-ROADMAP.md`.
Open product questions the student/owner must decide are in `docs/TO-DISCUSS.md`. Don't decide
them silently; list what you assumed.

**Environment gotchas.**
- The machine's default `node` may be 16; Next needs ≥ 20.9 and the tests ≥ 22.6. Use
  `export PATH=$HOME/.nvm/versions/node/v24.20.0/bin:$PATH` (or `nvm use`).
- `.env` holds a hosted project's keys (which one: see "Two hosted Supabase projects") and the OpenAI key; `.env.local` may not exist. The e2e
  config takes the local stack's keys from `supabase status` and overrides the model settings, so
  tests stay local either way.
- Next refuses a second `next dev` in the same directory. If the owner's dev server is running,
  the e2e web server can't start: either ask them to stop it, or temporarily add
  `distDir: process.env.SCRATCH_DIST ?? ".next"` to `next.config.ts` and run with
  `SCRATCH_DIST=.next-e2e` (Next also edits `tsconfig.json` then); revert both before committing.
  **Changing `next.config.ts` restarts the owner's running dev server, which kills any inline job
  (upload, dive) it's running** (2026-10-17: a real upload died this way). Before that trick, check
  the hosted project has no queued or running `pipeline_runs`, or ask the owner.
- Cloud containers: Playwright's Chromium build doesn't match; run e2e with
  `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium npm run test:e2e` (that symlink points at
  whichever build the container ships; the versioned folder's name and layout change).
- Local Supabase (Phase 4) runs in Docker: `npm run db:start` (prints the local URL and keys for
  `.env.local`; template in `.env.example`), `npm run db:reset` (re-applies `supabase/migrations/`),
  `npm run test:db` (pgTAP files in `supabase/tests/`), `npm run check:evidence` (starts its own
  `next dev` on a free port against the local stack and drives `/api/evidence` and `/api/state`
  over HTTP; `ORCA_URL=…` uses a running server instead), `npm run check:routes` (`scripts/check-routes.ts`: every API route nothing else calls directly, over HTTP
  with two throwaway students and the fake model; shared helpers in `scripts/support/http-check.ts`),
  `npm run check:connector` (`scripts/check-connector.ts`: the MCP connector in flows: a course built from the chat,
  another student's link, a ChatGPT-style client),
  `npm run check:isolation` (two throwaway
  accounts over the real HTTP API; pass `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and
  `SUPABASE_SECRET_KEY` to run it against a hosted project), `npm run db:types`, `npm run db:stop`.
  After changing a migration, `npm run db:reset`, then `npm run db:types` to refresh
  `src/lib/supabase/database.types.ts`. In a cloud container, start the daemon first
  (`sudo dockerd > /tmp/dockerd.log 2>&1 &`) and pull from
  Docker Hub, since the CLI's default AWS registry is blocked there:
  `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io npm run db:start`. Docker Hub rate-limits anonymous
  pulls; if it answers 429, wait and retry.
- **Anything that resets or writes the local database, or binds ports 3100/3101, goes through the
  stack lock:** `npm run locked -- npm run test:e2e` (also `test:db`, `check:isolation`,
  `check:evidence`, `check:routes`, `check:connector`, `db:types`). It takes `/tmp/orca-supabase-stack.lock`, runs `db:reset` from your
  worktree first, then the command (`scripts/stack-lock.sh`; rules in
  `docs/superpowers/plans/2026-10-05-orca-phase4-execution.md`, section D). `tsc`, lint and
  `npm test` run freely. Migrations added by parallel work use per-workstream timestamp blocks.
- A background suite in a cloud container can be cut off by a container restart (the Docker daemon
  dies with it): rerun `sudo dockerd`, `npx supabase stop --no-backup`, then `db:start`.
- Run `npx next typegen` before `tsc` after adding a route; delete a stale `.next/dev` if `tsc`
  complains about a route that no longer exists.
- `npm test` loads `tests/support/register.mjs`, which resolves `@/…` and Next's bare subpaths, so a
  unit test may import a route module (`tests/server/evidence-route.test.ts`). Pure modules still
  keep Node-loadable imports and don't rely on it.
- PDFs are parsed on a `worker_threads` thread (`src/lib/material/read-pdf.ts`); the worker runs
  pdf.js's worker module by its package name, so `next.config.ts` lists it in
  `outputFileTracingIncludes` for the process route.
- The server stamps answers with its own clock, so e2e tests run on the real clock and seed past
  days relative to it (`daysAgo` in `e2e/fixture.ts`; see `e2e/scheduling.spec.ts`); freezing the
  browser's clock wouldn't move the server's. (Playwright's `page.clock.setFixedTime` also freezes
  `motion` animations after the first page.)
- e2e: seed with `seedState(student, …)` (secret key), read back with `stored(page, student)`;
  ids must be UUIDs (`ids(...)` makes fresh ones per spec). An objective is due, mastered or fading only once
  it's in rotation: seed `struggled(...)` / `fixtureFlags()` (e2e/fixture.ts) before answers, since
  seeded right answers stop counting as mastery once their dates pass `rotationSince`. `page.goto` waits for the app's saves
  (`<html data-saving>`) first, since navigating away would cancel one.
- Pure modules (`src/lib/mastery`, `src/lib/course`, `src/lib/pipeline`, `src/lib/jobs`) must
  load under plain Node: relative imports with `.ts`, `import type`, no TS parameter properties.
- The superpowers skills named below may not be installed in every session; if they aren't,
  follow the same flow by hand (plan doc first, then task-by-task commits with tests).

**Map of the docs.** `docs/TESTING.md` (what test to write, where, and when to stop), `docs/BACKEND-ROADMAP.md` (decisions + phases, what's done), `docs/MASTERY-PLAN.md`
(learner model), `docs/TO-DISCUSS.md` (open questions), `docs/superpowers/plans/` (per-phase and
per-feature plans with status notes), `docs/superpowers/specs/` (designs agreed in brainstorming),
`docs/QUIZ-RUBRIC.md` (what makes a good question), `docs/OBJECTIVES-ALD.md`
(reference objectives / evaluation benchmark), `docs/BACKEND-NOTES.md` (what to port from the
earlier `ai-native-learning-platform` repo), `docs/ANIMATION.md`, `docs/COURSEWORKS-SYNC.md` (the
Canvas OAuth design; the token-based import built 2026-11-04 is the first step), `docs/samples/README.md`
(the local-only ALD decks), `docs/SETUP-HOSTED.md` (what the owner sets up in Supabase,
Trigger.dev, the model provider, Vercel and the cloud environment, the connector and Canvas steps,
and the SQL for watching costs and security events). Repo-local skills:
`.claude/skills/learner-evidence` and `.claude/skills/assessment` (load before touching mastery
or question code).

## Product model (the vision the backend is built toward)

Full detail: `docs/BACKEND-ROADMAP.md` (decisions and phases), `docs/MASTERY-PLAN.md` (learner
model), `docs/TO-DISCUSS.md` (open questions). In short:

- **Course → topic → objective → questions.** An objective is a "can do X" statement and the unit
  of mastery. Every question belongs to one objective, and its topic is that objective's current
  topic (followed through merges when the course loads; a question's stored `topic_id` can be stale).
- **Objectives are created once per course**, when material is uploaded. The file is read part by
  part (about 60,000 characters each): a `map` call sees the part and the course's table of contents
  (every topic, its summary and where it's taught), then an `objectives` call per topic touched sees
  only that topic's objectives and pages; reconciliation matches duplicates (topics against the
  table of contents, objectives within their topic), and the student reviews topics. Each topic's
  `source` lists every file and page range it's taught on, and questions are written from each
  objective's own pages (spec: `docs/superpowers/specs/2026-10-25-course-index-design.md`). Inferred objectives (from general knowledge, not the material)
  are allowed and labelled. Unreviewed objectives are quizzable, with an "unreviewed" tag.
- **Learner state is derived, never stored.** Every graded answer appends an evidence event;
  objective status (unseen / verified / check-due out of rotation; learning → mastered → fading →
  retired, plus mixed-up, in rotation; table in
  `docs/MASTERY-PLAN.md` §2.3), topic
  progress, the island's mastery level, the due list and the streak are computed from the events
  and the clock. Spacing uses FSRS (`ts-fsrs`, Anki's scheduler) under Orca's own mastery bar.
  The mastery rule is a fold (`applyAnswer`), so the server can keep snapshots instead of
  replaying the log.
- **Weights.** Every topic and objective has a weight (neutral 1.0). The model records signals from
  the material (coverage, material type, explicit emphasis); code computes the weight, and an
  objective gains weight for each topic its topic is used in. Every covering place counts the same;
  Notes for Orca can set an objective's emphasis (tested or skipped).
- **Topic links.** Relations connect topics: used-in (a prerequisite), has-a-kind, alternative-to,
  related (one works around the other's limitation, or a deliberate contrast). Each carries a one-
  sentence reason shown on hover in the Atlas; used-in/has-a-kind never form a loop. They are the
  Concept Atlas's edges and feed the weights.
- **Weak points first (2026-11-05).** Only objectives *in rotation* come due: a struggled flag (a
  homework reflection, "This is hard" on an objective or a topic, a passage marked in handwritten
  notes, a tapped slide), an answer short of fully right
  anywhere, or mastery reached before `MASTERY_RULES.rotationSince`. Unflagged objectives are
  `unseen` ("Not flagged") or `verified` (answered right) and are never due; a *check me* flag
  (`check-due`, from the Claude connector's `flag_check`) asks one question. Flag strength follows
  the source (`src/lib/mastery/flags.ts`). Every live objective holds state, with or without questions.
- **Practice.** Missed questions have no review of their own: the objective joins the course's
  quick-review queue and isn't due again the same day. Quick reviews draw from questions written
  ahead: 2 per objective when it's flagged (marked in an upload, or a flag top-up), then 2 more after
  a session for a weak point still being learned once it's under 2 unseen; unflagged objectives get
  questions only from dives; assembled instantly and sized to the course's time budget. With nothing
  due, "You're caught up" offers Practice other topics (and Practice exam topics in an exam's week):
  dives over unflagged objectives (`src/lib/mastery/practice.ts`).
  **Dive in** (deep review) writes harder questions when it starts, for the whole course or one
  topic, at the length the student picks; its cadence is the course's setting.
- **Exams.** Each course's exams (date, optional topics) are their own table; they show on the
  calendar and set the "1 wk before exam" cadences. A dedicated exam review is Phase 5.
- **Settings.** The account holds default review settings; a course inherits them until its own
  settings page overrides them. Notes for Orca are sent from both: the account's for every class and
  the course's (which wins on a conflict).
- **Self-reported confusion** in a homework reflection is a struggled flag: the matching objectives
  go into rotation, back to learning.
- **Topics are not gates.** Every topic is playable; the trail shows progress, not locks.
- **Islands show mastery.** Each island has one of four fixed looks (uncharted, sprouting,
  growing, thriving) from the share of its weak points (objectives in rotation) that are mastered;
  nothing in rotation is uncharted, "No weak spots flagged yet". Topic rows and the course header
  count the same.
- **Nothing hardcoded or faked.** The app ships no courses; every course starts empty and its
  content comes from uploads. Missing data shows as an explicit empty or error state.
- **No in-app AI chat.** The server's model (OpenAI by default, or Claude) extracts material,
  writes questions and grades short answers. Students' own Claude connects through the MCP connector (built 2026-11-04, see
  "What exists"): Claude asks Orca's questions and Orca grades them (`check_answer`); only when Orca's grader can't run
  does Claude grade, and those answers count as self-marked.

## Stack

- Next.js 16 (App Router, `src/` dir, TypeScript), Tailwind v4, `motion` (Framer Motion) for animation.
- The app's data is in Supabase (Phase 4), behind a React context
  (`src/lib/store.tsx`): `supabase/` holds `config.toml`, the
  migrations (profiles, courses, materials and their pages, pipeline runs, topics, objectives,
  relations, questions, finished sessions, calendar entries, the evidence log, the `materials`
  Storage bucket, the `thumbnails` bucket (slide previews drawn while an upload is processed, read by
  "Which slides were hard?"; `src/lib/server/thumbnails.ts`, 2026-11-24), `save_structure`, the `objective_state` snapshots with `record_evidence`,
  `save_snapshot` and their stale-mark triggers, and the consistent reads `course_structure` and
  `my_data`) (since 2026-12-17 `save_structure` also takes the `courses.structure_revision` its caller read and refuses with 40001 once the topics or objectives changed since; the connector's add_topics, add_weak_spots and edit_* tools plan again from a fresh read, `withFreshStructure` in `src/lib/jobs/jobs.ts`, so two calls at once can't both make the same objective; the browser's saves don't send one yet) and the pgTAP tests; generated types are in
  `src/lib/supabase/database.types.ts`; env variables are listed in `.env.example`. Every table is
  owner-only under RLS, children reference parents with the owner or course in the key, and the
  browser can't write evidence or snapshots: only `POST /api/evidence` does, with the service
  role. `src/lib/supabase/server.ts` has the server client (session cookie or `Authorization:
  Bearer`) and the secret-key client; `env.ts` throws "isn't connected" when variables are
  missing (routes answer 503); `rows.ts` maps rows to the mastery types (pure); `browser.ts` is
  the browser client; `cookieClient()` is for server actions. Auth (Task 4): `src/proxy.ts`
  (session refresh, signed-out redirect, CSP with a nonce; `src/lib/csp.ts`, `src/lib/auth/` are
  pure), actions in `src/app/auth/actions.ts` (sign-up and an unconfirmed log-in offer to resend
  the confirmation email: `resendConfirmation`, 10 s between sends; production Supabase's per-user email interval must be no longer), screens `/sign-in`, `/sign-up`, `/forgot-password`,
  `/reset-password`, callback `/auth/callback`, Account card in Settings, and the root layout shows
  "isn't connected" without the env vars. `react/no-danger` is an error (one reviewed exception: KaTeX's output in `MathText`). e2e specs import `test`
  from `e2e/fixture.ts`, which signs in a throwaway student; Playwright reads the Supabase URL and
  keys from `supabase status` (stack must be up) unless `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`
  and `SUPABASE_SECRET_KEY` are set.
  `src/lib/server/` holds route helpers (`student.ts`: 503/401 and the verified user), the
  Supabase `SnapshotStore`, the job store and job start/run adapters, `model.ts` (the step caller:
  Orca's key, metering, per-call budget guard), `usage.ts` (metering and the daily sums),
  `rate-limit.ts`, `security.ts` (security events), `grade.ts` (the prose grader) and
  `materials.ts`. Screens only talk to `useOrca()`. `src/lib/supabase/app-rows.ts`
  (pure) maps the app's types to rows and back, and computes the changed rows a structure save sends.
  Tables added in Phase 4's second half: `model_usage` and `rate_limits` (7c) and `security_events`
  (7b), all service-role only; `pipeline_runs` gained `objective_ids` and `security`. Since:
  `profiles.default_review_config` (account default), `courses.review_config` nullable (null
  inherits), `profiles.orca_notes` / `courses.orca_notes` (Notes for Orca; the slider columns
  `default_weights` / `weights` were dropped 2026-10-25), `security_events.kind` `orca_notes`, `questions.deep`, `relations` rebuilt between topics
  (`from_topic`, `to_topic`, four types, `material_id` nullable), `exams` (owner-only, in
  `my_data`), `question_feedback`, `session_progress`, `courses.schedule` (class times and review
  days), run status `paused`, material status `removed` with
  `archived_with_material` on topics and objectives, `connector_tokens`, and `canvas_connections` /
  `canvas_links` (service-role only).
  Env vars (`.env.example`): the Supabase three, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` (with
  `ORCA_MODEL_PROVIDER`, `ORCA_MODEL`, `ORCA_GRADE_MODEL`, and `OPENAI_BASE_URL` /
  `ANTHROPIC_BASE_URL` for a proxy or the tests' fake API), `ORCA_JOBS`, `SITE_URL`
  (where emailed links come back; required in production), `ORCA_DAILY_BUDGET_USD` (the
  service-wide daily ceiling; unset = none), `TRIGGER_*`, `CRON_SECRET` (the dead-run sweep,
  `GET /api/cron/runs`, registered daily at 05:10 UTC in `vercel.json` since 2026-11-07: it also
  resumes uploads held by the daily limit; pages following a run also ask `POST /api/runs/check`
  once it's past its 40-minute limit). Per-student daily caps are in `src/lib/limits.ts`
  (1,000 pages and 2M tokens a day since 2026-11-07; a Canvas import of a whole course is one day).
- The server's provider and model come from `src/lib/model-config.ts`: `ORCA_MODEL_PROVIDER`
  (`openai` | `anthropic`; set, its key must be set), else `OPENAI_API_KEY` before
  `ANTHROPIC_API_KEY`; `ORCA_MODEL` overrides the default (`gpt-6.1-sol` / `claude-opus-5-5`) and
  must be priced. `ORCA_READ_MODEL` (2026-11-08, owner: the small model reads, the strong one
  writes) runs the reading steps (`READ_STEPS`: map, objectives, reconcile, link, transcribe,
  describe, reflect) on a cheaper model of the same provider; generate and deep stay on
  `ORCA_MODEL`, grading on `ORCA_GRADE_MODEL`. Jobs run on Trigger.dev, so the variable goes there too. OpenAI goes through its Responses API in the same `completeJson` (strict schema
  from `src/lib/openai-schema.ts`, explicit caching of the material, same bounds and metering).
- Model calls, on either provider, go through `completeJson` (`src/lib/llm-server.ts`:
  10-minute timeout, at most 2 retries of transient failures, spend-limit answers never retried,
  every reply's tokens reported to `onUsage`). Load the `claude-api` skill before writing any model
  call if it's available; prices live in `src/lib/pricing.ts` with their source and date. Without a
  key, uploads are saved without generating anything and prose answers are self-marked; the same
  when model grading is turned off for a student (`/api/llm/status` → `grading: "self"`).
- Unit tests: `node:test` with Node's type stripping (Node ≥ 22.6), run with `npm test`.
- Browser tests: Playwright (`e2e/`, `playwright.config.ts`), run with `npm run test:e2e`. It starts
  `next dev` on port 3100 (reuses a running one locally, never in CI) at the 1194×834 frame size; each test gets a fresh
  browser and a fresh throwaway student on local Supabase. First run: `npx playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM_PATH` to
  an installed Chromium (cloud containers ship one at `/opt/pw-browsers/chromium-*/chrome-linux/chrome`).
- CI: `.github/workflows/ci.yml` runs typecheck, lint, unit tests and build, and in a second job
  starts the Supabase CLI stack on the runner and runs `test:db`, `check:isolation`,
  `check:evidence` and the Playwright suite against the fake Anthropic API (a guard step fails the
  job if a real model key is set; traces and the Supabase containers' logs uploaded on failure), on
  pushes to `main`, `backend-implementation` and `phase-*` and on pull requests.

## Design tokens (already in `src/app/globals.css`)

Colors: `prussian #151D3A`, `wisteria #839BEC` / `wisteria-deep #5B78D8`, `periwinkle #AFB5F2` /
`periwinkle-deep #8C93DE`, `alice #E1ECFA` / `alice-deep #B4C8E6`, `parchment #FCF7F4` /
`parchment-deep #E3D9D2`, `orca-shadow #D9D0CB`, `ink-deep #0A0F22`. Font: Gabarito, served from
the repo (`@fontsource-variable/gabarito` through `next/font/local` in `src/app/layout.tsx`).
Deep shades are used ONLY for the bottom "lip" shadow and strokes.

Utilities: `lip-{1..10}` sets the offset shadow size, `lip-{alice|wisteria|periwinkle|ink|parchment}`
sets its color, `pressable` sinks the control into its lip on :active, `eyebrow` = tracked caps label.

Type scale from Figma: H1 40 bold, H2 28 semibold, Button 17 bold, Caption 14 regular; big headlines
34–68 bold; eyebrows 15 semibold tracked 1.5px.

## What exists (a map; read the code for detail)

All 11 Figma screens are built. Where things live:

- `src/lib/mastery/` — pure learner model (FSRS fold `applyAnswer`/`stateAt`, progress, agenda,
  sessions, streak, snapshots). Bump `RULES_VERSION` in `objective-state.ts` whenever the fold's
  result could change, and record its hash in `tests/mastery/snapshot.test.ts`.
- `src/lib/course/` — pure course-structure ops (confirm, merge, rename…), matching, weights
  (`topicUses`), the Atlas's topic graph layout (`topic-graph.ts`).
- `src/lib/deep-review.ts` — dive sizes (minutes per question, presets, the longest dive).
- `src/lib/store.tsx` — `useOrca()`: loads the student's data once, saves optimistically in order
  (structure via `save_structure`, evidence only via `POST /api/evidence`, the rest under RLS).
  Structure changes in the browser only through `editStructure`; jobs change it on the server.
- `src/lib/pipeline/` — upload pipeline (map and objectives part by part, reconcile, generate; no model check of the
  questions since 2026-10-06), prompts and zod schemas; `topup.ts` writes more questions after a
  session and a deep review's harder ones (`runDeepReview`, the "deep" step, called by
  `POST /api/deep-review` when a deep review starts; questions marked `deep`, asked only there);
  `link.ts` is the link step (topic links from names and summaries, after each upload and from
  "Find connections" on the Atlas, `POST /api/relink`).
- `src/lib/connector/mcp.ts` + `src/lib/server/connector.ts` (chats: `src/lib/connector/chat.ts`, `src/lib/server/connector/chats.ts`; the recap: `src/lib/connector/recap.ts`, `src/lib/server/connector/recap.ts`; v0.9 adds `set_chat_course` and `chat_recap`) — **the Claude connector** (2026-11-04, owner's pivot:
  Claude teaches in the chat the student already uses; Orca keeps score). An MCP server at `POST /api/mcp/<token>`
  (one JSON-RPC message per POST, no stream); `INSTRUCTIONS` scripts the session (setup questions, check first,
  `material_for` before teaching, Claude writes and grades in a cram, confidence before the reveal, never opens the
  vault, progress lines unasked, follows `mode`). **v0.4 (2026-11-10, cram mode;** contract
  `docs/superpowers/specs/2026-11-10-cram-mode-contracts.md`, migration `20261110130000_cram_mode.sql`, pgTAP 19;
  Orca makes no model calls in a cram: Claude writes and grades, Orca stores, counts and schedules**)**, eleven tools:
  `course_state` (exams with `cramming` and `scope`, topics with counts, every objective's derived status and recall with
  `detail: "full"` (the default) or none with `"summary"`, what's due now, `examFocus` (the topics of the exams in the
  window: within 7 days or cramming), `budget` (the daily model budget), `writing` (top-up runs in flight), `vault`
  (held-back materials by name only), `mode` (`day-of` / `exam-week` / `normal`) and `cramming` (the exam's id)),
  `next_questions` (Orca picks: what's due (in urgency order), then exam focus, then unflagged objectives, those two
  groups heaviest first by course weight × exam-scope weight inside the window (`examScopeWeights`,
  `src/lib/course/weights.ts`; weight 0 never drawn, as the agenda's due list); per objective unseen questions first; `count` 1 to 5; when nothing askable exists and `write` (default) it
  starts a top-up and answers `pending`, or says why it won't; never an empty list without a reason), `set_exam` (date +
  topic ids, `cramming`, `scope` (`ExamScope`: per-objective weights with their evidence, validated against the course's
  live objectives); `remove: true` deletes it), `questions_for` (the older draw, kept; no keys), `check_answer` (the
  student's words; Orca grades choice and exact answers itself and prose through `gradeAnswer`, records full credit with
  its own grader, `source: "connector"`, and the reported `help` and `confidence`, returns the key, explanation and the
  rubric grader's `errorType`; when it can't grade, or in a cram (`mode` isn't normal: Orca makes no model calls then, so
  `next_questions` and `flag_check` start no top-up either), it answers `needsSelfGrade` with the key), `record_answer` (an answer
  Claude graded against the key: `grader: "claude"`, full credit with `help: "none"`, half with `hint`, a miss with
  `shown`, no `errorType` on an answer found correct; for a choice or exact question Orca checks the words against the stored key and its result wins,
  `corrected: true`), `flag_check` (a *check me* flag per objective the student asked about or got wrong, `said`
  screened; `strength: "struggled"` writes `flag_source: "connector-struggled"`, back to learning; writes questions for
  ones with none), `material_for` (each objective's anchored pages, at most 6 pieces cut at 2,500 characters, never from
  a held-back or removed material, `heldBack` counts the skipped ones; `src/lib/server/connector/material-for.ts`),
  `add_questions` (questions Claude wrote, checked like generated ones in `src/lib/connector/question-check.ts`: the
  pipeline's structural rules, `isExpressionAnswer`, the math check, the sanitiser, anchor pages that exist; refused per
  item with a reason; stored `source: "claude"`, `tier: null`; since 2026-11-10 an objective no live, non-held-back
  material teaches takes a question without an anchor, stored `unanchored` (`questions.unanchored`, migration
  `20261110170000`, the one way past the database's anchor check) and shown as not course-specific like an inferred
  objective's, the result's `note` saying so), `add_material` (pasted text through
  `src/lib/server/text-material.ts`, shared with `POST /api/materials/text`, `holdBack` defaulting by type; since
  2026-12-13 also `pages: [{ n, text }]` for material with pages of its own, stored page for page under the student's
  numbers so places and anchors cite them (text is cut every 12,000 characters, so a deck's "Page 3" headings named
  pages Orca didn't have; numbers may skip, each page at most `LIMITS.pageChars`, and a range across a gap counts
  when both ends exist, `locatorInPages`); text with two or more page or slide headings followed by text is refused
  with how to resend it as pages (`pagedText`, `src/lib/material/paged-text.ts`); each refusal's code is the
  `connector.tool-fail` line's reason, and `upload.finish` carries `missingPages`; or
  `file: true` for an upload link to `/add-material?course=…&type=…&holdBack=1`, which the page reads) and
  `log_evidence` (a `work` event: a problem Claude set and judged, with `basis`, `outcome`, `help`; or a `signal`:
  `got-it` opens a check, `lost` is a struggled flag, `asked-answer` / `asked-harder` are read only; only the server
  writes these, `POST /api/evidence` refuses them). **Mastery rules v4** (`RULES_VERSION` 4, `tests/mastery/cram-rules.test.ts`):
  `help: "shown"` counts as a miss (Again), `hint` is assisted (half credit, Hard), `grader: "claude"` unassisted;
  `applyWork` folds like an answer (`basis: "claude"` assisted); `applySignal` as above; `AnswerEvent` carries `help`,
  `confidence`, `errorType`. **Hold-back** (`materials.held_back`, `src/lib/material/hold-back.ts`: default for Past
  exam and Practice exam): `startUpload`, the text and web routes and the Canvas import take `heldBack`; the upload
  pipeline maps a held-back material's objectives but writes no questions and no warm-up from it; top-ups and dives
  skip it (`sourceFor`); "Keep hidden for a practice test" (`data-part="hold-back"`) on Add material and per batch
  row, a "Held back" badge (`data-part="held-back"`) on the upload card. **Cramming** (`exams.cramming`,
  `exams.scope`): Enter cram mode (`data-part="enter-cram"`, top right of the course page, in place of the old Dive in
  pill; since 2026-11-22 there is no exam card and no Cramming switch in the Exams modal) opens the cram page's setup
  for the next exam (the professor's words as `professor` evidence, the files, worries, hours a day; Confirm sets
  `cramming`); while cramming the CRAM MODE banner has Open plan, Study with Claude (`/settings#connector` until a
  token exists) and Stop cramming (`cram-stop`); Edit scope is on the cram page. Inside the window the agenda
  weighs objectives by course × scope weight (`useAgenda`). **Since 2026-11-10 (branch `cram-scope`, after the step 8
  deploy):** the setup picks the files the exam covers (`cram-materials`, one `cram-material[data-id]` per non-removed
  material, lectures and notes ticked, held-back files tickable) and asks hours a day (`cram-hours-pick[data-hours]`,
  `cram-hours`, the total line `cram-hours-total`; `scope.budget.hours` still stores the total), so `scopeFromSetup`
  weighs objectives taught only in unpicked files 0 with a `professor` "not in the files the exam covers" note and
  stores `scope.materialIds`; `course_state` detail full lists `materials` and each objective's `materialIds`, detail
  summary replaces each exam's `scope` with `scopeSummary` (`inScope`, `excluded`, `sources`, `budget`), and a cramming
  exam without a budget gets a `plan` from 2 hours a study day with `plan.defaulted: true`. **Since 2026-11-10 (branch
  `cram-per-day`):** the time budget is entered per day (`CramBudget.perDay`, half-hour steps, 0 = a day off; `hours` and
  `daysOut` derived; `src/lib/mastery/cram-budget.ts`; the setup shows a row per remaining day, `cram-day[data-day]` +
  `cram-day-hours`, and "Same for every day", `cram-hours`), the plan uses each day's own hours with spent minutes split
  at today, and `set_exam`'s `scope.budget` merges over the exam's (`perDay`, `today`, or the older `hours`; objectives
  and sources left out keep the scope), per the contract's per-day addendum. **Since 2026-11-10 (branch `cram-schedule`):**
  the plan carries `days`, a schedule from the start of the cram to the day before the exam (today = today's split; later
  days walk through the remaining need, 60 nominal minutes per unverified objective at its weight scaled to the hours
  ahead, weak spots first then the heaviest, one topic after another; past days recomputed and marked met or short from
  `spentByDay`), and each topic a `covered` state (untouched / in-progress from `touchedObjectiveIds`, evidence since
  `budget.since` / done); the page shows them as a column per day (`cram-schedule` > `cram-day-col[data-day]`) and a chip
  on each topic row (`cram-topic[data-covered]`), per the contract's schedule addendum. The rubric grader names an `errorType` from the fixed list
  (`src/lib/grading.ts`). Tokens are minted in Settings → AI connector (`/api/connector`; only their sha256 is
  stored, `connector_tokens`, migration `20261104090000`) and pasted into Claude or ChatGPT as a custom connector with no sign-in.
  **Since 2026-11-30 (owner; spec `docs/superpowers/specs/2026-11-30-connector-links-design.md`, branch `connector-links`):**
  any number of links per student, each named by the student (1–40 characters, unique among their active links, case
  ignored; links made before are "Unnamed"), listed by name in the tile (it scrolls inside), renamed or disconnected one
  at a time (`/api/connector/[id]`; `src/lib/server/connector/links.ts`). Disconnect is a soft delete
  (`disconnected_at`, migration `20261130090000`): a disconnected hash never signs in, the row stays. The MCP route logs
  `connector.call` with the link's id. Rolling the code back past that migration is unsafe (roll forward). Either way,
  the URL is the secret, so the proper OAuth route is still to do (`docs/SETUP-HOSTED.md` §8). The protocol module is
  pure and tested with a fake `ConnectorTools` (`tests/connector/`); the Supabase-backed tools only read and write the
  token's student. Open cram-mode questions are in `docs/TO-DISCUSS.md` (2026-11-10).
- `src/lib/canvas/` + `src/lib/server/canvas.ts` — **Canvas import** (2026-11-04, plan
  `docs/superpowers/plans/2026-11-04-canvas-import.md`): Settings → Canvas takes the student's Canvas site and access
  token (checked against `/users/self`, stored AES-256-GCM-encrypted with a key derived from `SUPABASE_SECRET_KEY`;
  `canvas_connections`, service-role only). `/import/canvas` lists their active Canvas courses (`GET /api/canvas/courses`)
  and `POST /api/canvas/import { canvasCourseId }` creates or updates the Orca course: assignments with a due date become
  exams (name says exam/midterm/final/quiz/test) or `hw`/`lab` calendar entries, the syllabus becomes a ready material,
  and every PDF/.pptx in the modules (in order) and then the file list (by the number in the name, `sequenceNumber`,
  then posting date) goes through `startUpload` → Storage →
  `processUpload` → job, exactly as a browser upload (assigned = module unlock date else the file's creation date).
  Every imported file counts as covered (owner, 2026-11-08). **Import opens a picker first** (owner, 2026-11-08):
  `GET /api/canvas/courses/:id/files` lists what the import would pull, grouped by module, every new file ticked and files
  already in Orca fixed; `POST /api/canvas/import` takes `fileIds` and pulls only those (dates and the syllabus always).
  `canvas_links` records every imported Canvas object, so importing again adds only what's new; the
  route pulls files until a 200 s budget and reports `files.remaining`, and the page keeps calling. The pure module
  (`api.ts`: classification, file picking, Link pagination; `client.ts`: bearer client with injectable fetch, downloads
  follow the signed redirect without the token) is tested in `tests/canvas/`; migration `20261104100000`, pgTAP 16.
  Token auth only; OAuth needs a developer key from the university's Canvas admins (`docs/SETUP-HOSTED.md` §9).
- `src/lib/logs/`, `src/lib/server/log.ts` + `log-sink.ts`, `src/app/admin/logs/` — **the app's log** (2026-11-30, owner): warn and error lines and milestones are stored in `app_logs` and read in the admin view's Logs tab (`/admin/logs`) and "Recent logs" on `/admin/users/[id]`.
- `src/lib/server/admin.ts` + `admin-queries.ts`, `src/app/admin/`, `src/app/api/admin/*` — **the admin view**
  (2026-11-10, owner-only, read-only): `/admin` (tiles and the users table), `/admin/users` (sortable by spend and
  last active), `/admin/users/[id]` (courses, uploads with run status and cost, spend by step and by day, sessions,
  the last 200 evidence events a page at a time, feedback, security events, rate-limit windows), `/admin/questions`
  (every thumbs down with its question, filter by reason; ups/downs per course) and `/admin/spend` (by day for 30
  UTC days, by step, by model, grouped as `docs/COST-LOG.md`'s query is). **The gate:** `profiles.is_admin`
  (migration `20261110120000`), written by nothing in the app, only by SQL in the dashboard
  (`docs/SETUP-HOSTED.md` §10); a trigger refuses changes to it (and to `last_active_at`) from a student's session.
  `forAdmin` fronts every `/api/admin/*` route and `requireAdmin` every `/admin` page: signed out, a plain student
  and an unknown id all get **404**, never 401/403, so the routes don't say they exist; every admin read is a
  `security_events` row (kind `admin_read`, the route in `quote`). The figures are summed by service-role-only SQL
  functions (`admin_*`, revoked from students; pgTAP 20). The pages are server components rendered from the
  database, so `isAdminPath` skips the store's loading screen (or the 404 would never reach the response).
  Figures Orca doesn't record (page views) say "not recorded". **Heartbeat:** `POST /api/heartbeat`
  (`src/components/layout/Heartbeat.tsx`, mounted once the store is ready) sets `profiles.last_active_at` for the
  verified user once per 5 minutes while a tab is visible, under the `heartbeat` rate limit; nothing waits on it.
- `src/lib/jobs/` + `src/lib/server/jobs/` + `src/trigger/` — upload and top-up jobs (`ORCA_JOBS=inline|trigger`). A queued
  upload can be **paused** from the Uploads tab (`POST /api/runs/pause`, one run or a whole course's; run status `paused`,
  uploads only, migration `20261031100000`): it leaves the queue (nothing waits behind it, never taken for dead) and
  Resume puts it back in line by upload time. Since 2026-11-24 a file uploaded again from the add-material page is a
  new copy with its own run (no duplicate check), even if an earlier copy is paused or failed.
  A running upload can be **stopped** (`POST /api/runs/stop`, `stopRun`: failed with `STOPPED_ERROR`, the queue moves
  on; a job still alive can't revive it, its final save checks the run is still running). A retried upload (Try again)
  keeps the failed run's `at`, so it goes back to its place in line.
  Settings' Disconnect buttons (Canvas, Claude connector) ask first (2026-11-07). Material can be **removed**
  from a course (`DELETE /api/materials/:id`, `removeMaterial`): file, pages and calendar entry go, the row stays with
  status `removed` (not loaded; hash cleared so the file can be uploaded again), the objectives only it taught and a
  topic it created that has no live objective left are archived with `archived_with_material` (migrations
  `20261031110000`, `20261031120000`), which the pipeline's matching leaves out so they aren't read as rejections;
  restoring or confirming by hand clears the flag.
- `src/lib/server/` — route helpers, model step caller (`model.ts`), grading, usage metering, rate limits.
- `src/lib/model-config.ts`, `llm-server.ts`, `pricing.ts`, `limits.ts` — provider choice, model calls, prices, every limit.
- `src/lib/untrusted/` — sanitising, prompt data blocks, injection screen, output validation.
- `src/lib/material/read-pdf.ts`, `read-pptx.ts`, `read-docx.ts` (+ `ooxml.ts`, `unzip.ts`, `kind.ts`), `src/lib/uploads.ts` — PDFs, .pptx decks and .docx documents (2026-11-24; how a .docx is cut into pages: `docs/TO-DISCUSS.md`) to
  Storage, read on the server into `material_pages`. The upload page takes several files or a whole folder at once
  (`filesFromDataTransfer` walks dropped folders; `src/components/upload/BatchList.tsx` is the per-file list with
  type and dates prefilled from the page's shared defaults; files are sent one after another, each row showing where
  it is; a file Orca can't read is listed as skipped). The page also takes **pasted text** (owner, 2026-11-07: one
  paste box, the type picked decides how it's read; `POST /api/materials/text`, named "Syllabus (pasted), Nov 7") and
  a public AI-chat share link; **"AI chat" is a material type** (migration `20261107130000`): only that type gets the
  transcript treatment (speakers labelled, the header, the chat rules in `TYPE_RULES`), whatever the material is
  called. **The warm-up** (owner, 2026-11-08; `src/lib/mastery/warmup.ts`): a course's first upload also
  writes one ordinary question for its ten heaviest objectives (`WARM_UP_WRITES`, in `runUpload` beside the marked ones), so a
  course with nothing flagged has something to try: the trail's empty state shows START as "Try N questions"
  (`data-part="warmup-start"`), the sidebar a "Warm-up · 5 min" card (`todoCards`' `warmUp`), both to
  `/session/<slug>?kind=quick&warmup=1`, a quick-style session over up to five unflagged objectives with an askable question,
  heaviest first (`warmUpCandidates`); a miss makes a weak point as anywhere. Offered only while nothing in the course is in
  rotation or waiting on a check. Three files or more is a bulk upload (owner, 2026-10-27): the
  rows' dates hide behind "Add dates". Every material counts as covered (owner, 2026-11-08: "How far has the class
  got?", `materials.upcoming` and "Mark covered" were removed; migration `20261108100000`) (a .pptx: one page per slide, its text, tables and speaker notes; no
  pictures, and no slide figures; see `docs/TO-DISCUSS.md`). Handwritten and scanned PDF pages (the "Handwritten notes"
  switch, a notes app's PDF, or a page with no text) are marked `needs-vision` and read from their images by the
  `transcribe` step at the start of the upload job; typed slides that draw a figure (an image 100 px+ or 25+ paths,
  template artwork ignored) are marked `needs-figure` and the `describe` step appends "[Figures: …]" to their text
  (`src/lib/pipeline/transcribe.ts`; plan in `docs/superpowers/plans/2026-10-18-handwritten-notes.md`). **Drawing
  pages (2026-11-29, PRs #107–#109):** the pages read from their images and the slide previews are drawn by PDFium
  (`@hyzyla/pdfium`, WebAssembly) and encoded by sharp (`src/lib/material/render-page.ts`); question figures, which
  paint sentences over using pdf.js's text positions, stay on pdf.js (`render-slide.ts` `openPdf`). Each file is
  opened once per job and drawn one page at a time (`src/lib/server/figures.ts`), and previews come after the reading.
  Why: notes-app handwriting (millions of pen-stroke paths per page) and photo scans took pdf.js 450–600 MB a file and
  killed the 0.5 GB Trigger.dev workers out of memory; PDFium draws the same images in about 170 MB.
- `src/components/` — `ui/` primitives (AnchoredBubble, Spotlight, InlineConfirm, Kbd among them), `onboarding/` (OnboardingTips, TipBubble), `layout/` (TopBar, AppShell, LoadingScreen: the shared full-screen wait, NavBar: on a course page its
  gear opens that course's settings), `quiz/` (QuizRunner, DeepReviewSetup, DiveModal, QuizEnd,
  RateQuestion, ShortAnswer, TruthTable), `config/` (ClassMeetings, ReviewDays, ConfigRow,
  ExamsModal, NotesForOrca), `review/` (the review screen's tabs and upload cards), `settings/`
  (Account, ClaudeConnector, CanvasConnection, YourMetrics; YourAI is hidden), `upload/`
  (BatchList), `calendar/`, `map/`, `path/`, `atlas/` (TopicGraph), `auth/`, `brand/`, `store/`
  (SaveStatus); `src/lib/motion.ts` holds every animation preset.
- `src/app/` — routes (`/` is the courses map; `/home` redirects there; `/welcome` the old onboarding screen; `/new-course`, `/course/[slug]/…`, `/quiz/…`, `/session/…`, `/add-material`,
  `/import/canvas`, `/settings`, `/calendar`, auth screens, `/api/*` including `deep-review`, `relink`, `runs/*`,
  `connector`, `mcp/[token]` and `canvas/*`). Run
  `npx next typegen` before `tsc` after adding a route.
- `e2e/` — Playwright specs, one per area; `fixture.ts` signs in a throwaway student. Tests find
  things by `data-level`, `data-visual` and `data-part`; keep those attributes stable.
- `docs/samples/ald/` — the real ALD decks for the extraction scorer, **not committed** (gitignored; removed from the
  history 2026-10-27 before the repo went public: course material isn't ours to publish; `docs/samples/README.md`).
  Tests use the generated stand-in deck `makeDeck()` in `tests/fixtures/pdf.ts`. `docs/OBJECTIVES-ALD.md` is the benchmark.
- Deploy: Vercel (https://orca.us.com, the only address to use, e.g. for `ORCA_MCP_ORIGIN`) builds `backend-implementation` (Production);
  pushes to other branches get Preview deploys at most. **Nobody pushes there by hand any more:**
  `.github/workflows/deploy.yml` merges `main` into it (after pushing new migrations) whenever CI
  on `main` is green, so merging a PR into `main` is the deploy (`docs/SETUP-HOSTED.md` §5 lists
  the two secrets it needs for migrations). Production env vars (Vercel → Settings →
  Environments → Production): the Supabase three, `SITE_URL`, `ORCA_JOBS=trigger` with
  `TRIGGER_SECRET_KEY`, and the model key (`OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`) with
  `ORCA_MODEL` if not the default; without a key the upload page says "No AI connected". Changing an env var needs a new deploy (Actions →
  Deploy → Run workflow, or Redeploy on the deployment's page).
  Jobs run on Trigger.dev in production (since 2026-11-05; `TRIGGER_SECRET_KEY` is a Prod key of
  Amanda's project `proj_cafvbqanvngbcfvnpmqv`, also the default ref in `trigger.config.ts`). The
  Deploy workflow deploys `src/trigger/` there on every merge to `main` (the `TRIGGER_ACCESS_TOKEN`
  and `TRIGGER_PROJECT_REF` repository secrets are set since 2026-11-07). The tasks read their own
  env vars from Trigger.dev's Prod environment, not Vercel's (`docs/SETUP-HOSTED.md` §2 step 4,
  including `ORCA_JOBS=trigger`, without which a finishing job can't start the student's next one);
  `trigger.config.ts` installs `pdfjs-dist`, `@napi-rs/canvas`, `@hyzyla/pdfium` (its `.wasm`) and `sharp` in the
  image (`build.external`), or pages can't be drawn. The tasks run on the default machine (0.5 GB; the owner won't
  pay for larger, 2026-11-29): keep page drawing one page at a time. The first jobs failed
  with "No matching branch env" until the SDK was told to send no preview branch
  (`src/lib/server/jobs/start.ts`; `docs/SETUP-HOSTED.md` §2).

## What to build next

`docs/BACKEND-ROADMAP.md` is the plan. Phases 1–4 are built and live; Phase 7 (the MCP connector)
has a first version and Canvas import is built (2026-11-04); Phases 5 and 6 haven't started. Next
by the owner's priorities: the 2026-11-08 plan from Phase 3 on, then the open items above. Before
tuning extraction, run `npm run score:extraction` with a key (and the local ALD decks) and record a
baseline. Phases: (1) mastery core on-device, (2) uploads create
topics, objectives, weights and relations (on-device), (3) scheduling and sessions, (4) Supabase
(auth, tables, Storage, snapshots, server-side pipeline), (5) relation mastery, exams and calendar,
(6) ALD drills, (7) MCP connector. Build each phase with
`superpowers:writing-plans` → `superpowers:subagent-driven-development`; plans go in
`docs/superpowers/plans/` (phases only; bug fixes use Fix mode, see Conventions). Animation next steps are in `docs/ANIMATION.md`.
Phase 5's "relation mastery" was written for objective-level relations; relations are topic-level
now, so that part needs rethinking before it's planned.

## Invariants (ported from ai-native-learning-platform)

- Learner state is derived. Every answer appends an `EvidenceEvent`; objective state, topic progress
  and island level are computed from events and the clock. Never store or write mastery directly.
- Exposure is not mastery. Uploads, reading and connector signals may raise priority; only scored
  answers count toward mastery, and self-marked answers count half. A grading failure records nothing.
  The one exception (owner, 2026-11-22): the student marking a weak spot mastered in the List view
  (a `mark` event, rules v5) masters it at once, shown as marked by them, with a spaced check later.
- Check exactly when the domain allows (bit strings, numbers, Boolean expressions by truth table).
  Use a model grader only with a structured rubric.
- Course-specific questions carry a source anchor into the course material. Questions for inferred
  objectives have no anchor and must not present themselves as course-specific. The one exception
  (2026-11-10): an objective no live, non-held-back material teaches may take a connector question
  without an anchor, stored `unanchored` and shown exactly like an inferred objective's.
- No silent placeholders: a fallback or unknown value must never look like a computed one. Throw, or
  show an explicit empty or unknown state. This applies to existing code you touch.
- When live credentials exist (Supabase, Anthropic), run the live check. A typecheck around a live
  dependency is not the same claim.
- Don't add a dependency when an existing one solves the problem. Don't add a persistence layer
  without recording why in `docs/BACKEND-ROADMAP.md`.
- Pure domain modules (`src/lib/mastery/`, content catalogues) use relative imports ending in `.ts`
  and `import type`, so `npm test` runs them with Node's type stripping.

## Animation architecture (the "clear path forward")

- Everything visual that will move is already an SVG `motion.path`/`motion.div`: islands, orca, waves,
  trail, nodes. Target parts via `data-part` attributes.
- Presets in `src/lib/motion.ts`: `spring`, `fadeUp`, `popIn`, `stagger`, `page`, `floatIsland(seed)`,
  `driftWave(seed)`, `swimOrca`, `pulseHalo`, `drawTrail`. Add new ones there, never inline.
- Buttons/chips/cards press via CSS (`pressable`), not JS, so they stay cheap.
- Lists use `stagger()` parents with `fadeUp` children; modals/result cards use `popIn` + `AnimatePresence`.
- Next steps when ready: orca follows a path on the map (`offsetPath`), islands animate between their
  four mastery looks (trees sprout from `r` 0 when a level is reached), trail segments fill as topics
  complete, confetti on quiz end.

## Conventions

- Keep screens thin: data from `useOrca()`, visuals from components, timing from `motion.ts`.
- **UI text stays minimal (owner, 2026-11-24).** Pages should be clean and explain themselves
  through layout, labels and controls. Don't add subtitles under headings, blurbs restating
  what a section is for, "how this works" paragraphs, or cheerful filler. A short label or a
  state the student needs to act on (an error, an empty state, a confirmation) is fine. When
  something really needs explaining, put it behind an info icon beside its label: a tooltip of one
  or two sentences on hover or focus (`ui/InfoTip`, built on `ui/AnchoredBubble`).
  When in doubt, leave the explanation out.
- **Main pages fit the window (owner, 2026-11-27).** Calendar, Add course, Settings (Preferences,
  Connections), Your progress and Add material don't scroll in a 1280×800 laptop's window (about
  1280×680 after the browser's bar): titles are 32 px, explanations sit behind `InfoTip`, Connections
  are 2×2 tiles whose setup opens in a pop-up (`settings/ConnectionTile.tsx`), and Add material picks
  File, Link, Text or AI chat by tab. Only growing lists scroll inside their card (an upload's file
  list, Your progress's courses, a busy day in Week view).
- Pixel values from Figma are fine inline (`text-[22px]`, `rounded-[20px]`); colors must be tokens.
- **Fix mode (the default for bug fixes and small changes).** Make the narrowest fix, then run
  only `npx tsc --noEmit`, `npx eslint` on the changed files, and the one unit test file covering
  the change (add a test only for mastery rules, security or data loss). Check UI changes by hand
  in `npm run dev` or with one e2e spec, not the whole suite. Run `npm run test:db` only when a
  migration changed. No plan doc, no subagents or reviews, no worktrees. Update docs only when
  setup or a decision changed. Commit messages are one or two lines. If the path you fix has no
  log line for the failure you were chasing, add it (Errors and logs, below).
- **Errors and logs (owner, 2026-11-29).** Every new feature ships with its log lines, and any
  existing path found without them gets them when it's touched. Server routes and jobs write one
  structured line per request or job step through `src/lib/server/log.ts` (`requestLog`: a
  "canonical log line", Stripe's pattern; `logLine` for one-off events), with `end()` reached on
  every path, the thrown one too (`src/app/api/evidence/route.ts` is the model). Each line carries:
  - who and what: `event` (`area.action`, e.g. `evidence.record`), `studentId` and the ids it acted
    on (course, objective, question, run, material);
  - the outcome: `status`, and for every refusal or failure a short stable `reason` code (`no-course`,
    `conflict-structure`, `error`), so one cause can be counted across students; a thrown error adds
    `errorFields(e)` (class, message and stack, whole (owner, 2026-11-30));
  - where the time went: `ms` total and `log.step("name", …)` around each awaited database, Storage,
    model or network call (`ms_<name>`).
  Levels: `info` success, `warn` an expected refusal (4xx, a deferral), `error` a 5xx or a failure
  nobody sees (an `after()` task, a job step, a swallowed catch: a `catch` that doesn't rethrow
  always logs). Never log what the student wrote (answers, notes, reflections, file or page text),
  tokens, keys, cookies or emails: ids and codes only (OWASP Logging Cheat Sheet). A route test
  asserts the line's `reason` on one refusal and that the student's words aren't in it
  (`tests/server/evidence-route.test.ts`). Errors shown to the student say what happened and what to
  do; the log line says why.
  Since 2026-11-30 a line worth keeping is also a row in `app_logs` (spec
  `docs/superpowers/specs/2026-11-30-admin-logs-design.md`): every `warn` and `error`, and the
  milestones in `src/lib/logs/events.ts` (`MILESTONES`). `forStudent(request, { event, route }, …)`
  and `forAdmin` open the line, so a route names its event and pattern there and calls
  `log.milestone(event, data)` on success; jobs and one-off events use `logEvent`. `data` and `ids`
  are typed per event and hold ids, codes and counts only; error messages and stacks are kept whole
  (owner, 2026-11-30: the one exception to "never what the student wrote"). The browser reports
  crashes, failed saves and the milestones it saves itself through `POST /api/client-log`. Rows are
  read in the admin view's Logs tab (`/admin/logs`) and kept forever.
- **Tests: read `docs/TESTING.md` before writing one.** In short: pick the lowest layer that sees the bug
  (unit, pgTAP, `check:routes`/`check:connector`, Playwright); add a step to the flow the change belongs
  to instead of a one-off test; cover signed out, another student, one bad input, doing it twice and the
  limit where they apply, and no more; fake only the model and setup rows students can't write; break
  the code once to see a security or data-loss test fail.
- **Merge or deploy gate (once, not per change).** Before merging a branch or deploying: `npm test`,
  `npm run test:db`, `npm run test:e2e`, `npm run check:isolation`, `npm run check:evidence`,
  `npm run check:routes`, `npm run check:connector`.
- **Phase work** (a new roadmap phase or a large feature) still uses the plan doc and task-by-task
  flow described above, with Fix mode's checks per commit.
- `npm run dev` for the preview.

<!-- TRIGGER.DEV SKILLS START -->
## Trigger.dev agent skills

This project has Trigger.dev agent skills installed in `.claude/skills/`. Before writing or changing Trigger.dev code (background tasks, scheduled tasks, realtime, or chat.agent AI agents), load the most relevant skill: `trigger-authoring-chat-agent`.
<!-- TRIGGER.DEV SKILLS END -->
