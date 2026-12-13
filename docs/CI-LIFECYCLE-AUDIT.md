# Browser CI lifecycle audit — 2026-12-13

Reviewed the browser/server output of these completed CI runs:

- [Latest main, #140](https://github.com/Amanda-Chiang/orca/actions/runs/49076643275)
- [Latest completed branch run at audit time](https://github.com/Amanda-Chiang/orca/actions/runs/49077696295)
- [Weak-spot save branch](https://github.com/Amanda-Chiang/orca/actions/runs/49076504955)
- [Flag topics branch](https://github.com/Amanda-Chiang/orca/actions/runs/49075033103)

Rebased onto main `1beea75` and reviewed the intervening changes. Atomic slide-flag submission
changes saving the selection, not browser PDF loading or topic-flag test cleanup. Quota removal
keeps model-usage metering and background telemetry limits. Main still contains the old browser
worker URL, immediate fixture deletion, ten-minute fake-model delay, and filename-based thumbnail
check, so these fixes remain necessary.

A green Playwright assertion can precede an optimistic save, a keepalive request, or an inline
`after()` job. Deleting the fixture account then races the remaining database work; resetting the
fake model for the next test can also change the answers to the previous test's unfinished job.

| Finding | Evidence | Change |
| --- | --- | --- |
| Topic flag test checks optimistic rings, not saved flags | `objective_state_owner_id_fkey`, or structure ownership errors, around the topic flag test | Read back both objective flags from the database; drain the save queue before teardown |
| Second upload test ends after file hashing | `model_usage_owner_id_fkey` after the duplicate-upload test | Require both upload runs to reach `done` |
| Reflection tests leave question-building jobs running | Model usage errors after the failed-reflection test | Wait for worker completion and assert that the homework upload finished successfully |
| Heartbeats and client reports outlive fixture users | `rate_limits_owner_id_fkey` and `heartbeat.beat` / `activity-failed` in many suites | Drain browser writes and close tabs before deleting accounts; include manually created contexts |
| Cancellation test leaves a ten-minute provider call in flight | Delayed `dive.fail` / usage errors appear in unrelated later tests | Replace the fixed delay with an explicit fake-model hold; release the cancelled call before teardown, and pin in-flight replies to their original scenario |
| Jobs and thumbnail generation outlive terminal run status | Upload/dive failures and thumbnail `Object not found` during teardown | Wait for real jobs' completion logs, emitted after thumbnail work and chained jobs; exclude explicitly seeded runs and parked work |
| A Word document named `.pdf` is passed to the PDF renderer | `job.step-fail`, reason `thumbnails`, `File not in PDF format or corrupted` | Honor the MIME detected from file bytes; filename is only a fallback for older rows without MIME |
| Authentication tests navigate away before account loading finishes | `client.load-fail`, `Failed to fetch`, after following confirmation links | Wait for the initial account-data response before navigating again |
| Browser PDF worker is considered a server external | Repeated `pdfjs-dist` ESM/require warnings | Serve the version-matched worker as a static module; exercise actual canvas painting in browser tests |

The fixture now fails on ownership/foreign-key lifecycle errors, heartbeat failures, and thumbnail
failures in that student's stored logs. It does not suppress server logging or loosen constraints.

Expected failure-path logs remain: deliberate fake-model 400/spend-limit responses, stopped jobs,
dead-run recovery, mocked failed saves, authentication refusals, and upload validation refusals.
Raw Next.js `aborted` messages also occurred in the original CI logs; inspect verification output
separately rather than treating every stderr line as a test failure.
