# FACTS

Real paths and commands for this checkout. Names only for secrets, never values. Keep this file current in the same commit as any change that makes a line stale.

## Where things are
- Repo root: `C:\Users\aarav\orry` (remote `https://github.com/NeticYTOF/orry`, branch `main`).
- Local database: `C:\Users\aarav\orry\rivet.db` (SQLite; override with `ORRY_DB_PATH`).
- Environment file: there is **no** `.env` at the repo root as of 2026-12-14 06:17 (only `.env.example`), and `.gitignore` ignores `.env`, `.env.local` and `.env.*.local`. `bun index.ts` therefore fails `lib/envContract.cjs` on the four required names below unless they are supplied some other way. No orry process was running when this was checked.
- Deploy files: `Dockerfile`, `railway.json`, `deploy/`, `.railwayignore`, `.dockerignore`.
- Docs: `docs/` (architecture, deployment, self-hosting, slack-setup, staging, migrating-to-shared, ORRY, setting-up-a-bot).
- Notes owned by the agent: `C:\Users\aarav\.instinct\notes\` (`orry.md` holds decisions and open items; `index.md` is the table).
- There is no separate build output directory. `bun index.ts` runs the source directly.

## Run and check
- `bun install --frozen-lockfile` to install.
- `bun index.ts` starts the bot and the web server. `bun run ask` opens the local ask prompt.
- Web server listens on port 4100 by default: `ORRY_WEB_PORT`, then `RIVET_WEB_PORT`, then `PORT`, then 4100, and the host is `ORRY_WEB_HOST` then `RIVET_WEB_HOST`, then `0.0.0.0` (`lib/web/serve.ts:1133`). Base URL `http://localhost:4100`.
- `bun run typecheck` runs `tsc -p tsconfig.json`. Green today.
- `bun run test` runs `scripts/run-tests.mjs`: 125 test files, all passing today.
- `bun run battery` (same as `bun scripts/judgement-battery.ts`) runs the offline judgement battery: 47 decision cases (answer vs escalate, crisis, refusals, stale tickets, SLA boundaries, owner-only actions, shadow routing, incidents, prompt injection, ticket policy, the engagement gate, the final action and the engagement rules) against an in-memory database with Slack stubbed, one PASS/FAIL line each quoting the decision the code returned, exit 1 on any failure. No model call, no network.
- `bun run format` and `bun run format:check` cover `index.ts` and `lib/**/*.ts` only.
- `bun test lib/<file>.test.ts` runs one file.
- `bun run smoke` runs `scripts/smoke-test.cjs` (renamed from `.js` on 2026-12-14: `scripts/package.json` sets `type: module`, so the CommonJS file could not run at all under node). It is a deployment smoke test and needs `RAILWAY_TOKEN`, `RAILWAY_PROJECT_ID`, `RAILWAY_ENVIRONMENT_ID` and `RAILWAY_SERVICE_ID`; without them it exits 2 at check 1 with `error: RAILWAY_PROJECT_ID is not set`. `bun run test:wizard` and `bun run test:all` are the wider runs. `bun run test:all` was run on 2026-12-14 and re-run at 20:34 after two test files were added (lib/reactionHandlers.test.ts and lib/ticketSql.test.ts): 145/145 files passed, so the orry tree is green under the wider run too. `bun run manifest` prints the Slack manifest and exits 0 on this machine (run 2026-12-14). `bun run migrate:check` and `bun run migrate:write` need a FILE argument and exit 2 with a usage line without one; `bun run migrate:dump` takes no argument and prints the env skeleton, exit 0 (run 2026-12-14).

## Environment variables (names only)
- Required by `lib/envContract.cjs`: `VERCEL_AI_GATEWAY_KEY`, `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_FAQ_CHANNELS`.
- Optional, all listed in `lib/envContract.cjs`: Slack and web (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_HELP_CHANNEL`, `ORRY_WEB_PORT`, `ORRY_WEB_HOST`, `ORRY_WEB_URL`, `ORRY_WEB_BASE_URL`, `ORRY_DASHBOARD_PASSCODE`, `ORRY_SESSION_SECRET`, `SESSION_SECRET`, `ORRY_INTERNAL_TOKEN`, `ORRY_INTERNAL_READ_TOKEN`, `PORT`, `BASE_URL`), storage (`DATABASE_URL`, `ORRY_DB_PATH`), models and providers (`ORRY_MODEL`, `ORRY_VISION_MODEL`, `ORRY_VISION_BASE_URL`, `ORRY_VISION_CAN_SEE`, `ORRY_FALLBACK_MODEL`, `ORRY_ANSWER_API_KEY`, `ORRY_ANSWER_BASE_URL`, `OPENROUTER_*`, `GROQ_*`, `HCAI_*`, `INTENT_CLASSIFIER_*`, `JEV_*`, `VEY_*`, `VISION_API_KEY`), identity and behaviour (`ORRY_BOT_NAME`, `ORRY_BOT_SLUG`, `ORRY_BOT_ALIASES`, `ORRY_ADMIN_USER_IDS`, `ORRY_WORKSPACE_ID`, `ORRY_EMOJI`, `ORRY_FEEDBACK_REACTIONS`, `ORRY_TICKET_REACTION`, `ORRY_TICKET_RESOLVED_REACTION`, `ORRY_ESCALATE_REACTION`, `ORRY_REQUIRE_GROUNDED_ANSWER`, `ORRY_RESOLUTION_PIPELINE`, `ORRY_RATE_LIMIT_MAX`, `ORRY_REPORT_CHANNEL`, `ORRY_REPO_URL`, `ORRY_PROGRAMS_JSON`, `ORRY_LLM_PRICING_JSON`, `ORRY_RADAR_CHECK_MIN`, `ORRY_SLA_CHECK_MIN`, `ORRY_WIZARD_*`), plus `FIRECRAWL_API_KEY`, `EXPERIENTIAL_API_KEY`, `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET`, `CRON_SECRET`, `REFRESH_INTERVAL_MIN`, `NODE_ENV`.
- `ORRY_REQUIRE_GROUNDED_ANSWER` is read through `config.requireGroundedAnswer()`; `ORRY_*` wins over the old `RIVET_*` name and only `"1"` is true.
- Secret values live in the deploy environment. There is no `.env` in this checkout today, which is why `bun index.ts` cannot start here. This file names secrets and never holds a value.

## Subsystems
- Slack bot entry (`index.ts`, Bolt): unverified here. It needs the real `.env`, which the agent does not read.
- Web dashboard and API (`lib/web/serve.ts`, `lib/web/api.ts`, `lib/web/dashboardApi.ts`): covered by tests in the suite, green. Not exercised against a live server by the agent.
- Answer path (`lib/answer.ts`, `lib/respond.ts`, `lib/handlers.ts`): covered by tests, green.
- Tickets (`lib/tickets.ts`): covered by tests, green.
- Database (`lib/db.ts`, SQLite): tests run against a temporary database; the real `rivet.db` is unverified.
- Stats (`lib/stats.ts`): covered by `lib/stats.test.ts`, green. `relativeTime` and the `coverageStats` percentages are pinned; note that 30 seconds rounds to "1m ago", so "just now" only covers under 30 seconds.
- SLA (`lib/sla.ts`): `lib/sla.test.ts` covers the three breach rules, the strict boundary at the threshold, a zero threshold and the notify channel, and pins that an old ticket is reported but nothing acts on its age. There is no age-based notification left: `startSlaLoop` sweeps helper-offer timeouts and posts nothing (Aarav's call, 2026-12-14).
- Radar (`lib/radar.ts`), copilot (`lib/copilot.ts`), knowledge and learning (`lib/knowledge.ts`, `lib/learn.ts`): covered by tests, green. Radar emits no stale-ticket signal: a ticket being old is never a reason to notify or escalate (Aarav's call, 2026-12-14), and any stale signal already on the books is auto-resolved on the next pass.
- Day buckets (`lib/daySeries.ts`): the analytics chart buckets and the `resolvedToday` count are IST days (UTC+05:30), not UTC days, so the day turns over at midnight IST instead of 05:30 IST. `dayOf` is the UTC day of the instant shifted by the offset and `dayStart` is the instant that day began; `lib/daySeries.test.ts` pins both against Intl's Asia/Kolkata calendar. Every other day a person sees uses the same frame as of 2026-12-14: the cost digest day key (`lib/costReport.ts`), the usage chart's hour and day buckets (`lib/db.ts`, labels carry `+05:30`) and milestone dates (`lib/program.ts`, named and counted in IST). A UTC day survives only where a stored key or an external format expects one.
- Wizard (`rivet-wizard/`): its dependencies are installed as of 2026-12-14 (`bun install` in `rivet-wizard/`, which reconciled `rivet-wizard/bun.lock` with `package.json`: `next` 16.2.6 -> 16.5.1 and sharp 0.34.5 -> 0.35.6 were the only version moves). All 20 wizard test files pass under `bun run test:all` and `bun run typecheck` in `rivet-wizard/` exits 0.
- Migration tools (`scripts/migrate-railway.mjs`): unverified against a real database.

## Last verified
2026-12-14 22:15, tip `ff5388f`: `bun run typecheck` exit 0, `bun run format:check` clean, `bun run test` 125/125 files passing, `bun run test:all` 145/145, `bun run battery` 47 cases 47 pass. Verified on the tip of main at the time of writing.
