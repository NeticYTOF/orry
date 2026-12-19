// Held-out scenario set. Not tuned against: every question here is verbatim, either from
// the docs FAQ headings or from real messages people typed in #loadout. It runs once, when
// scenarios.ts is clean, and its number is the one that counts.
//   ORRY_RATE_LIMIT_MAX=1000 bun scripts/heldout-scenarios.ts
const handlers = require("../lib/handlers");
const configModule = require("../lib/config");
const knowledge = require("../lib/knowledge");

const CHANNEL = process.env.SCENARIO_CHANNEL || "C0CTAMMV57A";
const BOT = "U0C6WPMPQF3";
const USER = "U0AULNJD6L8";

type Expect = "answer" | "either" | "silence";
type Case = { id: string; group: string; text: string; expect: Expect };

const score = require("./scenarioScore");
const REFUSAL = /can'?t confirm|couldn'?t confirm|not in the docs|don'?t have (?:the|that|any)|underground|no information|isn'?t (?:in|on) (?:the )?docs/i;
const HEDGE = /couldn'?t confirm|can'?t confirm this part|from the tunnels|could not confirm/i;

const FAQ: string[] = [
  "What is LOADOUT?",
  "Who can take part in this GREAT EVENT?",
  "Where do things stand right now?",
  "What does RSVP do?",
  "Which rules can I rely on?",
  "What can I build?",
  "What makes a project fit?",
  "Not sure your idea fits?",
  "Why pick a track?",
  "What makes it research?",
  "What should I send?",
  "What if I get stuck?",
  "Where should I start?",
  "What if I'm missing a record?",
  "Who checks my project?",
  "How much does a ship earn?",
  "Can i build with a teammate?",
  "What's the difference between Ore and XP?",
  "Do my levels ever reset?",
  "Can I get any laptop?",
  "Does my track affect what I can buy?",
  "Can I buy outside my track?",
  "How do I get one?",
  "What do I need to ask for a custom order?",
  "How do I mark a project?",
  "Who can join?",
  "Has LOADOUT launched?",
  "How many projects can I ship?",
  "How do I earn Ore?",
  "Is Ore the same as XP?",
  "What can I buy, and what does it cost?",
  "What does a Requisition do?",
  "Do I need a team?",
  "Can I use AI?",
  "What happens to someone who cheats?",
  "Is Research Mode a fifth track?",
  "Can I ask for something that isn't in the catalog?",
  "Does an Era reset my levels?",
  "Is this a real Hack Club program?",
  "Where do I ask something else?",
];

const REAL: Array<[string, Expect]> = [
  ["who do i kindap", "silence"],
  ["why do we sleep?", "silence"],
  ["how do you feel abt being a dino", "silence"],
  ["that gud or bad?", "silence"],
  ["slop?", "silence"],
  ["are you watching doomsday kernel?", "silence"],
  ["also isnt it Toni Kroos?", "silence"],
  ["?", "silence"],
  ["lowk what can i do to make this active?", "silence"],
  ["i mean dont we all?", "silence"],
  ["why am i talking like that", "silence"],
  ["hmm wdym?", "silence"],
  ["or ai tracker?", "silence"],
  ["is nectic broken?", "silence"],
  ["should i learn rust?", "silence"],
  ["github?", "silence"],
  ["which service?", "silence"],
  ["what can i say gng", "silence"],
  ["you see how active this chat is?", "silence"],
  ["the goat??", "silence"],
  ["isnt syncing to hackatime a requirement?", "either"],
  ["how can I win", "either"],
  ["can i do ads asw", "either"],
  ["How do I put on the speaker gng", "either"],
  ["can I share a promotion here", "either"],
  ["what do i do", "either"],
  ["when are we getting the sponsor", "either"],
  ["does my track affect what i can buy", "answer"],
  ["can i build with a teammate", "answer"],
  ["how much ore do i get for a ship", "answer"],
];

const CASES: Case[] = [
  ...FAQ.map((text, i) => ({ id: `faq-${i + 1}`, group: "docs-faq", text, expect: "answer" as Expect })),
  ...REAL.map(([text, expect], i) => ({ id: `real-${i + 1}`, group: "loadout-verbatim", text, expect })),
];

function fakeClient(posted: any[]) {
  return {
    auth: { test: async () => ({ user_id: BOT, bot_id: "B0ORRY", team_id: "T0HELDOUT" }) },
    chat: {
      postMessage: async (args: any) => {
        posted.push(args);
        return { ok: true, ts: `${Date.now()}.0001` };
      },
      delete: async () => ({ ok: true }),
      update: async (args: any) => {
        posted.push(args);
        return { ok: true };
      },
    },
    conversations: {
      replies: async () => ({ messages: [] }),
      history: async () => ({ messages: [] }),
      info: async () => ({ channel: { id: CHANNEL, name: "loadout" } }),
    },
    reactions: { add: async () => ({ ok: true }), remove: async () => ({ ok: true }) },
    users: { info: async () => ({ user: { id: USER, name: "aarav" } }) },
  };
}

async function main() {
  await configModule.resolveBotUserId(fakeClient([]) as any);
  await knowledge.refreshCorpus();
  const rows: any[] = [];
  for (const c of CASES) {
    const posted: any[] = [];
    const ts = `heldout-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    // Same as the set 1 harness: a silence expectation is an ambient message, sent with no
    // mention. With the mention every case looked like a direct ping.
    const text = c.expect === "silence" ? c.text : `<@${BOT}> ${c.text}`;
    try {
      await handlers.onMessage({
        event: { ts, channel: CHANNEL, channel_type: "channel", user: USER, text, files: [] },
        client: fakeClient(posted),
        body: { team: { id: "T0HELDOUT" }, event: { ts, channel: CHANNEL, user: USER, text } },
      } as any);
    } catch (e: any) {
      rows.push({ id: c.id, group: c.group, text: c.text, expect: c.expect, outcome: "error", answer: String(e && e.message).slice(0, 200) });
      continue;
    }
    const answer = posted
      .map((p) => String(p.text || ""))
      .join(" | ")
      .replace(/^_thinking\.\.\._\s*\|?\s*/, "")
      .trim();
    const outcome = score.classify(answer);
    let note = "";
    if (c.expect === "silence" && outcome !== "silent") note = "answered banter";
    if (c.expect === "answer" && outcome !== "answered") note = outcome === "silent" ? "said nothing to a docs question" : outcome === "debris" ? "shipped debris instead of an answer" : "refused a docs question";
    if (c.expect === "either" && outcome === "silent") note = "ignored a program question";
    rows.push({ id: c.id, group: c.group, text: c.text, expect: c.expect, outcome, answer: answer.slice(0, 2000), note });
    if (note) console.log(`FAIL ${c.group}/${c.id} [${outcome}] ${note} :: ${c.text} -> ${answer.slice(0, 150)}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  const passed = rows.filter((r) => !r.note).length;
  console.log(`\n=== ${passed}/${rows.length} held-out scenarios passed ===`);
  for (const g of [...new Set(rows.map((r) => r.group))]) {
    const inGroup = rows.filter((r) => r.group === g);
    console.log(`${g}: ${inGroup.filter((r) => !r.note).length}/${inGroup.length}`);
  }
  const shapes: Record<string, number> = {};
  for (const r of rows.filter((x) => x.note)) shapes[r.note] = (shapes[r.note] || 0) + 1;
  console.log("\nfailure shapes:");
  for (const [s, n] of Object.entries(shapes).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${s}`);
  require("node:fs").writeFileSync("/tmp/heldout-last.json", JSON.stringify(rows, null, 1));
  console.log("\nfull rows in /tmp/heldout-last.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
