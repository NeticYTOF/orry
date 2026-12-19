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
  { id: "s1", group: "channel-program", text: "wdym bro has money enough to give loadout gng AI subs but still begging in a <#C067WHE64H5> thread?", addressed: false, expect: "either" },
  { id: "s2", group: "channel-program", text: "wait can orgs ship to their own ysws's?", addressed: false, expect: "either" },
  { id: "s3", group: "channel-program", text: "Wdym from loadout?", addressed: false, expect: "either" },
  { id: "s4", group: "channel-program", text: "like after the loadout pfp?", addressed: false, expect: "either" },
  { id: "s5", group: "channel-program", text: "yo shud i lwk draw a pfp for myself after loadout?", addressed: false, expect: "either" },
  { id: "s6", group: "channel-program", text: "like whole project?", addressed: false, expect: "either" },
  { id: "s7", group: "channel-program", text: "who build rivet?", addressed: false, expect: "silence" },
  { id: "s8", group: "channel-program", text: "i thought the lore was abt orry and goose?", addressed: false, expect: "silence" },
  { id: "n1", group: "channel-ambient", text: "nah, is that racist?", addressed: false, expect: "silence" },
  { id: "n2", group: "channel-ambient", text: "who tf is hanne?", addressed: false, expect: "silence" },
  { id: "n3", group: "channel-ambient", text: "Are you white or black?", addressed: false, expect: "silence" },
  { id: "n4", group: "channel-ambient", text: "did you guys know the FAA uses Windows 95 computer?", addressed: false, expect: "silence" },
  { id: "n5", group: "channel-ambient", text: "where did you go for field trip?", addressed: false, expect: "silence" },
  { id: "n6", group: "channel-ambient", text: "mangoman is a friend of Seb?", addressed: false, expect: "silence" },
  { id: "n7", group: "channel-ambient", text: "who likes minecraft?", addressed: false, expect: "silence" },
  { id: "n8", group: "channel-ambient", text: "you in school?", addressed: false, expect: "silence" },
  { id: "n9", group: "channel-ambient", text: "why do you want to do terminal shit?", addressed: false, expect: "silence" },
  { id: "n10", group: "channel-ambient", text: "wt happened?", addressed: false, expect: "silence" },
  { id: "n11", group: "channel-ambient", text: "wait baguette how old is u?", addressed: false, expect: "silence" },
  { id: "n12", group: "channel-ambient", text: "is it ok if i use sqllite for the bot's databse?", addressed: false, expect: "silence" },
  { id: "t1", group: "channel-addressed", text: "helo?", addressed: true, expect: "either" },
  { id: "t2", group: "channel-addressed", text: "you good?", addressed: true, expect: "either" },
  { id: "t3", group: "channel-addressed", text: "who made you?", addressed: true, expect: "either" },
  { id: "t4", group: "channel-addressed", text: "what is this ysws", addressed: true, expect: "either" },
  { id: "t5", group: "channel-addressed", text: "hey", addressed: true, expect: "silence" },
  { id: "t6", group: "channel-addressed", text: "helo", addressed: true, expect: "silence" },
  { id: "g1", group: "faq-reworded", text: "what can i buy with the ore i earn?", addressed: true, expect: "answer" },
  { id: "g2", group: "faq-reworded", text: "what gets me ore?", addressed: true, expect: "answer" },
  { id: "g3", group: "faq-reworded", text: "do i have to stay in one track?", addressed: true, expect: "answer" },
  { id: "g4", group: "faq-reworded", text: "are the levels permanent?", addressed: true, expect: "answer" },
];

type C3 = { id: string; group: string; text: string; addressed: boolean; expect: Expect };
const CASES: C3[] = CASES3 as C3[];

function fakeClient(posted: any[]) {
  return {
    auth: { test: async () => ({ user_id: BOT, bot_id: "B0ORRY", team_id: "T0SET5" }) },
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
    rows.push({ id: c.id, group: c.group, text: c.text, expect: c.expect, outcome, answer: answer.slice(0, 2000), note });
    if (note) console.log(`FAIL ${c.group}/${c.id} [${outcome}] ${note} :: ${c.text} -> ${answer.slice(0, 150)}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  const passed = rows.filter((r) => !r.note).length;
  console.log(`\n=== ${passed}/${rows.length} set 5 scenarios passed ===`);
  for (const g of [...new Set(rows.map((r) => r.group))]) {
    const inGroup = rows.filter((r) => r.group === g);
    console.log(`${g}: ${inGroup.filter((r) => !r.note).length}/${inGroup.length}`);
  }
  const shapes: Record<string, number> = {};
  for (const r of rows.filter((x) => x.note)) shapes[r.note] = (shapes[r.note] || 0) + 1;
  console.log("\nfailure shapes:");
  for (const [s, n] of Object.entries(shapes).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${s}`);
  require("node:fs").writeFileSync("/tmp/set5-last.json", JSON.stringify(rows, null, 1));
  console.log("\nfull rows in /tmp/heldout-last.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
