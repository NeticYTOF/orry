const { App } = require("@slack/bolt");
const { config, validate, resolveBotUserId } = require("./lib/config");
const knowledge = require("./lib/knowledge");
const handlers = require("./lib/handlers");
const commands = require("./lib/commands");
const respond = require("./lib/respond");
const warm = require("./lib/warm");
const report = require("./lib/report");
const web = require("./lib/web/serve");
const db = require("./lib/db");
const log = require("./lib/log");
const doctor = require("./scripts/doctor.mjs");
const programs = require("./lib/programs");
const { startAfterReady } = require("./lib/startup");
import type { SlackClient } from "./lib/types";

const INITIAL_CORPUS_STARTUP_TIMEOUT_MS = 30_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const KEEPALIVE_INTERVAL_MS = 60 * 1000;

function startKeepAlive() {
  return setInterval(() => {
    const key = typeof config.answer.apiKey === "function" ? config.answer.apiKey() : config.answer.apiKey;
    fetch(`${config.answer.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}` },
    }).catch((e) => log.debug("keepalive", `ping failed: ${errorText(e)}`));
  }, KEEPALIVE_INTERVAL_MS);
}

// Loads persisted sandbox and draft state, then starts the sweeper.
function restorePersistedState() {
  db.open();
  require("./lib/draftSandbox").loadPersisted();
  try {
    require("./lib/knowledge").loadDraftPersisted();
  } catch (e) {
    log.debug("draft", `draft index rebuild failed: ${errorText(e)}`);
  }
  db.startSweeper();
}

// Aborts startup when the channel role configuration has conflicts.
function assertChannelRoles() {
  const roles = require("./lib/channelPolicy").validate();
  if (!roles.ok) {
    for (const e of roles.errors) log.error("config", `channel role conflict: ${errorText(e)}`);
    throw new Error(`channel role configuration invalid (${roles.errors.length} conflict(s))`);
  }
}

// Assigns legacy learned facts with no owner to their channel's program.
function assignLegacyLearnedFactOwnership() {
  try {
    const channelPolicy = require("./lib/channelPolicy");
    const facts = db.assignUnownedLearnedFacts((channel: string | null) => {
      if (!channel) return null;
      const r = channelPolicy.resolve(channel);
      return r.role === "none" ? null : r.program?.id || null;
    });
    if (facts.unowned)
      log.info(
        "knowledge",
        `legacy learned facts: ${facts.assigned} assigned to their channel's program, ${facts.remaining} left unowned (served to no program)`,
      );
  } catch (e) {
    log.warn("knowledge", `legacy learned-fact ownership pass failed: ${errorText(e)}`);
  }
}

// Registers the Slack event, action and slash-command handlers and the Bolt error hook.
function registerSlackHandlers(app: any) {
  app.event("message", handlers.onMessage);
  app.event("app_mention", handlers.onAppMention);
  app.event("reaction_added", handlers.onReactionAdded);
  app.event("reaction_removed", handlers.onReactionRemoved);
  commands.register(app);

  app.error(async (error: Error) => {
    log.error("bolt", error.message);
  });
}

// Restores the cached corpus from disk so startup can continue before the refresh finishes.
function restoreCachedCorpus(): { restored: number; total: number } {
  let restoredCorpus = { restored: 0, total: 0 };
  try {
    restoredCorpus = knowledge.restoreCorpusFromDisk();
  } catch (e: unknown) {
    log.warn("knowledge", "could not restore cached corpus before startup:", errorText(e));
  }
  return restoredCorpus;
}

// Starts the initial corpus build and warm-up; the returned promise settles when that finishes or fails.
function startCorpusRefresh() {
  return knowledge
    .refreshCorpus()
    .then(() => warm.start())
    .catch((e: unknown) => log.error("knowledge", "initial corpus build failed:", errorText(e)));
}

// Starts the periodic jobs: corpus auto-refresh, keep-alive, reports, the SLA loop and the radar loop.
function startPeriodicJobs(client: SlackClient) {
  knowledge.startAutoRefresh(config.refreshIntervalMin);
  startKeepAlive();
  report.start(client);
  try {
    require("./lib/sla").startSlaLoop(client);
  } catch (e) {
    log.error("sla", "loop failed to start:", errorText(e));
  }
  try {
    require("./lib/radar").startRadarLoop();
  } catch (e) {
    log.error("radar", "loop failed to start:", errorText(e));
  }
}

// Starts the web dashboard when it is enabled and hands it the Slack client.
function startWebServer(client: SlackClient) {
  const webServer = web.start();
  if (webServer) {
    const api = require("./lib/web/api");
    api.setSlackClient(client);
  }
}

// Joins every configured public channel so the bot can post in it.
async function joinPublicChannels(client: SlackClient) {
  try {
    const channelList = programs.getChannelsList();
    for (const item of channelList) {
      if (item.channelId && item.channelId.startsWith("C")) {
        await client.conversations.join({ channel: item.channelId }).catch((e: unknown) => {
          log.debug("bot", `could not auto-join channel ${item.channelId}: ${errorText(e)}`);
        });
      }
    }
  } catch (e) {
    log.debug("bot", `auto-join error: ${errorText(e)}`);
  }
}

// Starts the resolution watcher; a failure is only logged.
function startSideWatchers(client: SlackClient) {
  try {
    require("./lib/resolutionWatcher").start(client);
  } catch (e) {
    log.error("resolution", "watcher failed to start:", errorText(e));
  }
}

async function startBot() {
  validate({ needsSlack: true });
  restorePersistedState();
  assertChannelRoles();
  assignLegacyLearnedFactOwnership();

  const app = new App({
    token: config.slack.botToken,
    appToken: config.slack.appToken,
    socketMode: true,
  });
  registerSlackHandlers(app);

  const restoredCorpus = restoreCachedCorpus();
  const initialCorpusReady = startCorpusRefresh();
  startPeriodicJobs(app.client);
  startWebServer(app.client);

  await startAfterReady(initialCorpusReady, () => startBoundedSlackHandshake(app), {
    timeoutMs: INITIAL_CORPUS_STARTUP_TIMEOUT_MS,
    onTimeout: () =>
      log.warn(
        "knowledge",
        `initial corpus refresh exceeded ${INITIAL_CORPUS_STARTUP_TIMEOUT_MS}ms; connecting with ${restoredCorpus.restored}/${restoredCorpus.total} cached sources while refresh continues`,
      ),
  });
  const botUserId = await resolveBotUserId(app.client);
  log.info("bot", `connected via Socket Mode as ${botUserId}`);

  await joinPublicChannels(app.client);
  startSideWatchers(app.client);
  registerShutdown(app);
}

const SLACK_START_TIMEOUT_MS = 60_000;

// A stalled Socket Mode handshake used to leave the process alive but deaf: Bolt's
// app.start() awaits the websocket with no timeout, the runner only restarts on exit,
// and the keeper only checks that the tmux session exists. So bound the handshake and
// exit non-zero, which hands the restart to run.sh instead of going quiet for hours.
async function startBoundedSlackHandshake(app: any): Promise<void> {
  let timer: any;
  const started = await Promise.race([
    app.start().then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), SLACK_START_TIMEOUT_MS);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (!started) {
    log.error(
      "bot",
      `socket mode did not connect within ${SLACK_START_TIMEOUT_MS}ms; exiting so the runner restarts it`,
    );
    process.exit(1);
  }
}

// A deploy stops the bot with SIGTERM. Stop taking new events, let answers already
// running finish, then exit. Bounded, so a stuck answer cannot hold a deploy forever;
// whatever is still in flight is logged by ts so it can be checked by hand.
function registerShutdown(app: any) {
  const inflight = require("./lib/inflight");
  let draining = false;
  const shutdown = async (signal: string) => {
    if (draining) return;
    draining = true;
    log.info("process", `draining on ${signal}: ${inflight.activeIds().length} message(s) in flight`);
    try {
      await app.stop();
    } catch (e: unknown) {
      log.warn("process", `app.stop during drain failed: ${errorText(e)}`);
    }
    const left = await inflight.drain(20000);
    if (left.length) log.warn("process", `drain timed out with ${left.length} message(s) in flight: ${left.join(",")}`);
    log.info("process", "drained; exiting");
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

async function runAskCli(question: string, programId: string | null): Promise<void> {
  validate({ needsSlack: false });
  db.open();

  // Without a program the lookup resolves the shared corpus, which has no
  // sources — so `--ask` would always decline and could never verify the
  // corpus the bot actually answers from. Default to the only configured
  // program when there is exactly one.
  const program = programId ? programs.get(programId) : singleConfiguredProgram();
  if (programId && !program) {
    console.error(`[orry] no program with id "${programId}" — check ORRY_PROGRAMS_JSON`);
    process.exit(1);
  }

  await knowledge.refreshCorpus();
  console.log(`[orry] program: ${program ? program.id : "(shared)"}`);

  const result = await respond.answerOrChat(question, "", {
    program,
    inHelpChannel: Boolean(program),
  });
  if (result?.answer) {
    console.log(`[orry] source: ${result.source || "(conversational — not in docs)"}`);
    console.log(`[orry] answer: ${result.answer}`);
    return;
  }

  console.log(`[orry] would show the fallback: "${respond.MENTION_FALLBACK}"`);
}

function singleConfiguredProgram() {
  const all = programs.all();
  return all.length === 1 ? all[0] : null;
}

function runDoctorCli() {
  const report = doctor.runDoctor();
  console.log(doctor.render(report));
  if (report.failures > 0) {
    console.error("[orry] fix the FAIL lines above, then start the bot again");
    process.exit(1);
  }
}

function main() {
  process.on("unhandledRejection", (reason) => {
    log.error("process", "unhandled rejection:", reason instanceof Error ? reason.message : reason);
  });

  const askIdx = process.argv.indexOf("--ask");
  if (askIdx !== -1) {
    const question = process.argv[askIdx + 1];
    if (!question) {
      console.error('Usage: bun index.ts --ask "<question>" [--program <id>]');
      process.exit(1);
    }
    const programIdx = process.argv.indexOf("--program");
    const programId = programIdx === -1 ? null : process.argv[programIdx + 1] || null;
    runAskCli(question, programId)
      .then(() => process.exit(0))
      .catch((e) => {
        console.error("[orry] --ask failed:", errorText(e));
        process.exit(1);
      });
    return;
  }
  const doctorIdx = process.argv.indexOf("--doctor");
  if (doctorIdx !== -1) {
    try {
      runDoctorCli();
    } catch (e) {
      console.error("[orry] --doctor failed:", errorText(e));
      process.exit(1);
    }
    process.exit(0);
  }

  startBot().catch((e) => {
    console.error(`[orry] failed to start: ${errorText(e)}`);
    process.exit(1);
  });
}

main();

export {};
