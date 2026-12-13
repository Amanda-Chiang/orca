# Connector: weak spots from the chat, settings and the calendar (plan, 2026-12-11)

Owner's request (2026-12-11): when a chat with Claude or ChatGPT finds a weak spot Orca has no objective
for, the AI adds it on its own, with no "confirm" from the student, and it goes into review in Orca where
the student can delete it. And almost everything in Settings should be reachable from the connector:
account-wide and course review settings, Notes for Orca, how the student marks confusion, the calendar
of exams, and making and editing exams.

**Status (2026-12-11): built** on branch `connector-parity`: migration `20261211090000`, `planWeakSpots`,
`keepChatSpot` / `deleteChatSpot`, Review's "From your AI chats", `add_weak_spots`, `calendar`, review settings in
`set_preferences` / `set_course` / `course_state`; unit tests, pgTAP 31, a `check:connector` section (2b) and an e2e
in `e2e/review.spec.ts`. After review: objectives matched course-wide, Orca starts no top-up for an objective no material teaches (`next_questions` answers `needsQuestions`, Claude writes them), the calendar follows cadence, exam review can't be Never.

## What the connector already did (no change)

- Notes for Orca: account (`set_preferences.notes`) and course (`set_course.notes`).
- How the student marks confusion in handwritten notes (`set_preferences.markerNotes`; account-wide
  only: the app has no per-course marker description).
- Class times and review weekdays (`set_course.schedule`), course name, creating a course.
- Exams: create, edit (date, title, topics, cramming, scope) and remove (`set_exam`); one course's
  exams in `course_state`.

## What this adds

1. **`add_weak_spots`** (connector v0.7). Per spot: `objective` (a "can do X" statement), an existing
   `topicId` or a `newTopic` { name, summary }, and `said` (what showed it, the student's words); one
   `strength` (check | struggled, default struggled) for the call. At most 5 spots a call and
   `LIMITS.weakSpotsPerDay` new objectives a course a day.
   - An objective always has a topic (`objectives.topic_id not null`): a new topic is made only with
     its first objective, in the same save.
   - Duplicates: `exactMatch` (`src/lib/course/match.ts`) on the topic name among the course's topics
     and on the objective name within the topic. A live match is flagged instead of duplicated; a
     match the student rejected (deleted) is refused with a reason, so the AI can't bring it back.
   - New rows: objective `origin: "inferred"`, `review: "proposed"`, no material, no anchor,
     description ""; topic `review: "proposed"`, laid out on the trail (`laidOut`). Both
     `added_by = 'connector'` (migration `20261211090000`). Saved through the jobs' structure store
     (`supabaseJobStore(...).course` + `structureRows` + `save_structure`), then flagged through
     `flagCheck` (which also starts the flag top-up that writes questions).
   - Pure planning in `src/lib/course/weak-spots.ts` (unit-tested); server in
     `src/lib/server/connector/add-weak-spots.ts`; names and `said` screened like other chat text.
   - No confirmation: the instructions tell the AI to call it without asking and to say what it added.
2. **Review in Orca.** The course's Review tab gets "From your AI chats": every proposed objective
   added by the connector, with its topic (marked new when the chat made it), Keep (confirm the
   objective, and its chat-made topic) and Delete (reject it; a chat-made topic left with no live
   objective goes too). `pendingReview` counts them; chat-made topics aren't listed again under
   "New topics". The Objectives page labels them "From your AI chat".
3. **Review settings from the chat.** `set_preferences.reviewDefaults` (the account's default
   `ReviewConfig`) and `set_course.review` (the course's override; null = inherit the account's).
   `course_state` (no course) returns `reviewDefaults`; a course's `course_state` returns `review`
   { config, inherited }.
4. **`calendar`**: the student's calendar for a range (default today + 30 days, at most 92): exams
   (every live course, with `cramming`), due dates, class meetings, review and dive days, by day.
   Reads courses, exams and calendar entries as the feed does (`src/lib/server/connector/calendar.ts`) and lays them out with `calendarDays` (`src/lib/calendar/days.ts`); review and dive days follow each course's review settings as the agenda does (`reviewWeekdays`).

## Tests

- Unit: `tests/course/weak-spots.test.ts` (new topic, existing topic, live duplicate flagged,
  rejected duplicate refused, a duplicate inside one call, archived topic refused, trail layout);
  `tests/connector/mcp.test.ts` for argument checks of the new tools; calendar expansion.
- Route/HTTP: `check:connector` section: a weak spot on a new topic and on an existing one, both in
  review and flagged (due), a repeated one flagged not duplicated, a deleted one refused, another
  student's course refused, the daily cap; review settings set and read back; calendar returns an
  exam and a class meeting.
- e2e: the Review tab lists a chat-made weak spot; Keep confirms, Delete rejects.
- pgTAP: the `added_by` check.

## Assumptions (to `docs/TO-DISCUSS.md`)

- Default strength `struggled`: a weak spot found in a chat goes straight into rotation.
- Delete in "From your AI chats" is the existing rejection (archived, restorable on the Objectives page).
- No course-specific marker description (the app has none).
