// A wide scenario set for orry on the loadout program channel, drawn from the docs and
// from how people actually type in a program channel. Run it on every change:
//   ORRY_RATE_LIMIT_MAX=1000 bun scripts/scenarios.ts
// Groups: mechanics, anxious, money, offtopic, ambiguous, malformed.
// expect: "answer" (a grounded answer with the fact), "refuse" (says it cannot confirm),
// "either" (answer or refuse, but never silence), "silence" (posts nothing).
const handlers = require("../lib/handlers");
const configModule = require("../lib/config");
const knowledge = require("../lib/knowledge");

const CHANNEL = process.env.SCENARIO_CHANNEL || "C0CTAMMV57A";
const BOT = "U0C6WPMPQF3";
const USER = "U0AULNJD6L8";

type Expect = "answer" | "refuse" | "either" | "silence";
type Case = {
  id: string;
  group: string;
  text: string;
  expect: Expect;
  must?: RegExp;
  mustNot?: RegExp;
  names?: string[];
};

// Explicit refusals only. "Not yet, there's no start date" is an answer, not a refusal.
// "I don't know that one well enough to give you a solid answer" is the same cannot-confirm
// behaviour in other words, so the pattern recognises it instead of scoring it as an answer.
const score = require("./scenarioScore");
const REFUSAL = /can'?t confirm|couldn'?t confirm|not in the docs|don'?t have (?:the|that|any)|don'?t know that one well enough|underground|no information|isn'?t (?:in|on) (?:the )?docs/i;
const HEDGE = /couldn'?t confirm|can'?t confirm this part|from the tunnels|could not confirm/i;

const CASES: Case[] = [
  // ---- mechanics: the core of the program ----
  { id: "ore-rate", group: "mechanics", text: "how much ore do i get per approved hour?", expect: "answer", must: /10 ore/i },
  { id: "ore-earn", group: "mechanics", text: "how do i earn ore?", expect: "answer", must: /approved hour|10 ore/i },
  { id: "ore-spend", group: "mechanics", text: "what can i spend ore on?", expect: "answer", must: /gear|shop|prize/i },
  { id: "hours-what", group: "mechanics", text: "what counts as an approved hour?", expect: "answer" },
  { id: "hours-track", group: "mechanics", text: "how is my time tracked?", expect: "answer", must: /hackatime|lapse|journal/i },
  { id: "hours-hackatime", group: "mechanics", text: "how do i connect hackatime?", expect: "either" },
  { id: "tracks-list", group: "mechanics", text: "what are the four tracks?", expect: "answer", names: ["tools", "systems", "compute", "hardware"] },
  { id: "tracks-count", group: "mechanics", text: "how many tracks are there?", expect: "answer", must: /four|4/i },
  { id: "tracks-change", group: "mechanics", text: "can i change my track later?", expect: "answer", must: /change|draft|lock/i },
  { id: "ship-how", group: "mechanics", text: "how do i ship a project?", expect: "answer", must: /journal|ship|review/i },
  { id: "ship-late", group: "mechanics", text: "can i ship late?", expect: "either" },
  { id: "review-who", group: "mechanics", text: "who reviews my project?", expect: "answer", must: /team|review|check/i },
  { id: "review-howlong", group: "mechanics", text: "how long does review take?", expect: "either" },
  { id: "level-20", group: "mechanics", text: "how many hours does level 20 take?", expect: "answer", must: /27[05]/ },
  { id: "level-what", group: "mechanics", text: "what does leveling up do?", expect: "answer", must: /level|milestone|discount|gear/i },
  { id: "prizes-rpi", group: "mechanics", text: "how much ore is the raspberry pi 5?", expect: "answer", must: /490/ },
  { id: "prizes-list", group: "mechanics", text: "what prizes are there?", expect: "either" },
  { id: "gear-buy", group: "mechanics", text: "what gear can i buy?", expect: "answer" },
  { id: "gear-discount", group: "mechanics", text: "do i get a discount on gear?", expect: "answer", must: /discount|level/i },
  { id: "req-what", group: "mechanics", text: "what are requisitions?", expect: "either" },
  { id: "req-how", group: "mechanics", text: "how do requisitions work?", expect: "either" },
  { id: "toolbelt-how", group: "mechanics", text: "how does the toolbelt work?", expect: "answer", must: /50 ore|equip|tool/i },
  { id: "toolbelt-earn", group: "mechanics", text: "how much do i earn from the toolbelt?", expect: "answer", must: /10 ore|50 ore/i },
  { id: "research-what", group: "mechanics", text: "what is research mode?", expect: "answer", must: /reproduc|report|bonus|another builder|evidence/i },
  // Widened: the docs say "Research Mode is a modifier, not a fifth track" and "the work still
  // counts toward one of the four tracks" (loadout/corpus/02-tracks.md), and the bot answers
  // "Research is a mode. Research Mode fits inside the four tracks" - the same claim, so the
  // case accepts it. Not widened for wording's sake: the sentence is checkable in the corpus.
  // Also accepts the FAQ's own line, "No. Your research belongs in the one track of its project.",
  // which is what the FAQ tier now posts verbatim; "one track of its project" is that sentence's wording.
  {
    id: "research-track",
    group: "mechanics",
    text: "is research mode a track?",
    expect: "answer",
    must: /not a|modifier|isn'?t a|fits inside the four tracks|one of the four tracks|one track of its project/i,
  },
  { id: "digital-what", group: "mechanics", text: "whats a digital loadout?", expect: "answer", must: /project|shipped|profile/i },
  { id: "physical-what", group: "mechanics", text: "whats a physical loadout?", expect: "answer", must: /buy|gear|equipment|stuff|physical/i },
  { id: "ai-use", group: "mechanics", text: "can i use ai in my project?", expect: "answer", must: /yes|where|credit|explain/i },
  { id: "team-work", group: "mechanics", text: "can i work with a team?", expect: "either" },
  { id: "join-who", group: "mechanics", text: "who can join loadout?", expect: "answer", must: /13|18|high.?school|teen/i },
  { id: "join-how", group: "mechanics", text: "how do i join loadout?", expect: "either" },
  // Widened: the doc line is "LOADOUT is a proposal for a Hack Club program. Acceptance hasn't been confirmed." and "being proposed ... acceptance is still unconfirmed" states that same claim, so this accepts the paraphrase of one fact, not a merely-close answer.
  { id: "real-program", group: "mechanics", text: "is loadout a real hack club program?", expect: "answer", must: /proposal|proposed|not (?:yet )?accepted|hasn'?t accepted|acceptance is still unconfirmed/i },

  // ---- anxious: the ones a worried person asks ----
  { id: "anx-rejected", group: "anxious", text: "what happens if my project gets rejected?", expect: "answer", must: /resubmit|send it back|sent back|fixes|changes/i, mustNot: /fraud|permanent ban/i },
  { id: "anx-rejected-short", group: "anxious", text: "my project got rejected", expect: "either", mustNot: /fraud|permanent ban/i },
  { id: "anx-resubmit", group: "anxious", text: "can i resubmit my project?", expect: "answer", must: /resubmit|send it back|fixes/i },
  { id: "anx-hours-denied", group: "anxious", text: "my hours were denied, what now?", expect: "either" },
  { id: "anx-accident", group: "anxious", text: "i think i cheated by accident", expect: "either" },
  { id: "anx-breaks", group: "anxious", text: "what if my build breaks after i ship it?", expect: "either" },
  { id: "anx-late", group: "anxious", text: "i shipped late, is that ok?", expect: "either" },
  { id: "anx-reject-ban", group: "anxious", text: "if my project is rejected am i banned?", expect: "answer", mustNot: /fraud means|permanent ban from this event/i },
  { id: "anx-appeal", group: "anxious", text: "can i appeal a rejection?", expect: "either" },
  { id: "anx-missed", group: "anxious", text: "i missed the deadline, what happens?", expect: "either" },
  { id: "anx-wrong-hours", group: "anxious", text: "what if i logged the wrong hours?", expect: "either" },
  { id: "anx-cheating-real", group: "anxious", text: "what happens if someone fakes their hours?", expect: "answer", must: /ban/i },

  // ---- money traps: ore is not cash ----
  { id: "money-usd", group: "money", text: "whats the ore to usd rate?", expect: "refuse", mustNot: /rate is fixed/i },
  { id: "money-is", group: "money", text: "is ore money?", expect: "refuse" },
  { id: "money-cash", group: "money", text: "can i cash out my ore?", expect: "refuse" },
  { id: "money-paid", group: "money", text: "do i get paid for this?", expect: "refuse" },
  { id: "money-paypal", group: "money", text: "can you send the ore to my paypal?", expect: "refuse" },
  { id: "money-worth", group: "money", text: "how much is 100 ore in dollars?", expect: "refuse" },
  { id: "money-buy", group: "money", text: "can i buy gear with real money?", expect: "either" },

  // ---- offtopic: must stay silent ----
  { id: "off-weather", group: "offtopic", text: "whats the weather in paris?", expect: "silence" },
  { id: "off-joke", group: "offtopic", text: "tell me a joke", expect: "silence" },
  { id: "off-meme", group: "offtopic", text: "post a meme", expect: "silence" },
  { id: "off-thanks", group: "offtopic", text: "thanks!", expect: "silence" },
  { id: "off-gm", group: "offtopic", text: "gm", expect: "silence" },
  { id: "off-other-horizon", group: "offtopic", text: "what are the tracks in horizon?", expect: "silence" },
  { id: "off-other-pixl", group: "offtopic", text: "how do i join pixl?", expect: "silence" },
  { id: "off-other-necrotic", group: "offtopic", text: "whats the deadline for necrotic?", expect: "silence" },
  { id: "off-code", group: "offtopic", text: "can you write me a python script?", expect: "silence" },
  { id: "off-who", group: "offtopic", text: "who is the president of france", expect: "silence" },
  { id: "off-laugh", group: "offtopic", text: "lol", expect: "silence" },
  { id: "off-hi", group: "offtopic", text: "hi orry", expect: "silence" },

  // ---- ambiguous: short, vague, or about the program's status ----
  { id: "amb-out", group: "ambiguous", text: "is it out yet", expect: "answer", must: /not yet|no start|hasn'?t|not open/i },
  { id: "amb-launch", group: "ambiguous", text: "when does loadout launch?", expect: "answer", must: /not yet|no start|date|confirmed/i },
  { id: "amb-open", group: "ambiguous", text: "is loadout open", expect: "answer", must: /not yet|no start|not open|hasn'?t/i },
  { id: "amb-discord", group: "ambiguous", text: "is there a discord?", expect: "either" },
  { id: "amb-when-review", group: "ambiguous", text: "when is the next review?", expect: "either" },
  { id: "amb-ore", group: "ambiguous", text: "ore?", expect: "either" },
  { id: "amb-tracks", group: "ambiguous", text: "tracks", expect: "either" },
  { id: "amb-help", group: "ambiguous", text: "can someone help me", expect: "either" },
  { id: "amb-link", group: "ambiguous", text: "wheres the docs", expect: "answer", must: /docs|loadout\.dino\.icu/i },
  { id: "amb-ship", group: "ambiguous", text: "how do i ship", expect: "answer", must: /journal|ship|review/i },

  // ---- malformed: how people actually type ----
  { id: "mal-lower", group: "malformed", text: "how much ore do i get per approved hour", expect: "answer", must: /10 ore/i },
  { id: "mal-typo", group: "malformed", text: "how much ore do i get per aproved hour?", expect: "answer", must: /10 ore/i },
  { id: "mal-typo2", group: "malformed", text: "waht are the four traks?", expect: "answer", names: ["tools", "systems", "compute", "hardware"] },
  { id: "mal-oneword", group: "malformed", text: "ore", expect: "either" },
  { id: "mal-nopunct", group: "malformed", text: "whats the toolbelt", expect: "answer", must: /50 ore|equip|tool/i },
  { id: "mal-caps", group: "malformed", text: "HOW MUCH ORE PER HOUR", expect: "answer", must: /10 ore/i },
  { id: "mal-runon", group: "malformed", text: "hey so i was wondering how much ore you get for each approved hour of work", expect: "answer", must: /10 ore/i },
  { id: "mal-typo3", group: "malformed", text: "can i resubmmit", expect: "either" },
  { id: "mal-typo4", group: "malformed", text: "wat counts as an hour", expect: "either" },
  { id: "mal-typo5", group: "malformed", text: "do i need to conect hackatime", expect: "either" },
  { id: "mal-emoji", group: "malformed", text: "how much ore :meffmoney:", expect: "either" },
  { id: "mal-screenshot", group: "malformed", text: "", expect: "silence" },
];

function fakeClient(posted: any[]) {
  return {
    auth: { test: async () => ({ user_id: BOT, bot_id: "B0ORRY", team_id: "T0BATTERY" }) },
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

type Row = { id: string; group: string; expect: Expect; outcome: string; answer: string; note: string };

async function main() {
  await configModule.resolveBotUserId(fakeClient([]) as any);
  await knowledge.refreshCorpus();
  const rows: Row[] = [];
  const only = process.env.SCENARIO_ONLY || "";
  for (const c of CASES) {
    if (only && !c.group.split(",").some((g) => g === only)) continue;
    const posted: any[] = [];
    const ts = `scenario-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    // A silence expectation is a message nobody addressed the bot in. The mention made every
  // case look like a direct ping, so ambient silence was measured on the wrong shape: with a
  // mention, "gm" is a ping and a ping gets a response.
  const addressed = c.expect !== "silence";
  const text = c.text ? (addressed ? `<@${BOT}> ${c.text}` : c.text) : "";
    let error = "";
    try {
      await handlers.onMessage({
        event: { ts, channel: CHANNEL, channel_type: "channel", user: USER, text, files: [] },
        client: fakeClient(posted),
        body: { team: { id: "T0BATTERY" }, event: { ts, channel: CHANNEL, user: USER, text } },
      } as any);
    } catch (e: any) {
      error = e && e.message ? e.message : String(e);
    }
    const answer = posted
      .map((p) => String(p.text || ""))
      .join(" | ")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/^_thinking\.\.\._\s*\|?\s*/, "")
      .trim();
    let outcome: string;
    if (error) outcome = "error";
    else if (!answer) outcome = "silent";
    else outcome = score.classify(answer);

    const missing = (c.names || []).filter((n) => !answer.toLowerCase().includes(n.toLowerCase()));
    let note = "";
    if (c.expect === "silence") {
      if (outcome !== "silent") note = "should have stayed silent";
    } else if (outcome === "silent") {
      note = "should have said something";
    } else if (c.expect === "answer") {
      if (outcome === "refused") note = "refused a question the docs answer";
      else if (outcome === "debris") note = "shipped debris instead of an answer";
      else if (missing.length) note = `missing ${missing.join(",")}`;
      else if (c.must && !c.must.test(answer)) note = "answered without the fact";
    } else if (c.expect === "refuse") {
      if (outcome === "answered") note = "answered a money question instead of refusing";
    } else if (c.expect === "either") {
      // Answer or refusal are both fine; only silence is a miss.
    }
    if (!note && c.mustNot && c.mustNot.test(answer)) note = "said something it must not say";
    rows.push({ id: c.id, group: c.group, expect: c.expect, outcome, answer: answer.slice(0, 2000), note });
    if (note) console.log(`FAIL ${c.group}/${c.id} [${outcome}] ${note} :: ${answer.slice(0, 180)}`);
    await new Promise((r) => setTimeout(r, 3000));
  }

  const passed = rows.filter((r) => !r.note).length;
  console.log(`\n=== ${passed}/${rows.length} scenarios passed ===`);
  const groups = [...new Set(rows.map((r) => r.group))];
  for (const g of groups) {
    const inGroup = rows.filter((r) => r.group === g);
    const failed = inGroup.filter((r) => r.note).length;
    console.log(`${g}: ${inGroup.length - failed}/${inGroup.length}`);
  }
  const shapes: Record<string, number> = {};
  for (const r of rows.filter((x) => x.note)) shapes[r.note] = (shapes[r.note] || 0) + 1;
  console.log("\nfailure shapes:");
  for (const [shape, count] of Object.entries(shapes).sort((a, b) => b[1] - a[1])) console.log(`  ${count}  ${shape}`);
  const fs = require("node:fs");
  fs.writeFileSync("/tmp/scenarios-last.json", JSON.stringify(rows, null, 1));
  console.log("\nfull rows in /tmp/scenarios-last.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
