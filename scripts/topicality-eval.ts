// Live topicality eval. Costs one model call per message per run, so it is not
// part of `bun run test`.
//
//   bun scripts/topicality-eval.ts --provider zen|hcai|openai [--runs 2]
//
// Keys come from the environment (or .env via lib/config): OPENCODE_API_KEY,
// HCAI_API_KEY, OPENAI_API_KEY. The model is gpt-4.1-nano on every provider and
// there is no fallback, so a provider without a key reports that and stops.
//
// Each message goes through the scoped intent prompt at temperature 0, then
// through the real engagement.classify + planEngagement as an addressed
// message in a main channel. Set: evals/topicality/set.tsv.
// Exit 1 when the pass bar fails (A silenced or not HELP_NEEDED, B answered,
// or the two runs disagree anywhere).

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = process.env.EVAL_MODEL ?? "gpt-4.1-nano";
const PROVIDERS: Record<string, { keyEnv: string; baseUrl: string }> = {
  zen: { keyEnv: "OPENCODE_API_KEY", baseUrl: "https://opencode.ai/zen/v1" },
  hcai: { keyEnv: "HCAI_API_KEY", baseUrl: "https://ai.hackclub.com/proxy/v1" },
  openai: { keyEnv: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1" },
};

interface Row {
  section: string;
  expected: string;
  message: string;
}

function readSet(): Row[] {
  return readFileSync(join(root, "evals", "topicality", "set.tsv"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "" && !l.startsWith("#"))
    .map((l) => {
      const [section, expected, ...rest] = l.split("\t");
      return { section, expected, message: rest.join("\t") };
    });
}

async function main() {
  const args = process.argv.slice(2);
  const name = args[args.indexOf("--provider") + 1];
  const runsAt = args.indexOf("--runs");
  const runs = runsAt >= 0 ? Number(args[runsAt + 1]) : 2;
  const provider = PROVIDERS[name];
  if (!provider || !Number.isInteger(runs) || runs < 1) {
    console.error("usage: bun scripts/topicality-eval.ts --provider zen|hcai|openai [--runs 2]");
    process.exit(2);
  }
  // Production would run JEV/VEY first when enabled; this measures the classifier.
  process.env.ORRY_DB_PATH = ":memory:";
  process.env.JEV_ENABLED = "0";
  process.env.VEY_ENABLED = "0";
  if (name === "hcai") process.env.HCAI_INTENT_MODEL = MODEL;

  const apiKey = process.env[provider.keyEnv];
  if (!apiKey) {
    console.log(`provider ${name}: ${provider.keyEnv} is not set; skipped (no substitute model)`);
    process.exit(3);
  }
  // require, not import: the pipeline require()s lib/intent, and the override
  // below only works on that same module object.
  const intent = require("../lib/intent");
  const llm = require("../lib/llm");
  const engagement = require("../lib/pipeline/engagement");
  const policy = require("../lib/pipeline/messagePolicy");
  const program = JSON.parse(readFileSync(join(root, "loadout", "program.json"), "utf8"));

  let lastLabel = "";
  let lastHuman = false;
  // classifyIntentContext calls api.classifyIntent when it is replaced. An
  // addressed message normally gets the unscoped prompt; this forces the scoped
  // one, which is what a program channel runs.
  intent.classifyIntent = async (message: string) => {
    lastLabel = "ERROR";
    const { text } = await llm.complete(
      {
        baseUrl: provider.baseUrl,
        apiKey,
        model: MODEL,
        fallback: null,
        maxTokens: 2000,
        temperature: 0,
        thinking: { type: "disabled" },
        timeout: 25000,
        messages: [
          { role: "system", content: intent.intentSystemPrompt(program, { scoped: true }) },
          { role: "user", content: intent.buildUserPrompt(message, []) },
        ],
      },
      "intent",
    );
    const parsed = intent.parseContextResult(text, { scoped: true });
    if (parsed) {
      lastLabel = parsed.verdict;
      lastHuman = parsed.directedAtHuman === true;
    }
    return parsed;
  };

  const settings = { enabled: true, mentionReplies: true, generalMentionChat: true };
  const rows = readSet();
  const failures: string[] = [];
  const sectionOk: Record<string, boolean> = {};
  console.log(`provider ${name}  model ${MODEL}  runs ${runs}`);
  console.log("sec | message | labels | directedAtHuman | pipeline | expected");
  for (const row of rows) {
    const labels: string[] = [];
    const humans: boolean[] = [];
    const plans: string[] = [];
    for (let i = 0; i < runs; i++) {
      let plan = "error";
      try {
        const e = await engagement.classify({ message: row.message, program, role: "main", addressed: true });
        plan = policy.planEngagement({ role: "main", settings, addressed: true, engagement: e }).proceed
          ? "proceed"
          : "silence";
      } catch (err) {
        lastLabel = "ERROR";
      }
      labels.push(lastLabel);
      humans.push(lastHuman);
      plans.push(plan);
    }
    const agree = new Set(labels).size === 1;
    const want = row.expected;
    let ok = agree && labels[0] === want;
    if (row.section === "A") ok = ok && plans.every((p) => p === "proceed");
    if (row.section === "B") ok = ok && plans.every((p) => p === "silence");
    if (!agree) failures.push(`${row.section} DISAGREE ${labels.join("/")}: ${row.message}`);
    else if (!ok)
      failures.push(`${row.section} got ${labels.join("/")} ${plans.join("/")} want ${want}: ${row.message}`);
    if (!(row.section in sectionOk)) sectionOk[row.section] = true;
    if (!ok) sectionOk[row.section] = false;
    console.log(
      `${row.section} | ${row.message} | ${labels.join(" / ")} | ${humans.join("/")} | ${plans.join("/")} | ${want}${ok ? "" : "  <-- MISMATCH"}`,
    );
  }
  for (const [s, ok] of Object.entries(sectionOk)) console.log(`section ${s}: ${ok ? "PASS" : "FAIL"}`);
  if (failures.length) console.log("mismatches:\n" + failures.map((f) => "  " + f).join("\n"));
  const gating = failures.filter((f) => /^[ABD] /.test(f));
  process.exit(gating.length ? 1 : 0);
}

void main();
