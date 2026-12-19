// Set 4. The held-back slice of the same #loadout window as set 3 (Dec 15-19) plus the five
// questions posted since the set 3 cutoff. None of it appears in set 1, set 3 or the held-out set,
// and none of it was in front of anyone while the fixes were being made. Run once, never tuned.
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

const CASES3 = [
  { id: "q1", group: "channel-program", text: "Who da loadout orgs?", addressed: false, expect: "either" },
  { id: "q2", group: "channel-program", text: "Hi , any way i can join the org for loadout? I can help with reviewing , making a slack app or anything else.", addressed: false, expect: "either" },
  { id: "q3", group: "channel-program", text: "wait can orgs ship to their own ysws's?", addressed: false, expect: "either" },
  { id: "q4", group: "channel-program", text: "is it legal if I make a loadout bot and ship it to phantom???", addressed: false, expect: "either" },
  { id: "q5", group: "channel-program", text: "should i skip school(tommorrow) and work on the loadout bot?", addressed: false, expect: "either" },
  { id: "q6", group: "channel-program", text: "should i write up a quick loadout draft post?", addressed: false, expect: "either" },
  // Silence is right here, on main's ruling (19 Dec): this is meta about the bot's own code, not a
  // question about Loadout, and the rule was deliberately not widened to cover it.
  { id: "q7", group: "channel-program", text: "shud i use old orry as base strip help features?", addressed: false, expect: "silence" },
  // Silence is right here too, same ruling: goose is another bot, not Loadout, so naming it is not
  // a reason to answer.
  { id: "q8", group: "channel-program", text: "did goose join work? i cant see commands you run", addressed: false, expect: "silence" },
  // The live failure of 19 Dec: asked "what are toolbelts", Orry answered with the tracks
  // sentence. No passage mentioned toolbelts, so the answer was grounded in the wrong page.
  { id: "q9", group: "channel-program", text: "what are toolbelts", addressed: false, expect: "either", mustNot: /Tools, Systems, Compute|track it fits/i },
  { id: "m1", group: "channel-ambient", text: ":sobson: ts you bro?", addressed: false, expect: "silence" },
  { id: "m2", group: "channel-ambient", text: "Have you guys ever doomscrolled so bad that your feed ran out?", addressed: false, expect: "silence" },
  { id: "m3", group: "channel-ambient", text: "Guess Who's Birthday It Is?!?", addressed: false, expect: "silence" },
  { id: "m4", group: "channel-ambient", text: "is anyone interested in fragrances and perfumes?", addressed: false, expect: "silence" },
  { id: "m5", group: "channel-ambient", text: "which state are you from?", addressed: false, expect: "silence" },
  { id: "m6", group: "channel-ambient", text: "how is grade 11? what stream you chose?", addressed: false, expect: "silence" },
  { id: "m7", group: "channel-ambient", text: "which u in ?", addressed: false, expect: "silence" },
  { id: "m8", group: "channel-ambient", text: "lwk, how are yall?", addressed: false, expect: "silence" },
  { id: "m9", group: "channel-ambient", text: "you guys met wind?", addressed: false, expect: "silence" },
  { id: "m10", group: "channel-ambient", text: "So Netic, How is Business and all? all good?", addressed: false, expect: "silence" },
  { id: "m11", group: "channel-ambient", text: "who's watching the race on sunday?", addressed: false, expect: "silence" },
  { id: "m12", group: "channel-ambient", text: "are masjids common in dubai?", addressed: false, expect: "silence" },
  { id: "r1", group: "channel-addressed", text: "what do you think about goose", addressed: true, expect: "either" },
  { id: "r2", group: "channel-addressed", text: "what is this ysws", addressed: true, expect: "either" },
  { id: "r3", group: "channel-addressed", text: "hey", addressed: true, expect: "silence" },
  { id: "r4", group: "channel-addressed", text: "helo", addressed: true, expect: "silence" },
  { id: "f1", group: "faq-reworded", text: "what's the deal with ore?", addressed: true, expect: "answer" },
  { id: "f2", group: "faq-reworded", text: "can i pick which track my project counts for?", addressed: true, expect: "answer" },
  { id: "f3", group: "faq-reworded", text: "how do i get my project reviewed?", addressed: true, expect: "answer" },
  { id: "f4", group: "faq-reworded", text: "what are the levels for?", addressed: true, expect: "answer" },
  { id: "f5", group: "faq-reworded", text: "do i need to be a teenager to join?", addressed: true, expect: "answer" },
  { id: "f6", group: "faq-reworded", text: "how much ore is the raspberry pi 5?", addressed: true, expect: "answer" },
];

type C3 = { id: string; group: string; text: string; addressed: boolean; expect: Expect; mustNot?: RegExp };
const CASES: C3[] = CASES3 as C3[];

function fakeClient(posted: any[]) {
  return {
    auth: { test: async () => ({ user_id: BOT, bot_id: "B0ORRY", team_id: "T0SET4" }) },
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
    const text = c.addressed ? `<@${BOT}> ${c.text}` : c.text;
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
    if (!note && c.mustNot && c.mustNot.test(answer)) note = "said something it must not say";
    rows.push({ id: c.id, group: c.group, text: c.text, expect: c.expect, outcome, answer: answer.slice(0, 2000), note });
    if (note) console.log(`FAIL ${c.group}/${c.id} [${outcome}] ${note} :: ${c.text} -> ${answer.slice(0, 150)}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  const passed = rows.filter((r) => !r.note).length;
  console.log(`\n=== ${passed}/${rows.length} set 4 scenarios passed ===`);
  for (const g of [...new Set(rows.map((r) => r.group))]) {
    const inGroup = rows.filter((r) => r.group === g);
    console.log(`${g}: ${inGroup.filter((r) => !r.note).length}/${inGroup.length}`);
  }
  const shapes: Record<string, number> = {};
  for (const r of rows.filter((x) => x.note)) shapes[r.note] = (shapes[r.note] || 0) + 1;
  console.log("\nfailure shapes:");
  for (const [s, n] of Object.entries(shapes).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${s}`);
  require("node:fs").writeFileSync("/tmp/set4-last.json", JSON.stringify(rows, null, 1));
  console.log("\nfull rows in /tmp/heldout-last.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
