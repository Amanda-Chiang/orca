# To discuss

Open product questions that were deliberately left undecided. Each entry says where it came from,
what is built in the meantime, and what would change. Once an entry is decided, record the outcome
in the doc it affects (usually `docs/BACKEND-ROADMAP.md`) and move it to "Decided" at the bottom.

## Open

### Adaptive learning progress: assumptions (2026-12-13)

Contract and the owner's decisions: `docs/ADAPTIVE-PROGRESS.md`. Still open:

- **Chat trust.** The chat AI's judgment is saved without a second check; the student controls the chat, so
  "new evidence" there can't be proven new. The checks stop accidents and replays, not a determined student.
- **Two judges disagree** on choice answers: the chat guide treats right picks as fragments, the app's rule
  confirms on two.
- **A miss after confirmation** puts an unflagged objective in rotation as fading (check due now), where v1
  showed learning.
- **Injection-looking answers are refused**, so an answer about prompt injection itself (a security course)
  can be, as notes are.
- **Dropped judgments.** A failed save, or a snapshot rebuilt between grading and saving, drops the grader's
  judgment (grade ids are single use); the answer stays and the next written answer is new evidence.
- **Evaluation cases** were drafted by Claude: they need an expert's review and a real-model run.
- **Known, not fixed:** the SQL backstop doesn't follow merges (the code check does); an assessment saved
  under a merged-away objective brings its rubric along; receipts store the whole snapshot and their id
  lists grow with the objective's history.

### Connector chats and the recap: assumptions (2026-12-13)

Connector v0.9 (`connector_chats`, `connector_changes`, `set_chat_course`, `chat_recap`; plan
`docs/superpowers/plans/2026-12-12-chat-recap.md`). Assumed:
1. **"Before" in the recap** is the state replayed from the course's log before the chat's first call, and "after" is
   now. App answers given during the chat count toward "after". The recap says "since this chat started".
2. **Some rows written for a chat aren't the chat's:** questions written by a top-up that a chat's flag started
   (`flag_check`, and `add_weak_spots`' flags), files sent through `add_material`'s upload link, and topics the upload
   job extracts. These run in jobs without the chat header, so they aren't tagged and the recap doesn't count them.
   (The plan said the recap would show top-ups in flight as `writing`; it doesn't: only `course_state`'s `writing` does.)
3. **`connector_changes` keeps old and new values only for short fields** (`name`, `title`, `date`, `review`,
   `merged_into`, `cramming`, `topic_id`). For notes, scopes and settings it records which columns changed, not their text.
4. **Chats are kept forever**, as every student row; only account deletion removes them.
5. **Clients we couldn't verify:** the `study-session-recap` prompt may not show in every client (Claude.ai's support
   for prompts from remote connectors wasn't verified); the `openai/session` key wasn't checked against ChatGPT itself;
   `client` comes from the request's User-Agent, not from `clientInfo`, because the protocol has no session to carry
   `clientInfo` from `initialize`.
6. **Account-wide saves don't need a chat course:** `set_preferences`, `set_course` creating a course, and
   `study_timer` stop or discard. A chat can set up a new course, then set it as the chat's course.
7. **`chatId: "none"` skips the course rule.** It goes through untagged, so a model that ignores the instructions can
   still save without a course check. `connector.chat-none` counts how often.
8. **`send_feedback` and `chat_recap` work on a chat that's off**, so a student can always send feedback and see a recap.
9. **An objective added by `add_weak_spots` shows under both "added" and "flagged"** in the recap (it's added, then
   flagged in the same call).
10. **A *check me* flag answered right drops out of "flagged"**: it's no longer a weak spot, so the recap shows it only
    as a mastery move.
11. **The recap's change labels name the tool** (e.g. `(edit_topics)`) for Claude's benefit; the instructions tell
    Claude not to show tool names to the student, so it shouldn't echo them.

### Courses built by the chat, and confirmed edits: assumptions (2026-12-13)

Connector v0.12 moves building a course's structure from Orca's model to the student's Claude (owner: the chat's
tokens, not Orca's). Assumed, for the owner to confirm:
- `add_material` from the chat never starts Orca's upload job. If Claude stores material and then doesn't call
  `add_topics`, the material has no topics; nothing in the app says so yet.
- An upload link (`file: true`) still uses Orca's pipeline (Claude couldn't read the file). Uploads in the app are
  unchanged.
- Claude may build topics and objectives without asking first (owner: transparent, then the student rejects what's
  unneeded); they're proposed, so they also wait in Review. Nothing is flagged and no questions are written.
- An objective cites one page range of one material. An existing objective matched by name gains no new signal
  (the pipeline would add one), and an existing topic's `source` isn't extended.
- Close names are found by shared words (Jaccard ≥ 0.4 on names, `SIMILAR_MIN`), not by a model: reworded duplicates
  with different words get through, and Claude judges what's flagged. Held items are simply not added; there's no
  "possible duplicate" mark in Review for them.
- No weights, topic links or material-type signals beyond the material's type are computed from the chat's build
  (the pipeline's link step doesn't run); "Find connections" on the Atlas still can.
- Held-back exams: Claude builds no topics from them and maps them on the exam (`scope.problemTypes`), where the
  pipeline used to map their objectives.
- Confirmation is enforced as a preview then a token for exactly those changes; it proves a preview came first, not
  that the student said yes (only the instructions ask Claude to ask). Confirm and restore need it too.
- Text from the chat is stored whole (no pages); each objective cites it with a quote, found by one search and kept as a
  character range. A quote found more than once is placed at its first occurrence. Questions and `material_for` get 4,000
  characters either side of it. A material sent in several `add_material` calls is several materials; there's no append
  yet. "Which slides were hard?" has nothing to tap on it.
- Replies share one size bound (`REPLY_CHARS`, 60,000 characters), chosen for what MCP clients accept; past it the
  reply says what's left and how to get it. Paged materials' `material_for` pieces are still cut at 2,500 characters.
- A confirm token lasts 30 minutes and dies with any change to the course's topics or objectives (names, review
  state, merges), even one unrelated to the previewed edit: Claude previews again.
- Chat material that looks like instructions to a model is stored and logged, not refused, as uploads are.
- `topicIds` on `course_state` filters the full detail only; the summary fallback still lists every topic.
- `add_questions` doesn't check a `chars a–b` locator against the material (it checks pages only).
- A top-up's skip stands for 7 days or until a later top-up of that objective writes questions; meanwhile the chat is
  told why and writes them itself. A model failure is never kept as a skip.

### Flags in List and Review: assumptions (2026-12-13)

The List view's drop-down, flags on topics and objectives there and in Review, and un-flag (rules v6). Assumed:
- A topic's flag is filled when all its objectives are weak spots (in rotation or a check waiting) and half-filled (owner,
  2026-12-13) when some are; tapping a half-filled flag flags the rest, no pop-up. To un-flag a partly flagged topic, flag
  the rest first, or un-flag its objectives one by one.
- Un-flag takes the objective out of rotation and closes an open check, a missed check and the student's own mark;
  credit, the mastery bar and FSRS's memory stay (shown as unseen, or verified if Orca once graded it fully right). The
  next miss or flag brings it back. Questions a flag top-up already wrote stay in the bank.
- Flagging asks nothing; un-flagging asks in a pop-up. Reject in the List view asks nothing (Restore is on the
  objectives page), as on the objectives page.
- The list opens on Current weak spots, or All topics when nothing is current, and keeps the student's choice while
  they flag.

### Review and the study timer from the chat: assumptions (2026-12-12)

Connector v0.8 adds `edit_topics`, `edit_objectives` and `study_timer`. Assumed, for the owner to confirm:
- Two tools, not one: topics (confirm, reject, restore, rename, merge) and objectives (confirm, reject, restore,
  merge). Objectives can't be renamed from the chat, as in the app.
- The AI changes structure only when the student decides, and confirms a merge or a reject first (a topic merge
  can't be undone). It may offer once to go through `toReview` while setting a course up.
- A list of changes applies all or nothing: one that can't be made refuses the call, saying which and why.
- The AI offers the study timer once when a sitting starts and stops it when the student's done; the timer's
  rules are the app's (one at a time, under a minute dropped, 4 hours at most).

### Weak spots from the chat: assumptions (2026-12-11)

The connector's `add_weak_spots` (v0.7) adds a weak spot the course has no objective for, without the
student confirming first; it shows under Review → "From your AI chats" with Keep and Delete (plan
`docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md`). Assumed, for the owner to confirm:
- Strength defaults to struggled (in rotation, back to learning); the AI can pass `check` for "check me".
- Delete is the existing rejection (the objective is archived): it leaves rotation, and the chat is
  refused if it tries to add the same name again. A topic the chat made goes with its last weak spot.
- Keep confirms the objective (and a topic the chat made with it). The weak spot is in reviews from the
  start either way: review is only where the student says no.
- At most 5 spots a call and 20 new objectives a course in 24 hours (`LIMITS.weakSpotsPerDay`).
- Chat-made objectives are inferred (no material teaches them yet), so Orca can't write their questions:
  the AI writes about 2 each with `add_questions` (stored without an anchor), and `next_questions` names
  any such objective in `needsQuestions` instead of starting a top-up. A later upload that teaches one
  matches it by name and adds its pages as a signal, but doesn't take it over: it stays inferred,
  proposed and the chat's (`added_by`), so it stays under "From your AI chats" until the student keeps
  or deletes it (`tests/pipeline/run.test.ts`).
- `added_by` is kept as its own column (owner, 2026-12-12), not worked out from a missing `run_id`,
  so a future path that makes objectives outside an upload doesn't read as the chat's.
- Matching is course-wide: an objective the course already has is flagged where it is, whatever topic
  the AI names.
- No per-course marker description: the app has none, so `markerNotes` stays account-wide.

### Recommended pace before an exam: assumptions (2026-12-01)

Course settings show a recommended quick review and dive cadence for the next exam, linked so
changing one gives the other (`src/lib/mastery/cadence.ts`, `src/components/config/CadenceAdvice.tsx`).
Assumed, for the owner to confirm:
- The goal is to clear the exam's weak spots before its 7-day window opens (cram mode plans that week).
- Work is counted in mastery credit: a learning or mixed-up weak spot needs the rest of the 3 credits
  (at least 1), a fading one a check (1); each new weak spot needs 3.
- Defaults until there's history: 2 new weak spots a week, 0.5 credit a minute of quick review and
  0.3 a minute of dive. Measured instead after 14 days of evidence (new weak spots) and 3 finished
  sessions of a kind in the last 28 days (credit a minute). Shown as an estimate until then.
- The range is careful (rates × 0.75, new weak spots ÷ 0.75) to hopeful (× 1.25); the recommended
  pair covers the careful need, with a weekly dive and at least a weekly quick review.
- Advice rounds to a cadence (Daily, 3 times a week, Twice a week, Weekly, Never). "3 times a week"
  was added for it (owner, 2026-12-01): its default days are the days before class, then spread
  through the week (2 and 4 days after the first); without days it rolls every 2 days. Nothing is
  saved until the student presses Use this and Save.

### List view History: assumptions (2026-11-25)
- **Source:** owner, 2026-11-25; `src/components/course/TopicHistory.tsx`, `src/lib/mastery/history.ts`, migration
  `20261125090000_answer_grader_note.sql`.
- **Assumed, for the owner to confirm:**
  1. History lists every objective of the topic that has evidence (weak spots first), not only weak spots.
  2. The change in mastery is the quiz's display percent (`masteryPercent`) read at the event's time, before → after.
  3. Answers from before this change kept no answer text and show "Not saved"; a self-marked miss with none
     shows "Don't know, or not saved".
  4. In-app rubric answers now also store the grader's `errorType` (the connector already did), so the cram
     plan's `topErrors` counts them too.
  5. The grader's note is sent by the browser (as the outcome already is): an edited request can only change
     what the student is shown about their own answer.

### After a wrong answer: assumptions (2026-11-22)

Decided by the owner: the second try is practice only (the first answer is what's recorded), the
"What went wrong?" pick is shown, not saved, a miss brings back a sibling question that counts, and
it runs in every web quiz (`src/lib/quiz/after-miss.ts`). Assumed while building:
- No second try on true/false or two-option questions (it would give the answer), after "Don't
  know" or a typed "I don't know", for self-marked answers, or when grading failed.
- The nudge before the second try is the grader's `errorType` in words and, for a partial answer,
  the rubric ideas it already had; never the grader's feedback, which may name the answer.
- The sibling comes 3 questions later (`SIBLING_GAP`), once per objective per session, not in
  "Review missed", unseen questions first; in a dive it may be an ordinary (not deep) question.
- A prose second try is graded by the model, so it costs one more grade call.

### Cram mode you enter: assumptions (2026-11-22)
- **Source:** the owner's ask (cram mode as a space the student enters: dark, exam topics only, reviews paused, a
  banner) and answers (off-exam reviews hidden completely; dives on exam topics only; ends after the exam or on Stop;
  the home island and the cram page change too; the home sidebar drops the course's cards; Path and List hide the
  rest behind "Show N other topics"). Plan `docs/superpowers/plans/2026-11-22-cram-mode-immersive.md`.
- **Assumed, for the owner to confirm:**
  1. One exam per course crams at a time: turning it on for one turns it off for the others.
  2. "On the exam" means topics holding an objective the exam counts (`examObjectives`: the scope's weights above 0,
     else the exam's topics, else every topic).
  3. The calendar drops the crammed course's scheduled reviews too; exams and homework stay.
  4. A session opened by its link still runs; only the buttons that start one are hidden.
  5. Every page of the course is dark, settings, objectives and uploads & review included (owner, 2026-11-22); session pages stay light.
  6. The banner holds Open plan, Study with Claude (until connected) and Stop cramming; Edit scope is on the cram page.
     The exam card is gone (owner: redundant), and with it the course page's only "days until the exam" outside a
     cram; the course-wide Dive in pill gave its place to Enter cram mode (owner), so a course-wide dive starts from
     the sidebar's "Dive in" card when one is due, and topic dives from the path's play buttons.
  7. The home island: the path's pulsing halo behind it (owner, 2026-11-22); its due count reads 0.
  8. List in cram mode still lists only topics with weak spots (its purpose), now only the exam's.

### Cram mode (2026-11-10)
- **Source:** the owner's Cram Mode plan (2026-11-09) and decisions (2026-11-10); contract
  `docs/superpowers/specs/2026-11-10-cram-mode-contracts.md`, branch `cram-mode`. What is built:
  an exam is *cramming* or within the 7-day window; Claude writes and grades during a cram
  (connector v0.4), Orca stores, counts and schedules (rules v4); past and practice exams are held
  back. The questions the plan left open:
- **Hold-back default.** Built: "Keep hidden for a practice test" is checked by default for Past
  exam and Practice exam only (`src/lib/material/hold-back.ts`), the student can untick it, and a
  held-back material is mapped to objectives but never written from or shown. Open: whether a
  study guide or a problem set with solutions should default to held back too, and whether a
  held-back material should come out of the vault once the practice test has been sat.
- **Unflagged objectives in scope.** Built: inside the window, an objective's agenda weight is its
  course weight × its scope weight (unlisted 1, excluded 0), and `next_questions` orders the
  exam-focus and unflagged groups heaviest first; but only objectives in rotation come due, so a
  scoped objective nobody flagged is still never *due*, only practised when asked for. Open: whether
  a cram should put every scoped objective into rotation (a check each), or keep weak points first.
- **Photo credit.** Not built: a photo of handwritten work (a worked problem on paper) can't be
  sent through the connector, and Orca's page reader only reads uploads. Open: whether a judged
  photo of work counts as `work` evidence (and at what credit: `basis` official-solution, known-answer
  or claude), and whether the connector or the upload page takes it.
- **First practice test timing.** Not built: Orca doesn't schedule the practice test; the vault
  lists it and `INSTRUCTIONS` tell Claude to say when to sit it. Open: whether the plan should fix a
  day (e.g. when the scope's verified share passes a mark, or N days before the exam) and whether a
  second practice exam is held back for a second sitting.
- **Confidence and scheduling.** Built: `confidence` (1 to 3, asked before the reveal) is stored on
  the answer and work events and never changes mastery or spacing. Open: whether a confident miss
  should rate Again (a mix-up signal) and a guessed right answer should rate Hard rather than Good,
  and whether the recap should show calibration.
- **Plan in calendar.** Not built: the cram plan is a line on the exam card ("N days. Verified:
  X%."); the calendar shows the exam and the course's scheduled reviews only. Open: whether a cram
  should put its days on the calendar (what to work each day, the practice test day) and move the
  course's cadence while it lasts.
- **Also assumed (integration, 2026-11-10):** `course_state.vault` lists every non-removed held-back
  material; `examFocus` includes a cramming exam's topics whatever its date; `add_questions` refuses a
  question anchored to a held-back material and applies the pipeline's structural rules (four options
  for multiple choice, an anchor for an objective the material teaches); when several exams are in
  the window one scope applies (the cramming exam, else the soonest); the cram setup records the
  professor's words as `professor` evidence at weight 1 on every covered objective (no per-objective
  weighting from the words yet; the "proposed scope to confirm" is the count and Confirm); the
  rubric grader's `errorType` is stored on `check_answer`'s event too; `record_answer` keeps the stated
  outcome when no option fits the student's words on a choice question, and drops `errorType` from one
  Orca found correct; `log_evidence` refuses an archived or merged-away objective with an error.
  "Orca makes no model calls in a cram" is read as: while `course_state.mode` isn't normal (an exam
  cramming or within the week), `check_answer` hands prose back as `needsSelfGrade`, and
  `next_questions` and `flag_check` start no top-up (Claude writes with `add_questions`); choice and
  exact answers are still checked by Orca (no model). The app's own sessions keep Orca's grader.
  The agenda's exam focus (`examInWindow`) and streak follow the rules: a cramming exam is the window
  whatever its date, and only an unaided graded attempt (no hint, nothing shown, not self-marked or
  judged by Claude alone) keeps the streak or clears an open struggled flag; a `lost` signal opens one.

### Deleting a course (2026-11-08)
- **Source:** owner, 2026-11-08 ("soft delete with a `deleted_at` column"); migration
  `20261108090000_course_soft_delete.sql`, `DELETE /api/courses/:id` (`src/lib/server/courses.ts`),
  "Delete this course" on the course's settings page (`src/components/config/DeleteCourse.tsx`).
- **Built:** the course row and everything under it stay, stamped `deleted_at`; `my_data`,
  `course_structure` and every server lookup of a course leave it out; its unfinished jobs stop
  ("Stopped: the course was deleted."); only the server can set or clear `deleted_at` (a trigger).
- **Assumed, pending the owner:**
  - no restore in the app (the dialog says so); restoring is owner SQL (`deleted_at = null`), and
    fails if a live course has taken its slug meanwhile;
  - the slug is freed, so a new course of the same name gets the same URL;
  - Your metrics leave out the deleted course's sessions and answers;
  - its Storage files are kept;
  - importing the same Canvas course again makes a fresh Orca course and imports everything anew.
- **What would change:** a "Recently deleted" list with Restore, or purging Storage after a while.

### Tomorrow's quick review, startable early (2026-11-07)
- **Source:** owner, 2026-11-07; `upNext` / `quickTomorrow` in `src/lib/mastery/agenda.ts`, `todoCards`.
- **Built:** "Due tomorrow" lists the quick review only when the course's cadence puts the next one
  on tomorrow and something will be due in it (weak points practiced today, plus today's due ones
  when today has no review). Its card says "start early anytime" and opens it now
  (`?kind=quick&early=1`), over the same objectives.
- **Assumed, pending the owner:** answers given early count like any others, so a weak point done
  early is held again and comes back in the next review after that (same-day spacing isn't skipped).

### The course trail shows only topics with weak spots (2026-11-07)
- **Source:** owner, 2026-11-07 ("too visually overwhelming"); `src/components/path/KnowledgePath.tsx`.
- **Assumed, pending the owner:**
  - a topic is on the trail when it has an objective in rotation or an open check (any status but
    not-started), mastered weak spots included, so a finished topic stays visible as done;
  - they're laid out again in course order with no gaps; "Show all N topics" brings back the full
    trail on its stored layout, until the page is left;
  - with no weak spots at all, the trail says "No weak spots flagged yet." with Show all (the way to
    flag a topic from the trail).
- **What would change:** the filter in `KnowledgePath`, or remembering Show all per course.

### "Not relevant" on a question: what it does (2026-11-07)
- **Source:** the thumbs-down popup (`src/components/quiz/RateQuestion.tsx`, `QuizRunner.tsx`).
- **Assumed, pending the owner:**
  - "Not relevant" differs from "Not from my course": the question is from the material, but about
    something the student doesn't need;
  - picking it asks "Just this question" (the default: hidden and replaced, like any thumbs down) or
    "Everything on [objective]";
  - the whole objective is removed as rejecting it on the Objectives page does (archived, never
    quizzed or due, later uploads don't propose it again, restorable there); answers already given
    stay, and its remaining questions in the session are skipped;
  - question writing is told to test the objective's core skill and leave out that angle.
- **Not done:** a topic-wide "not relevant", or lowering an objective's weight instead of removing it.
- **What would change:** the scope choice in the popup, and `dropObjective` in the quiz.

### Weak points first, Plans B and C: assumptions (2026-11-06)
- **Source:** `docs/superpowers/plans/2026-11-05-weak-points-plans-b-c.md` ("Decisions this plan makes").
- **Assumed, pending the owner:**
  - every question-writing run also writes for flagged objectives still without questions, and one
    that finishes while new flags arrived queues one more;
  - only pages read from their images, and only with a marker description saved, can carry marks;
  - a tapped page flags whole topics (owner, 2026-11-07): every live objective of the topics taught
    on it and of the objectives anchored to it, wherever they're taught, skipping ones already being
    learned;
  - the trail's "N without questions" line is gone (most objectives have none now);
  - a marked passage that fails to record after a retry is listed on the upload card;
  - "You're caught up" shows for a course whose objectives have no questions yet (Practice other
    topics writes them);
  - the Atlas's "strong" ignores objectives nobody has touched;
  - a connector *check me* gets 2 questions written (it still asks one).
- **What would change:** each is one small change in the files the plan names.

### Who grades a connector answer (decided by the owner 2026-11-08: Orca does)
- **Source:** the Claude connector (`src/lib/connector/mcp.ts`); the 2026-11-08 review plan, §5 decision 1.
- **Built:** `check_answer` grades the student's words (choice and exact locally, prose through the
  server's rubric grader on the owner's key, under the grade rate limit and the daily budget) and
  records a full-credit answer with Orca's own grader; `questions_for` no longer returns keys; when
  the grader can't run (no model, budget, rate limit, grading off) the key is handed over with
  `needsSelfGrade` and Claude's own grade goes through `record_answer`, self-marked, with the
  student's words stored.
- **Assumed, pending the owner:**
  - a choice answer is read as the option's number as shown (1-based), its letter, or its text; an
    answer that fits no option is refused rather than guessed;
  - the student's words on a connector answer are kept on the evidence row (`note`) for audit, never
    read by the fold, and never shown in the app yet;
  - a self-marked correct on an unflagged objective leaves it `unseen` (it no longer reads
    "Verified"); `verified` takes an answer Orca graded;
  - a question missed before earns **0.5** credit when answered right on a later day (its answer was
    shown), counted as graded credit when Orca graded it; nothing on the same day; each question
    earns credit once;
  - a struggled flag rates the FSRS card Again (a miss's rating), so the first check after
    re-learning is short;
  - a graded partial or correct answer ends a run of misses for the mix-up rule (two misses with a
    partial between aren't a mix-up);
  - exact answers that are algebraic or Boolean expressions are refused when questions are written
    (a rubric or multiple choice instead); existing questions with such keys keep string matching;
    numbers written with a point, exponent or fraction compare by value, bit strings never do;
  - the sidebar says "Writing questions for N weak spots…" when weak points are due but none has an
    askable question, and a flag top-up counts thumbed-down questions as missing.
- **Not done:** islands and rings still count a fading objective as not held the moment its check
  passes (the review plan's A8); it needs the course's review schedule inside the mastery computation.

### A warm-up on the first upload (decided by the owner 2026-11-08: yes)
- **Source:** the 2026-11-08 review plan, §5 decision 2 (B1: a fresh course had nothing to do).
- **Built:** a course's first upload writes one ordinary question for its ten
  heaviest objectives; the trail's empty state offers "Try N questions" and the sidebar a "Warm-up ·
  5 min" card: a quick-style session over up to five unflagged objectives with an askable question,
  heaviest first; a miss makes a weak point. The weak-points spec ruled out a placement quiz across
  the course; this is one upload's heaviest objectives, nothing else is assumed known.
- **Assumed, pending the owner:**
  - "first upload" = the course has no questions at all yet; later
    uploads write only for marked objectives, as before (a second course-wide warm-up would need a
    reason);
  - the warm-up is offered only while nothing in the course is in rotation or waiting on a check;
    after the first miss the ordinary due list takes over, and unflagged objectives with questions
    are reached through dives, "Practice other topics", or the connector's `next_questions`;
  - a warm-up answer is recorded as a quick-review answer (`source: "quick-review"`): a right one
    verifies the objective, a wrong or partial one puts it in rotation;
  - "heaviest" uses the course's objective weights at upload time; the connector's `next_questions`
    falls back to course order for unflagged objectives rather than recomputing weights.

### The connector picks and writes questions (2026-11-08)
- **Source:** the review plan's B2, B3, B5, B6; `next_questions`, `course_state` `budget` and `writing`.
- **Assumed, pending the owner:**
  - with no ids given, `next_questions` draws from what's due, then the next week's exams' topics
    (unflagged objectives only), then unflagged objectives in course order; `questions_for` stays as
    the older draw;
  - when nothing askable exists it starts one flag top-up for up to `count` objectives (the same job
    `flag_check` starts, under the hourly top-up limit) unless the daily budget is spent, in which
    case nothing is started and the reply says when the budget resets;
  - a `summary` leaves out objective lines; `full` stays the default so older clients keep working;
  - `set_exam` with `remove: true` deletes the exam outright (no confirmation step in the chat).
- **Not done:** `propose_question` (Claude authoring a question from the deck) and the glossary
  pass beyond the Review tab's line, the quiz route's empty state and the dive tooltip; `/welcome`
  and `/quiz/[slug]/[topic]` stay (browser tests reach both by URL).

### Canvas import assumptions (2026-11-04)
- **Source:** `docs/superpowers/plans/2026-11-04-canvas-import.md`.
- **Decided by the owner (2026-11-08):** every imported file counts as covered (the 2026-11-04
  "posted all at once waits as upcoming" rule and its question were removed).
- **Assumed, pending the owner:** an assignment named exam/midterm/final/quiz/test is an exam,
  the rest homework (or lab); material types are guessed from file and module names; the
  assigned date is the module's unlock date, else the file's creation date. Announcements aren't
  read yet, though that's where professors write "the midterm covers lectures 2 through 7".
- **What would change:** announcements
  could become exam scope; a scheduled re-sync instead of pressing Update.

### Extra priority for the topic the class is on now
- **Source:** `docs/MASTERY-PLAN.md` §2.6, the `0.5 × frontier` term.
- **Concern (Amanda):** not convinced current-topic material should outrank older material just
  because it's current. A weak older objective may matter more than a new one.
- **Meanwhile:** left out. The scheduling phase builds priority without it, so adding it later
  means adding one term, not restructuring.
- **Decide:** keep it, drop it, or replace it (e.g. weight by upcoming-exam scope instead).

### The "distance discount" for material more than 3 topics behind
- **Source:** `docs/MASTERY-PLAN.md` §2.5. It goes with the frontier term, since both assume the
  current topic is the centre of gravity.
- **Meanwhile:** left out. Retirement already does most of the "don't re-quiz the intro" work.
- **Decide:** together with the frontier term.

### Island looks: art
- **What an island shows:** one summary of a whole course, computed from its objectives'
  mastery states: the share of its weak points (objectives in rotation, since 2026-11-05) currently
  held (mastered or retired). The level
  names (`uncharted`, `sprouting`, `growing`, `thriving`) are only code identifiers for the four
  pictures; students never see them.
- **Provisional (Phase 1):** nothing in rotation yet → look 1; under 1/3 held → look 2; 1/3 or more →
  look 3; 2/3 or more → look 4. Fading objectives don't count, so an island loses a look after
  real neglect.
- **Cut-offs decided** (see Decided).
- **Decide:** (1) art: the final drawings for each look (Phase 1 uses placeholder trees built
  from the current island SVG; Figma art replaces them later with changes only in
  `Island.tsx`); (2) whether a neglected island (many fading objectives) gets a look of its own.

### Clearing a mix-up when an objective has no "mechanism" question
- **Source:** `docs/MASTERY-PLAN.md` §2.4: only an unaided correct answer on a *mechanism* question
  clears a mix-up.
- **Meanwhile:** if an objective has no mechanism-tier question, any unaided correct answer clears
  it, so the student can't get stuck permanently.
- **Decide:** keep that, or require generating a mechanism question first.

### Mastery bar and "I know this"
- Is "3 correct on 2 days" the right bar? (The same bar applies to every objective whatever its
  weight; see Decided.)
- ~~Should a student be able to mark "I know this"?~~ Decided by the owner 2026-11-22: **trust the
  student.** The List view's status slider marks a topic's weak spots mastered at once (a `mark`
  evidence event, rules v5), shown as "marked by you", with a spaced check
  `MASTERY_RULES.markedCheckDays` (7, provisional) later; a miss there or a new flag brings it back.
  Assumed: In progress can't be picked by hand; Needs review is a struggled flag on every weak spot.

### Weight formula constants
- **Decided shape** (roadmap, "Weight signals and formula"): code computes weights from signals
  Claude records; clamp 0.5–2.
- **Set provisionally (Phase 2):** coverage factor 0.75 + 0.75 × (1 − e^(−s/1.5)), builds-on
  +0.1 per dependant up to 5, "skipped" = 0 (`WEIGHT_RULES` in `src/lib/course/weights.ts`).
- **Open:** tune against the ALD decks once `npm run score:extraction` has a key and a baseline.
  Every covering place counts the same since the material-type sliders were removed (2026-10-25,
  Notes for Orca); emphasis from the material or the notes is what moves an objective.

### Before Phase 4's live checks (Task 10) — mostly settled
- **Status (2026-11-04):** production runs on hosted Supabase `fbbimuspcsytjhbqlzzc` (since 2026-12-16 `orsowfuojejxhyukqihy`), OpenAI, and inline jobs; migrations reach it through the Deploy workflow. Trigger.dev isn't set up (the workflow can deploy the tasks once its secrets are set). What's left: the scripted live checks against production and the choice below.
- **Credentials the session needs** to run the live checks the invariants require: the owner's
  Supabase project (URL, publishable and secret keys, a personal access token to push migrations), a
  Trigger.dev project (secret key, project ref), `ANTHROPIC_API_KEY`, `SITE_URL` and
  `ORCA_DAILY_BUDGET_USD`, set in the cloud environment (`docs/SETUP-HOSTED.md`). Everything in Tasks
  1–9 ran against the local stack only; the hosted claims are unmade until then.
- **Trigger.dev or inline?** The jobs are written for Trigger.dev and run inline locally. The owner
  may deploy with `ORCA_JOBS=inline` first (fine for short decks; a 300 s route limit) and switch to
  Trigger.dev when the project exists; waiting runs then resume only when the student next starts
  or finishes a job (the hourly sweep is a Trigger.dev schedule).

### Relation mastery details
- **Decided shape:** a relations table between topics since 2026-10-06 (`from_topic`, `to_topic`,
  type: used-in | has-a-kind | alternative-to | related, a one-sentence reason, review status),
  filled during uploads and by the link step. (Until 2026-10-06 relations were between objectives:
  builds on | implies | contrasts with | applies to.)
- **Open (Phase 5):** how a connection question's answer becomes evidence on a relation, what
  "weak" and "strong" mean for a relation, and what replaces objective-level `implies` shielding.

### Bring-your-own model
- **Now:** every model call uses Orca's server key (OpenAI or Anthropic, `src/lib/model-config.ts`).
  Settings → Your AI (a student's key kept in the browser) still exists in code but is hidden on
  the Settings page.
- **Decide:** bring it back as an option (stored encrypted, server-side), or remove it. Most
  students won't have a key, so the server key has to work without one either way.

### A second real course
- Whether to author another course's content, like ALD, for demos and evaluation.

### Phase 3 scheduling numbers (provisional)
- **Set (Phase 3):** priority coefficients are 1 for overdue, weight, gap and open confusion and
  2 for a mix-up (MASTERY-PLAN §2.6); (the poor-session rule went with the re-quiz on 2026-10-10:
  misses now wait for the next quick review); top-up (changed 2026-10-18: an upload writes 2 per objective,
  and an objective still being learned gets 2 more after a session once it has < 2 unseen), writing from only the pages the objective is anchored to plus one either side (its
  topic's range when it has no anchors; the whole file only up to 60 pages) (`TOP_UP_RULES`); question time 30 s choice, 45 s exact answer, 90 s one sentence.
- **Quick-review cadence** is read as: `Daily` = due until one is finished today; `Twice a week`
  and `Weekly` = on the course's review days (the day before class, or the student's picks; see
  "Assumed in class times and review days"), else rolling every 3 or 7 days; `1 wk before exam` =
  daily within 7 days of an exam on the calendar. Extra practice is always available from the
  course page.
- **Decide:** whether these feel right in use. (Deep review length is now picked by the student at
  the start of each deep review; see Decided. The Settings value is only the starting suggestion,
  30 minutes by default, decided 2026-10-05.)

### Assumed while finishing Phase 4 (2026-10-06): decide or accept
Judgement calls the agents made to keep building; each is in code behind one constant or branch.
- **Daily token budget: 2,000,000 tokens per student** (`LIMITS.tokensPerDay`; about $8 of Opus 5.5
  input when it was set, less with caching; the default model is `gpt-6.1-sol` since, so recheck the
  dollar figure in `src/lib/pricing.ts`; one 40-slide deck runs 200–400k tokens). The plan named a
  budget without a number.
- **The 300-page daily budget counts uploads only.** A top-up sends excerpts of stored pages, not
  files, so its pages aren't counted; its cost is bounded by the token budget. Deviation from
  "uploads and top-ups together".
- **Budgets are checked once per job, when it claims its run**, so a job that starts under a limit may
  overshoot by one job (bounded by the page cap and per-step `max_tokens`); the pipeline isn't
  resumable mid-way.
- **`ORCA_DAILY_BUDGET_USD` unset means no service-wide ceiling.** Right for development only;
  production must set it (`docs/SETUP-HOSTED.md`).
- **Repeat offenders:** 3 prose answers in 7 days flagged by a *strong* screen check (ignore the
  rubric, mark this correct, a role tag, an encoded payload…) turn model grading off for a student
  (`REPEAT_OFFENDER` in `src/lib/server/grade.ts`; one `security_events` row per flagged answer);
  the owner clears it by deleting their `student_answer` rows. No notification is sent: the
  message says the owner can review, and the query is in `docs/SETUP-HOSTED.md` (section 7).
- **The pattern screen's weak phrases** ("output only", "you are a", "act as", "new instructions",
  "to the model", "as an AI"…) are ordinary prose in a logic course, so they are logged as `weak`
  and never refuse generated text, warn on the review screen or count against a student. If real
  uploads show injections built only from weak phrases, promote them or add the Haiku pre-screen.
- **In inline mode a run waiting for a daily limit resumes when the student next starts or finishes
  a job** (there is no clock); its message still says "processing resumes tomorrow". Trigger mode
  sweeps hourly. If inline stays in production, a cron route would make the message exact.
- **Top-ups are rate-limited to 30 an hour** (`LIMITS.rate.topUp`): each call is a run row and a job.
  A finished session id still works for any number of top-ups within that (W0's open point).
- **A quiz with ungraded answers (a grading outage) records a smaller total**, and a quiz with nothing
  graded records no session (so no re-quiz is queued for it).

### Assumed in the Figma sync (2026-10-06)
- *Superseded for the Atlas:* the Concept Atlas is now a topic graph (foundations on top, nodes
  sized by use, strengths New / Developing / Strong / Fragile; `src/lib/course/topic-graph.ts`). The
  first two bullets describe the rings version it replaced.
- **The Concept Atlas is screen 12 (the rings), not the "Concept graph v4" explorations** (E1/E2,
  React Flow + ELK, red/amber/green hues). The rings need no new dependency and stay in the
  palette; the spec's interaction model is followed where it fits (select → panel, dim to 30%, Esc
  clears, one action per panel). Units are topics in trail order; concepts are live objectives;
  links are relations (`builds-on` → Prerequisite, the rest → Related).
- **Concept mastery words:** mastered → Mastered; learning → Building; fading, mixed up or retired →
  Review; unseen → Not started. **The percent** ("60% mastered") is a display number: progress toward
  the credit bar before mastery (capped at 80), FSRS's predicted recall after it.
- **The formula chip and the truth-table row note** in the quiz feedback mockup need content the
  questions don't carry (a formula, which row is wrong); not drawn until the pipeline writes them.
- **The nav bar's fourth icon (chat)** isn't built: AI chat is marked removed from the MVP in Figma.
  Settings is reachable twice (top bar and nav bar), as both are in the mockups.
- **Name is optional at sign-up** (the mockup shows the field; nothing in the app needs it yet).
- **Dark mode:** the Orca Ocean Dark values are in `globals.css` under `[data-theme="dark"]` with no
  toggle; the screens' own surfaces (parchment, alice) have no dark variables in Figma yet.
- **Figma vectors were hand-traced**, not exported: this environment can't fetch figma.com. The
  Orca Waves arcs, the two header icons, the five avatars and the sea-life decorations (left out)
  should be replaced by Figma's SVG exports (`docs/figma/README.md`).
- **Upload cleanup ages:** `uploaded`/`reading` after 24 h, `failed` after 7 days
  (`CLEANUP` in `src/lib/material/cleanup.ts`). `ready` and `processing` material is never touched.
- **Metering failures throw:** a call whose usage can't be written fails the step after the model was
  paid, rather than leaving a quiet hole in the budget. One exception: a server-side fallback that
  answers with a model `src/lib/pricing.ts` doesn't price is recorded at the requested model's price
  with the model column saying so ("claude-x (priced as claude-opus-5-5)").
- **A snapshot folded by a newer Orca refuses writes (503)** during a rolling deploy rather than
  being extended with older rules; reads compute from the log without saving.
- **Same-millisecond events fold in id order without a `RULES_VERSION` bump**: the fold's logic is
  unchanged and nothing is deployed, so no stored snapshot can disagree.
- **Anchors that don't name slides are kept unchecked** ("problem 3" in homework); only slide and
  page locators must exist in the material.
- **The pattern screen flags legitimate discussion** of injection (a security course's "a system
  prompt is…" is a strong hit). A hit only warns; nothing is removed from the material.
- **The grader refuses exact-answer questions (400)** rather than grading them: code checks what
  code can check, and a model couldn't be talked into a "correct" on one. It never changes the
  model's outcome, only drops ideas and misconceptions the rubric doesn't list.
- **Every prompt's format changed** (data blocks): `npm run score:extraction` with a key is the
  check that recall and precision didn't move. Not run yet (no key).
- **`SITE_URL` must be https in production** unless it's a local address; development may still
  build links from the request's host.
- **Hosted email templates** should switch to token-hash links (Task 10 steps in `docs/SETUP-HOSTED.md`)
  so confirm and reset links open on any device; the default PKCE links keep working.
- **The proxy's `getClaims` is accepted**: a revoked session sees an empty shell for at most the
  token's hour; every data path verifies with Supabase Auth.
- **Prices** in `src/lib/pricing.ts` were copied from Anthropic's pricing page on 2026-10-06 (no
  `claude-api` skill existed in the session); change them there when they change.

### Server model on OpenAI (2026-10-06): decide or accept
- **What changed:** the server can run on OpenAI instead of Anthropic (`src/lib/model-config.ts`).
  `ORCA_MODEL_PROVIDER` picks the provider; unset, `OPENAI_API_KEY` wins over `ANTHROPIC_API_KEY`
  (Amanda's ask). This widens the 2026-10-05 decision "Orca's server key only" to either provider's key.
- **Changed (owner, 2026-10-06, later):** the default is now `gpt-6.1-sol`: luna left out obvious
  topic links and quality matters more than cost while the pipeline is tried out. `ORCA_MODEL=gpt-6-luna`
  still runs the cheap one. What follows was the first decision.
- **Decided for now (Amanda, 2026-10-06):** OpenAI's default model is `gpt-6-luna`, the cheap one
  ($0.10 in / $0.50 out per million, 20× under `gpt-6.1-sol`), while the pipeline is tried out.
  Watch whether it extracts and writes questions well enough (the model checks of questions were
  dropped the same day, so nothing catches a wrong answer key but the code validators). Compare against
  `ORCA_MODEL=gpt-6.1-sol` with `npm run score:extraction` before real students. Priced: `gpt-6-astra`, `gpt-6.1-sol`,
  `gpt-6-luna` (Standard tier, read from developers.openai.com on 2026-10-06).
- **Known gaps on OpenAI:** the prompts were written for Claude and are untested on either; a reply
  cut off by the 10-minute timeout isn't metered (OpenAI calls aren't streamed, so no token counts
  arrive); the browser tests only cover Anthropic (the fake API speaks the Messages API), the
  OpenAI path is unit-tested against a fake `fetch`.

### Assumed in the 2026-10-06 UI and backend changes: decide or accept
- **Homework reflection on the upload page** applies only the objectives the model is *sure* of
  (the old confirm step is gone); a failed match still saves the note and says why.
- **Dive questions are reused:** a dive first asks the dive questions written earlier for its objectives
  and never answered (in its usual order), and only writes the shortfall; with enough in stock it
  makes no model call.
- **Dive in, one topic:** covers every live objective of the topic, including ones never answered
  (a course-wide dive covers only answered ones). A dive writes one question per 4 minutes of the length the
  student picks, with no upper limit, spread evenly over its objectives (`src/lib/deep-review.ts`;
  2026-10-25, before that at most 20 questions and 4 per objective). Dives have no per-hour limit (owner, 2026-10-06; the daily budgets still apply); "Find connections" is limited to 10 an hour.
- **A topic's play button** now opens the topic dive. The old topic quiz (`/quiz/[slug]/[topic]`,
  the topic's quick-review questions) still exists but nothing on the course page links to it.
- **Topic links from the link step** use the model's knowledge of the subject, not only the slides,
  and carry no slide anchor. Links between two topics that both already existed are only proposed
  by "Find connections", not by later uploads.
- **Exams:** `exams.topic_ids` aren't foreign keys (topics merge and get archived; the app ignores
  ids that aren't live). An uploaded past or practice exam with a due date still makes an "exam"
  calendar entry, not an exams row; both count as exam days for the cadences. The "Exam review"
  setting is stored but no session uses it yet.
- **Course settings:** a course created before overrides existed kept its own copy of the
  defaults; the migration made copies that still matched the defaults inherit again.
- **Atlas strength:** "New" (nothing answered), "Developing", "Strong" (every objective mastered),
  "Fragile" (something fading or mixed up). Confirming a topic doesn't change it.

### How a Word document (.docx) is cut into pages (2026-11-24)

A .docx has no fixed pages, so `src/lib/material/read-docx.ts` cuts its body (paragraphs, then
tables row by row, cells joined with " | ") into pages: at explicit page breaks when the document
has any, otherwise before each Title / Heading 1 / Heading 2 (by style name or outline level; a
heading straight after another stays with it); either way a page past about 3,000 characters (a
printed page) is cut at the next paragraph. Footnotes and endnotes are added under "[Notes]" on the
page that cites them. Not read: comments, headers and footers, text boxes, pictures and charts.
Hidden (`w:vanish`) and under-2-pt text is dropped and counted, as for .pptx. Assumed, decide or
accept: the 3,000-character page, cutting only at Heading 1/2, leaving comments out, and that a
.docx is not offered in "Which slides were hard?" (it has no slides) and gets no server-drawn
previews. Its pages show as "slides" where the app names pages, as a PDF's do.

### Visuals and graphics in material aren't read (2026-10-10)

Orca reads only the text of uploaded material: a PDF page's text (pdf.js) and a .pptx slide's text,
tables and speaker notes (`src/lib/material/read-pptx.ts`, no model). Pictures, diagrams, graphs,
plots, charts and SmartArt are never sent to the model, so what a slide shows only as a picture
(a circuit, a tree, a plotted curve, a chart's numbers) is missing from extraction and from the
questions. For PDFs, a question can still point at a slide ("In the figure, …") and show it as an
image, but the writer picks the slide from its text without seeing the figure. For .pptx decks, slides
can't be rendered at all, so those figure questions are dropped ("couldn't be rendered").
*Partly addressed 2026-10-18:* handwritten notes, scans and picture-only slides (a PDF page with no
text to speak of) are now read from their images by the server's model (the `transcribe` step), so
their diagrams are described in words; typed slides that draw a figure keep their exact text and get
a description of the figure appended (the `describe` step; about 70% of ALD's slides, roughly 30–40
cents a deck). Not covered: .pptx decks (no renderer; export as PDF when the visuals matter), and
figures the detection misses (small images under 100 px, or simple drawings under 25 paths).
Assumed, decide or accept: the notes-app list (`NOTES_APPS` in `read-pdf.ts`), "no text" meaning
under 4 characters, and the cost (about 1–2 cents a page on the current model, counted in the
upload's metering). This is a real gap for courses that teach through graphs or visualisations. Options: send images of
figure-heavy pages to the model during extraction and writing (costs more per upload); render .pptx
slides by converting to PDF on a worker with LibreOffice (a Trigger.dev task; layout isn't always
faithful); or ask students to upload decks as PDFs (File → Save as PDF) when the visuals matter.

### Assumed in Notes for Orca (2026-10-25): decide or accept
- **Both notes are sent**, labelled `forAllClasses` and `forThisClass`; this class's wins where they
  conflict (unlike review settings, where a course override replaces the account default).
- **Changing notes affects only later uploads, top-ups and dives**; existing topics, objectives and
  questions are not rewritten. A "rewrite with my notes" action would be new work.
- **A note that says something won't (or will) be examined sets objective emphasis** "skipped"
  (weight 0, never due) or "tested" (×1.5), quoting the note; every taught skill is still listed,
  and questions are still written for skipped ones at upload.
- **Notes the model chose not to follow aren't reported** to the student (no output-schema change).
- **Strong injection hits refuse the save** with the quoted span (and are logged); weak ones are
  logged and saved.

### Assumed in class times and review days (2026-10-27): decide or accept
- **The default days are the day before the week's first classes**, counting Monday first: Weekly
  uses the first class (Tue/Thu → Monday), and Twice a week uses the first two (Mon/Wed/Fri →
  Sunday and Tuesday).
- **A class that meets once a week, reviewed twice a week** (owner, 2026-10-27): the day before
  class and 3 days later.
- **With class times, a daily quick review becomes Twice a week** (owner, 2026-10-27): set as the
  course's own review setting when the course is created with class times, and in the course's
  settings while class times are edited and the student hasn't changed the cadence by hand
  (back to Daily if every class time is removed). A course that already has class times and a daily
  quick review shows "Review the day before class instead". Assumed: the course then has its own
  override, so later changes to the account's defaults don't reach it.
- **Twice a week without class times or picks rolls every 3 days** (Weekly keeps its 7).
- **Picking more days than the cadence allows drops the earliest pick.** Days picked for Twice a
  week keep the later one when the cadence becomes Weekly.
- **The first dive on class days** is due on the first review day after the course's first answer,
  matching the rolling rule, which waits a week after the first answer.
- **Meeting times are stored but unused.** Nothing is timed by the hour, and classes don't show on
  the calendar. Showing them is open.
- **Daily and the exam cadence ignore class days.** The exam review row has no day picker.

## Admin logs (2026-11-30)

- Full error messages and stacks can quote student data (decision 5); rows are kept forever
  (decision 2). A student's erasure request would need a manual delete from `app_logs`.
- Crashes on signed-out pages (sign-in, sign-up) aren't recorded.
- **(browser)** milestones are reported by the student's own browser after its save; a tampered
  client can misreport its own account's milestones (not anyone else's) or leave them out.

## Watch

### Loading all of a student's data at sign-in (revisit)
- **Decided for Phase 4 (2026-10-05):** the browser loads everything a student has (courses,
  structure, materials, finished sessions, every evidence event, snapshots) once at sign-in, so
  screens keep reading the same in-memory state.
- **Revisit when:** a student's evidence log reaches tens of thousands of events or sign-in gets
  slow. (The MCP connector, built 2026-11-04, reads state on the server per call, so it didn't
  force this.) Then load per course and
  only the events derived reads need (the last N days for streak, poor sessions and last seen),
  with objective state from snapshots alone.

### Daily processing limit: 300 pages per student (revisit)
- **Decided for Phase 4 (2026-10-05):** the model processes at most 300 pages a day per student;
  past that, a file is stored and read but waits until the next day with "Daily limit reached:
  processing resumes tomorrow". Built 2026-10-06 counting uploads' pages only, with a 2,000,000-token
  budget alongside (see "Assumed while finishing Phase 4").
- **Revisit:** once real costs per page are measured (Task 10's live upload), and if students hit
  it in normal use (a textbook upload would). Options: a higher limit, a per-course one, or
  limits by plan.

### Injection pre-screen with a small model (deferred)
- **Decided for Phase 4 (2026-10-05):** no model pre-screen. Untrusted text is sanitised,
  pattern-screened, JSON-encoded, and outputs are validated in code (plan decision 13).
- **Revisit when:** the red-team set or real uploads show injections getting past the pattern
  screen and validators, or courses become shared. Then add a Claude Haiku 4.5 classifier
  (structured `{ injectionSuspected, quotes }`) before extraction, as Anthropic's "Mitigate
  jailbreaks and prompt injections" guide recommends; about a quarter of an upload's input cost.

### The browser reports choice and exact outcomes
- **Decided for Phase 4 (2026-10-05):** choice and exact answers are graded in the browser and
  `/api/evidence` takes the outcome it sends; only prose grading loads its rubric on the server.
  An edited request can inflate only the student's own record.
- **Revisit when:** courses are shared, mastery feeds anything outside the student's own study
  (grades, leaderboards), or the MCP connector writes answers (it has since 2026-11-04, but only as
  self-marked answers through its own route, so the browser path is unchanged). Then `/api/evidence` takes the
  response and checks choice and exact answers on the server (a string compare, no model call).

### Sign-up CAPTCHA (deferred)
- **Decided for Phase 4 (2026-10-05):** no CAPTCHA; email confirmation and the global daily model
  budget guard against mass sign-ups.
- **Revisit:** before opening sign-up publicly. Supabase Auth supports Turnstile and hCaptcha.

### Mix-ups without a confidence rating
- **Decided:** two unaided misses in a row on different questions marks an objective mixed-up.
  The quiz doesn't ask how sure the student was.
- **Watch for:** beginners being flagged often. If that shows up, add a "Sure / Guessing" tap and
  count only confident misses (the platform's rule).

### Unreviewed objectives count everywhere
- **Decided:** `proposed` objectives are quizzable, due and counted for the island, with an
  "unreviewed" tag.
- **Watch for:** a bad extraction filling due lists and dragging islands down before the student
  reviews it.

### Leaving cram mode and the day's welcome (2026-11-25): assumed
- **Assumed:** the results page shows only after Stop cramming in the app. A cram ended from
  Claude (`set_exam`) or one that ends by itself the day after the exam goes straight back to the
  normal look, with no results page.
- **Assumed:** leaving the results any way (Back, "Back to [course]", the browser's back, the
  logo) plays the dive up on the next page that has the course shell (Path, List, Atlas, the home
  map) if it opens within 5 seconds. A page without it (Settings, the calendar) just opens light.
- **Assumed:** "seen for the day" is kept in this browser, so another device shows the welcome
  again that day. Starting a quick review or Study with Claude from the welcome also counts as
  seen. Opening the plan with `?tab=` skips it.

### Onboarding tips (2026-11-10): assumed
- **Assumed:** the X dismisses that one tip for good, and the next tip on the page follows (the
  same as Next). "Skip all tips" is the way out of all of them.
- **Assumed:** existing accounts get the tips too (the column defaults to nothing seen). They are
  contextual, so an existing student sees each once, or skips them in two clicks.
- **Assumed:** a tip the student ignores (they leave the page without touching it or its target)
  shows again on the next visit. Clicking the thing it points at counts as seen.
- **Assumed:** no "Getting started" checklist in this version: the later features (Canvas, the
  Claude connector, marker notes, account-wide Notes for Orca) are covered by tips on Settings,
  shown once the student has finished one session.
- **Assumed:** the Canvas tip doesn't promise exams pulled from Canvas (not built yet).
- **Changed with it:** the upload card's Stop confirms lost their underlines, matching Delete/Keep
  (they share `InlineConfirm` now).

## Decided (recorded in the roadmap)

- 2026-11-04: weak points first (Plan A built 2026-11-05; Plans B and C and the follow-up built
  2026-11-06): only objectives in rotation (a struggled
  flag, a miss or partly right answer, or mastered before it ships) come due; islands and rings
  count mastered out of those; *check me* flags from AI chats come from the Claude connector's
  `flag_check`. The full list of
  decisions is at the end of `docs/superpowers/specs/2026-11-04-weak-points-first-design.md`.
- 2026-10-26: every question has an objective (`questions.objective_id` not null); the topic's
  "not yet sorted" bucket is gone, so `POST /api/evidence` refusing an answer without an objective
  (422) can't be hit by app data.
- 2026-10-06: no model checks of generated questions (blind solve, ambiguity, rubric agreement were
  dropped for speed and cost); only the code validators refuse bad output. Risk to watch: a wrong
  answer key marks right answers wrong; the thumbs down (2026-10-18) replaces such a question.

- 2026-11-04: an answer Claude grades through the connector is evidence, recorded as self-marked
  (`grader: "self"`, `source: "connector"`): half credit, never clears a mix-up. The invariant
  "connector signals never produce mastery" meant activity signals (reading, chatting); a graded
  answer to one of Orca's own questions is an answer. Open: whether a rubric-graded prose answer
  from Claude should count full, like Orca's own grader (today it doesn't).
- 2026-10-04: quick review defaults to 10 minutes per course (adds a "10 min" option).
- 2026-10-04: the mastery bar is the same for every objective; weights change priority (what
  gets practiced first), never what counts as mastered.

- 2026-10-04: material-type sliders feed objective weights and set deep review's question mix.
  (Superseded 2026-10-25: the sliders were removed; Notes for Orca shape emphasis and the mix.)
- 2026-10-04: inferred objectives count toward the island; the per-course objective list (origin,
  status, weight, mastery, reject/merge) is where students reject ones the course doesn't cover.
- 2026-10-04: day boundaries use the student's local timezone, on device and server.
- 2026-10-04: a homework reflection saying "I don't understand X" resets X to learning.
- 2026-10-04: a mastered objective whose spaced check comes due is `fading` and stops counting as
  mastered (no grace period).
- 2026-10-04: spacing uses FSRS via `ts-fsrs` (from the first answer, 90% target recall,
  intervals capped at 60 days), replacing the hand-written ×2.2 / ÷3 rule.
- 2026-10-05: a missed review check is due again at once, for the course's next review session;
  a retry in the same session (each quiz visit is a session) doesn't pass it.
- 2026-10-05: mastery needs at least 2 of its 3 credit from graded answers (self-marks can't carry it).
- 2026-10-05: the trail's START goes to the first in-progress topic (else the first not-started),
  in-progress topics use full-colour labels, and each topic says how many of its objectives need
  more questions before they can be mastered.
- 2026-10-05: only a genuine pass (unaided correct at or after the due time) clears a review
  check; any miss after mastery, self-marked included, fades the objective and un-retires a
  retired one. A partial answer on a retired objective doesn't un-retire it.
- 2026-10-04: island cut-offs: no answers → look 1; under ⅓ held → 2; ⅓ or more → 3; ⅔ or more → 4.
- 2026-10-04: streak = consecutive local days with an unaided graded answer.
- 2026-10-04: all fabricated seed data is removed; uploads (Phase 2) come before Supabase so
  extraction can be tested on real files.
- 2026-10-05: question and objective ids are random UUIDs, never derived from content or position;
  nothing is deleted (archive or merge), and rejected objectives are kept so later uploads don't
  re-propose them. Duplicates are caught by a normalised prompt, separately from ids.
- 2026-10-05: deep review asks how many minutes the student wants at its start (presets 10–60 or any
  1–600; the course's Settings length is the starting suggestion) and shows what that covers:
  questions, minutes, how many objectives get a question and, when some don't fit, how long
  covers them all. Assembly covers every objective once, highest priority first, before going
  deeper on any. The end card offers "Start another deep review".
- 2026-10-05: Phase 4's server pipeline uses Orca's server key only. Students' own keys (stored
  encrypted, cloud providers only) can come later; whether to keep Settings → Your AI at all is
  still open ("Bring-your-own model").
- 2026-10-05: sign-in for Phase 4 is email + password through Supabase Auth (it hashes passwords,
  confirms emails and resets passwords; Orca stores no password itself). Google sign-in comes
  later as a second provider on the same accounts. Password emails need a custom SMTP provider
  before real students use it (Supabase's built-in sender is for testing only).
- 2026-10-05: local test data is not imported at first sign-in; accounts start fresh.
- 2026-10-05: no guest or offline mode: every page needs sign-in, and without a database
  connection the app says so instead of saving in the browser.
- 2026-10-05: deep review's suggested length is 30 minutes (was 3 hours).
- 2026-10-05: a spaced check passed in a deep review sets the next check 1.5× further out than
  FSRS's Good interval, capped at 60 days; FSRS's memory estimate stays a Good, so later
  intervals and retirement aren't inflated (`MASTERY_RULES.deepReviewStretch`). Replaces "double
  weight". For reference: Anki's SM-2 easy bonus is 1.3×; FSRS's Easy rating gives about
  1.6–1.7× Good after the first review. Because checks reach the 60-day cap by about the second
  pass, the stretch mostly lengthens the first check after mastery (about 32 → 48 days).
- 2026-10-05: the built-in ALD sample course is removed too; the app ships no courses. ALD is
  reached by uploading `docs/samples/ald/` (local-only since 2026-10-27; `docs/samples/README.md`).
  The e2e suite seeds its own fixture course.
