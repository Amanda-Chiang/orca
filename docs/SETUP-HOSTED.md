# Setting up the hosted services (owner's checklist)

What the owner sets up for the hosted services Orca runs on (first written for Phase 4's live
checks, `docs/superpowers/plans/2026-10-05-orca-phase4-supabase.md` Task 10). Local development and
the tests don't need any of it: they run against local Supabase, inline jobs and a fake model API.
Dashboard menu names drift; if one below doesn't match, look for the closest equivalent.

**Where it stands (2026-11-04):** done: Supabase production project, Vercel, the model key
(OpenAI), the Deploy workflow's two Supabase secrets (§5). Not done: Trigger.dev (§2; production
runs jobs inline), an email provider (§4), the dead-run cron (§5), OAuth for the connector (§8)
and for Canvas (§9).

**Never paste a key, token or password into a chat.** Keys go into the Claude Code cloud
environment's settings (the cloud environment menu in the session's title bar → Edit →
environment variables), Vercel's project settings, and Trigger.dev's dashboard. A new session
picks up environment changes.

## 1. Supabase

1. Create a project at supabase.com. Pick the region closest to the students (for Columbia,
   US East). Keep the database password somewhere safe (a password manager).
2. **API keys** (project settings → API keys): note the project URL (`https://<ref>.supabase.co`),
   the publishable key (`sb_publishable_…`) and the secret key (`sb_secret_…`). The older
   anon / service_role keys do the same jobs. The secret key bypasses row-level security: it
   goes only into server-side settings, never into anything with `NEXT_PUBLIC_` in front.
3. **Email sign-in** (Authentication → Sign In / Providers → Email): enabled, "Confirm email"
   on, minimum password length 8. If the plan offers leaked-password protection, turn it on.
4. **URLs** (Authentication → URL Configuration): Site URL = the production address
   (`https://orca.us.com` since 2026-11-10; the Redirect URLs keep the old `https://orca-lake-omega.vercel.app/auth/callback` so links already sent still work). Redirect URLs:
   the production address with `/**`, `http://localhost:3000/**`, and Vercel's preview pattern
   for the project if previews should sign in.
5. **Emails to real students** (Authentication → SMTP Settings): Supabase's built-in sender is
   for testing (very low limits). Before real students sign up, connect an email provider
   (section 4).
5b. **Email templates** (Authentication → Email Templates): change the link in *Confirm signup* to
   `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=signup&next=/` and in *Reset
   password* to `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery`. With these,
   a link works from any browser or device (the default links only work in the browser that asked).
   The Site URL from step 4 must equal the app's `SITE_URL` (section 5).
6. **For the agent to push migrations**, create a personal access token (supabase.com account →
   Access Tokens).

The agent applies the migrations (`supabase link` + `supabase db push`) and runs
`npm run check:isolation` against the project. Don't create tables by hand in the dashboard: the
migrations in `supabase/migrations/` are the source of truth.

## 2. Trigger.dev

1. Create an organisation and a project at cloud.trigger.dev. Note the project ref (`proj_…`).
2. **API keys** (project → API keys): the dev secret key (`tr_dev_…`) and the prod secret key
   (`tr_prod_…`).
3. **For the agent or CI to deploy tasks**: a personal access token (account → Personal Access
   Tokens, `tr_pat_…`).
4. **Environment variables for the tasks** (project → Environment Variables, for Prod and Dev):
   the model key (`OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, plus `ORCA_MODEL_PROVIDER`, `ORCA_MODEL`,
   `ORCA_READ_MODEL` and `ORCA_GRADE_MODEL` if set), `ORCA_JOBS=trigger` (a finishing job starts the
   student's next one through the same code the site uses, which refuses to run without it),
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
   (the names `src/lib/supabase/env.ts` reads), and `ORCA_DAILY_BUDGET_USD` (the jobs check it).
   Tasks run on Trigger.dev's machines, so they need their own copies.
5. **Deploy the tasks.** Since 2026-11-04 the Deploy workflow does it: add `TRIGGER_ACCESS_TOKEN`
   (the `tr_pat_…` from step 3) and `TRIGGER_PROJECT_REF` (`proj_…`) as repository secrets
   (GitHub → Settings → Secrets and variables → Actions), and every merge to `main` deploys
   `src/trigger/` to the project's prod environment before the site goes out. Orca's secrets are
   set (2026-11-07). By hand: `npx trigger.dev@4 login`, then `npx trigger.dev@4 deploy --env prod`
   (the CLI matches the pinned SDK; `trigger.config.ts` defaults the ref to Orca's project, and
   `TRIGGER_PROJECT_REF` overrides it).
6. **Switch the site over.** On Vercel (Production env vars) set `TRIGGER_SECRET_KEY`
   (`tr_prod_…`) and `ORCA_JOBS=trigger`, then redeploy. From then on uploads, imports, top-ups
   and dives run on Trigger.dev with a 30-minute limit per job instead of Vercel's 5.

   The order matters: tasks deployed first (step 5), then the switch (step 6), or the site would
   send jobs to a project with no tasks in it.

   Gotcha, fixed in code on 2026-11-05: on Vercel the SDK reads `VERCEL_GIT_COMMIT_REF` (the
   deployed branch) and sends it as a preview branch, and Trigger.dev answers "No matching
   branch env" for every job. Orca now tells the SDK to send no branch
   (`src/lib/server/jobs/start.ts`), so a Prod key works from `backend-implementation`. If that
   message ever comes back, that code is the first place to look, not the key.

## 3. Anthropic or OpenAI

Create an API key for Orca's server: at console.anthropic.com, or at platform.openai.com
(`OPENAI_API_KEY`; set `ORCA_MODEL_PROVIDER=openai` to make the choice explicit). Set a monthly
spend limit on the workspace or project either way. Unset, the provider is OpenAI when its key is
set, else Anthropic (`src/lib/model-config.ts`). The same key unlocks the extraction baseline
(`npm run score:extraction`), so it's worth adding to the cloud environment first.

## 4. Email provider (before real students, not before testing)

A provider such as Resend or Postmark: verify a sending domain you own (DNS records), create
SMTP credentials, and enter them in Supabase's SMTP settings (sender e.g.
`Orca <noreply@your-domain>`). Then send yourself a sign-up and a password reset to check they
arrive.

## 5. Vercel

Project `orca` → Settings → Environment Variables (Production, and Preview if previews should
work):

| Variable | Value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | project URL | public |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | publishable key | public |
| `SUPABASE_SECRET_KEY` | secret key | mark sensitive |
| `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` | the model key | mark sensitive |
| `ORCA_MODEL_PROVIDER` | `openai` or `anthropic` (optional) | unset: OpenAI if its key is set, else Anthropic |
| `ORCA_MODEL` | optional model override | must be priced in `src/lib/pricing.ts` |
| `ORCA_JOBS` | `trigger` (or `inline` until Trigger.dev is set up: jobs then run inside the request, fine for short decks) | |
| `TRIGGER_SECRET_KEY` | `tr_prod_…` | mark sensitive |
| `SITE_URL` | the production address | emailed links come back to it; production refuses to send links without it |
| `ORCA_READ_MODEL` | `gpt-6-luna` | optional (2026-11-08): the steps that read and match material run on this cheaper model of the same provider; question writing and grading stay on `ORCA_MODEL` / `ORCA_GRADE_MODEL`. Set it on the Trigger.dev project too (§2 step 4), since the jobs run there |
| `ORCA_DAILY_BUDGET_USD` | e.g. `25` | the service-wide daily ceiling on estimated model spend; unset means none |
| `CRON_SECRET` | a long random string (`openssl rand -hex 32`) | mark sensitive; turns on the dead-run sweep below |

The full list with explanations is `.env.example`.

**Dead-run sweep and daily resume (added 2026-10-17; registered 2026-11-07).** A run still
"running" 40 minutes after its job claimed it (an upload's 30-minute limit plus 10) has died, e.g.
the server restarted. Pages that follow a run already ask the server to mark it failed
(`POST /api/runs/check`); this sweep catches the ones nobody is looking at. It also starts every
student's next queued or waiting job, which is what resumes uploads held by the daily page or token
limit ("processing resumes tomorrow"): without it they only resume when the student starts another
job. `vercel.json` registers it at 05:10 UTC daily (just after midnight Eastern, when the limit has
reset for students there); Hobby allows one run a day and refuses a deploy with a more frequent
schedule, so move it to `*/15 * * * *` on a Pro plan. **The route answers 503 until `CRON_SECRET`
is set on Vercel**, so set it (above) or the sweep does nothing.

**Auto-deploy (added 2026-10-25).** `.github/workflows/deploy.yml` deploys every change that
reaches `main`: once CI on `main` passes, it pushes any new migration to the hosted project and
merges `main` into `backend-implementation`, then deploys that branch to Vercel's production with
the Vercel CLI (since 2026-11-22: the repository moved to `Amanda-Chiang/orca`, an account the
Vercel project's owner doesn't control, so the project has no Git connection and builds nothing by
itself; branch previews went with it). Its merge commit is authored as the Vercel project's owner,
because Hobby refuses anyone else's commits. To redeploy without a change (after editing an
environment variable, say): Actions → Deploy → Run workflow. It needs these repository secrets
(GitHub → Settings → Secrets and variables → Actions → New repository secret):

| Secret | Value |
|---|---|
| `VERCEL_TOKEN` | a token from vercel.com/account/tokens, made by the Vercel project's owner |
| `VERCEL_ORG_ID` | the project's owner id (`team_…`); `orgId` in `.vercel/project.json` after `vercel link` |
| `VERCEL_PROJECT_ID` | the project's id (`prj_…`; Project → Settings → General) |
| `SUPABASE_ACCESS_TOKEN` | a personal access token from supabase.com/dashboard/account/tokens |
| `SUPABASE_DB_PASSWORD` | the project's database password (Supabase → Connect → "Reset database password" if lost) |
| `ORCA_MCP_CHECK_TOKEN` | token component of a connector link belonging to a dedicated empty test account; never the full URL |

Also set the repository variable `ORCA_MCP_ORIGIN` to the canonical production origin
(`https://orca.us.com`, no path). The deploy workflow validates these MCP settings before migrations,
pins deployment to the CI-approved source commit, and checks the complete production tool catalog
after publication. Missing configuration blocks deployment; a failed post-deploy check marks the
workflow failed without rolling back SQL. See [MCP releases](MCP-RELEASE.md) for setup, schema tests,
and the separate ChatGPT connector refresh check.

Without the three Vercel secrets nothing deploys (the run fails first and says why). The two
Supabase ones are set (since 2026-10-27); without them, a change that adds a migration isn't
deployed (the run fails and says why); changes without migrations deploy regardless. Optional repository variables `DEPLOY_AUTHOR_NAME`
and `DEPLOY_AUTHOR_EMAIL` change whose name the deploy commits carry (default: the owner's).

## 6. The Claude Code cloud environment

So a session can run the live checks:

- **Environment variables** (cloud environment menu → Edit): the model key (`OPENAI_API_KEY` or
  `ANTHROPIC_API_KEY`),
  `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_ACCESS_TOKEN`,
  `SUPABASE_DB_PASSWORD`, `TRIGGER_SECRET_KEY` (dev key), `TRIGGER_ACCESS_TOKEN`,
  `TRIGGER_PROJECT_REF`.
- **Network access** (same menu → Network access → Custom, keeping the default package-manager
  list): as of 2026-10-05 this environment blocks every service above except the Anthropic API.
  Add `*.supabase.co`, `api.supabase.com`, `supabase.com`, `*.pooler.supabase.com`,
  `api.trigger.dev`, `cloud.trigger.dev`, and `api.vercel.com` if sessions should deploy.
  Steps: https://code.claude.com/docs/en/cloud-environments#network-access.
- **Unknown until tried:** `supabase db push` talks to Postgres directly (port 5432 or 6543), not
  over HTTPS, and this environment's proxy may not carry that. If it can't, migrations go out
  from the owner's machine (`npx supabase link --project-ref <ref>` then `npx supabase db push`)
  or from a GitHub Actions job with `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD` as repo
  secrets. The REST, Storage and auth checks (`check:isolation`) only need HTTPS.

## 7. Watching costs and security (after launch)

Run these with the secret key (the Supabase SQL editor). Nothing in the app sends a notification;
this is how the owner sees what the cost guard and the injection defences recorded.

```sql
-- Top students by tokens and cost today (UTC).
select owner_id, count(*) as calls,
       sum(input_tokens + output_tokens + cache_write_tokens + cache_read_tokens) as tokens,
       round(sum(cost_usd), 4) as usd
from public.model_usage
where at >= date_trunc('day', now())
group by owner_id order by usd desc limit 20;

-- Everyone's spend today against ORCA_DAILY_BUDGET_USD.
select round(sum(cost_usd), 2) as usd_today from public.model_usage where at >= date_trunc('day', now());

-- Calls a fallback answered with a model that has no recorded price (priced as the requested one).
select at, owner_id, model from public.model_usage where model like '%(priced as %' order by at desc;

-- Runs held by a limit or still queued, with why and for how long.
select owner_id, kind, status, progress ->> 'reason' as reason, at, started_at
from public.pipeline_runs where status in ('queued', 'waiting', 'running') order by at;

-- Students hitting rate limits repeatedly (worth a look).
select owner_id, action, count(*) as windows_over_limit
from public.rate_limits
where count > case action when 'upload' then 20 when 'reflect' then 10 when 'grade' then 60 when 'topUp' then 30
                          when 'relink' then 10 when 'canvasImport' then 6 end
group by owner_id, action order by windows_over_limit desc;

-- Security events this week: uploads with text aimed at an AI, flagged reflection notes and
-- answers, refused generated items, and Notes for Orca that tried to instruct the model (orca_notes). Strong student_answer rows are what turn a student's model grading off (3 in 7 days).
select kind, "check", severity, count(*) from public.security_events
where at >= now() - interval '7 days' group by 1, 2, 3 order by 4 desc;
select owner_id, count(*) as flagged_answers from public.security_events
where kind = 'student_answer' and severity = 'strong' and at >= now() - interval '7 days'
group by owner_id having count(*) >= 3;

-- Turn a student's model grading back on (after looking at their answers).
-- delete from public.security_events where owner_id = '<uuid>' and kind = 'student_answer';
```

### Question feedback (thumbs up / down, added 2026-10-18)

Every student's ratings, across the platform (secret key). Use them to find weak question types and
to build a test set for the prompts (the worst-rated questions with their reasons).

```sql
-- Ratings by question type and tier: how often each is thumbed down, and why.
select q.kind, q.tier, q.deep,
       count(*) filter (where f.rating = 'up') as up,
       count(*) filter (where f.rating = 'down') as down,
       round(100.0 * count(*) filter (where f.rating = 'down') / count(*), 1) as pct_down
from public.question_feedback f join public.questions q on q.id = f.question_id
group by q.kind, q.tier, q.deep order by pct_down desc;

-- Reasons given for a thumbs down.
select reason, count(*) from public.question_feedback where rating = 'down' group by reason order by count(*) desc;

-- By the kind of material the question was written from.
select m.type as material_type, count(*) filter (where f.rating = 'down') as down, count(*) as rated
from public.question_feedback f join public.questions q on q.id = f.question_id
left join public.materials m on m.id = q.material_id
group by m.type order by down desc;

-- The latest thumbs-down questions with the students' notes, for reading (and for a prompt test set).
select f.created_at, f.reason, f.note, q.kind, q.prompt, q.explanation, q.exact
from public.question_feedback f join public.questions q on q.id = f.question_id
where f.rating = 'down' order by f.created_at desc limit 50;
```

## 8. The AI connector (a student does this, not the owner)

1. In Orca: Settings → Connections → AI connector → **New link**. Name it after the app (e.g. Claude,
   ChatGPT) and copy the link (shown once; afterwards Settings lists only its name). One link per app,
   so each can be disconnected on its own; there's no limit on how many.
2. In Claude (web or desktop): Settings → Connectors → **Add custom connector**. Name it Orca, paste
   the link as the URL, leave authentication off, save.
3. In ChatGPT (since late 2026 custom MCP servers are plugins and Developer mode is gone; OpenAI's help
   article "Connecting custom MCP servers in ChatGPT"):
   1. Open https://chatgpt.com/plugins in a web browser. It doesn't work in the mobile app, and
      OpenAI's pages don't mention the desktop app.
   2. Click **+**, then **Add custom MCP server**.
   3. Name it Orca. The description is optional.
   4. Under **Connection**, paste the Orca link as the server URL.
   5. For authentication, choose **No authentication**.
   6. Tick **I understand and want to continue** on the risk warning.
   7. Click **Create as a plugin**, check the tools it found, then install the plugin. You'll find it
      under your personal plugins.
   8. In a chat, type **@** and pick Orca. The pick applies to that message only; write actions ask
      for confirmation by default.

   OpenAI's article lists Business, Enterprise and Edu for custom MCP servers; whether personal Plus
   and Pro accounts can add one isn't confirmed there.
4. In a chat, turn the Orca connector on and say what you're studying for. The AI calls
   `course_state` on its own; approve its tool calls the first time. The tools are listed in
   `src/lib/connector/mcp.ts` (`TOOLS`).

A link is the secret: anyone who has it can read and change that student's record. **Disconnect**
beside a link in Settings stops that link at once (the others keep working). `SITE_URL` must be set in
production, since links are built from it. The proper fix is OAuth (Supabase Auth as the OAuth server,
Claude's connector sign-in flow); until then this is for the owner and a few testers.

## 9. Canvas (a student does this, not the owner)

1. In Canvas (CourseWorks: https://courseworks2.columbia.edu): Account → Settings → Approved
   Integrations → **New Access Token**. Give it a purpose ("Orca"), leave the expiry blank or set
   one, copy the token.
2. In Orca: Settings → Canvas: the site (prefilled for CourseWorks) and the token → **Connect
   Canvas**. Orca checks it against Canvas and stores it encrypted.
3. New course → "Import the course from Canvas", or Settings → Canvas → **Import a course**.

If the New Access Token button is missing, the school has turned student tokens off, and the only
route is an OAuth developer key approved by the school's Canvas administrators (Canvas's
"Developer Keys" under the account admin), which is a request to the university, not a setting.
Disconnect in Settings deletes the stored token; the student can also delete the token in Canvas.

## 10. The admin view (the owner, once)

`/admin` (users, their courses and uploads, model spend, question feedback, security events) opens
only for accounts whose profile is flagged `is_admin`. Nothing in the app sets the flag; run this in
the SQL editor with your own user id (Authentication → Users):

```sql
update public.profiles set is_admin = true where owner_id = '<user id>';
```

(`profiles` is keyed by `owner_id`, the auth user's id.) Anyone else, signed in
or not, gets a 404 on `/admin` and `/api/admin/*`; every admin read is logged in `security_events`
as `admin_read`. To take it away, set it back to false. "Last active" on the users table comes from
the heartbeat the app sends every 5 minutes while a tab is open (`profiles.last_active_at`).

## 11. Google Calendar and Drive sign-in (the owner, once)

Students connect Google from Settings → Connections (and Drive from Add material's "Google Drive"
button). Orca asks for narrow scopes, each only when the student uses that feature: Calendar,
read only (`calendar.events.readonly` and `calendar.calendarlist.readonly`, **sensitive**: their
events show on Orca's calendar), and `drive.file` (only files the student picks in Google's
picker; **non-sensitive**). Without the
variables below the Google card and button don't show.

1. Google Cloud console → new project ("Orca"). Note its **project number** (Dashboard).
2. APIs & Services → Library: enable **Google Calendar API**, **Google Drive API** and **Google
   Picker API**.
3. Google Auth Platform → Branding: app name Orca, support email, the homepage
   (`https://orca.us.com`), privacy policy `https://orca.us.com/privacy`, terms
   `https://orca.us.com/terms`; under Authorized domains, `orca.us.com`. Audience: **External**, status
   **Testing**; add each tester's Google address under Test users (at most 100).
4. Data Access → Add scopes: `openid`, `.../auth/userinfo.email`, `.../auth/calendar.events.readonly`,
   `.../auth/calendar.calendarlist.readonly`, `.../auth/drive.file`.
5. Clients → Create client → **Web application**. Authorized redirect URIs:
   `https://orca.us.com/api/google/callback` and `http://localhost:3000/api/google/callback`.
   Authorized JavaScript origins (for the picker): `https://orca.us.com`, `http://localhost:3000`.
6. APIs & Services → Credentials → Create credentials → **API key**; restrict it to the Google
   Picker API and to the two origins above (HTTP referrers).
7. Vercel → Production env vars: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_PICKER_API_KEY`,
   `GOOGLE_PROJECT_NUMBER`, and `SITE_URL=https://orca.us.com` (the redirect URI is built from it).
   Redeploy. Students must use the site on that domain: Google's sign-in starts and ends there, so
   in Vercel → Domains set `orca-lake-omega.vercel.app` to redirect to `orca.us.com`.

In Testing status Google lets in only the listed test users and **expires their access after 7
days** (Settings then says "Connect again"). Going public: Audience → Publish app; Drive alone needs
only brand verification, Calendar's sensitive scope needs Google's review (a demo video, a privacy
policy on `orca.us.com`, verified in Google Search Console). Until then an
unverified public app shows a warning screen and is capped at 100 users.

## Order

Done: the Supabase project, keys and auth settings; Vercel's variables; the model key; the Deploy
workflow's Supabase secrets. Left, in order:

1. Email provider (§4), before real students.
2. Trigger.dev (§2): project and keys, its two repository secrets, then the switch on Vercel.
3. The dead-run cron (§5), once the Vercel plan is known.
4. The model key in the cloud environment (§6), which also unblocks the extraction baseline.

## Optional staged upload processing

Production runs the staged pipeline since 2026-11-29. Follow [UPLOAD-PIPELINE.md](UPLOAD-PIPELINE.md)
for the migration, legacy-worker drain, backfill, database gate and matching web/Trigger flags, and
to turn it off again. The database gate, Vercel's `ORCA_UPLOAD_PIPELINE` and Trigger.dev's must
agree: never set or remove the variable on only one of them, and redeploy Vercel after changing it.
