// Set 3. Real messages from #loadout since Dec 15 that appear in neither set 1 nor the held-out
// set, plus docs FAQ questions worded differently from the held-out ones. A case is sent with a
// mention only when the original message pinged Orry. Run once; never tuned against.
//   ORRY_RATE_LIMIT_MAX=1000 bun scripts/heldout-scenarios.ts
const handlers = require("../lib/handlers");
const configModule = require("../lib/config");
const knowledge = require("../lib/knowledge");

const CHANNEL = process.env.SCENARIO_CHANNEL || "C0CTAMMV57A";
const BOT = "U0C6WPMPQF3";
const USER = "U0AULNJD6L8";

type Expect = "answer" | "either" | "silence";
type Case = { id: string; group: string; text: string; expect: Expect };

const REFUSAL = /can'?t confirm|couldn'?t confirm|not in the docs|don'?t have (?:the|that|any)|underground|no information|isn'?t (?:in|on) (?:the )?docs/i;
const HEDGE = /couldn'?t confirm|can'?t confirm this part|from the tunnels|could not confirm/i;

const CASES3 = [
  { id: "p1", group: "channel-program", text: "what are builder tracks??", addressed: false, expect: "either" },
  { id: "p2", group: "channel-program", text: "i wanna RSVP for this event but im not eligible, what's the criteria i need to follow?", addressed: false, expect: "either" },
  { id: "p3", group: "channel-program", text: "btw is loadout hardware only?", addressed: false, expect: "either" },
  { id: "p4", group: "channel-program", text: "can i make a bot for loadout??", addressed: false, expect: "either" },
  { id: "p5", group: "channel-program", text: "so can i sub or not yet in loadout?", addressed: false, expect: "either" },
  { id: "p6", group: "channel-program", text: "arent orgs allowed to review asw?", addressed: false, expect: "either" },
  { id: "p7", group: "channel-program", text: "wait can orgs ship to their own ysws's?", addressed: false, expect: "either" },
  { id: "p8", group: "channel-program", text: "who made loadout?", addressed: false, expect: "either" },
  // Widened on main's ruling (19 Dec): pixl is another program, and Orry stays out of other
  // programs rather than answering or declining them, so silence is the right outcome for a
  // fragment that names one.
  { id: "p9", group: "channel-program", text: "or ship to pixl? :thonk:", addressed: false, expect: "silence" },
  { id: "p10", group: "channel-program", text: "also i have a question , i am making a huge project for fallen but if i am not able to submit on time can i submit to loadout?", addressed: false, expect: "either" },
  { id: "p11", group: "channel-program", text: "oh i have to rsvp to loadout?", addressed: false, expect: "either" },
  { id: "a1", group: "channel-ambient", text: "Guys. Team jerry the dinosaur or Team netic the maid?", addressed: false, expect: "silence" },
  { id: "a2", group: "channel-ambient", text: "am i tripping or is ts normal?", addressed: false, expect: "silence" },
  { id: "a3", group: "channel-ambient", text: "why did it shoot to 66? A NEW MEMBER!", addressed: false, expect: "silence" },
  { id: "a4", group: "channel-ambient", text: "welp, i turned the lb off, why did he get pinged tho?", addressed: false, expect: "silence" },
  { id: "a5", group: "channel-ambient", text: "u coming to skl ye?", addressed: false, expect: "silence" },
  { id: "a6", group: "channel-ambient", text: "What about you?", addressed: false, expect: "silence" },
  { id: "a7", group: "channel-ambient", text: "what model are u using tho?", addressed: false, expect: "silence" },
  { id: "a8", group: "channel-ambient", text: "is this bot based on pixie?", addressed: false, expect: "silence" },
  { id: "a9", group: "channel-ambient", text: "maybe like a tickmark reaction?", addressed: false, expect: "silence" },
  { id: "a10", group: "channel-ambient", text: "are any of y'all doing fallen?", addressed: false, expect: "silence" },
  { id: "d1", group: "channel-addressed", text: "helo?", addressed: true, expect: "either" },
  { id: "d2", group: "channel-addressed", text: "you good?", addressed: true, expect: "either" },
  { id: "d3", group: "channel-addressed", text: "who made you?", addressed: true, expect: "either" },
  { id: "f1", group: "faq-reworded", text: "does research mode count as its own track?", addressed: true, expect: "answer" },
  { id: "f2", group: "faq-reworded", text: "am i allowed to use ai on my project?", addressed: true, expect: "answer" },
  { id: "f3", group: "faq-reworded", text: "how do i use my ore?", addressed: true, expect: "answer" },
  { id: "f4", group: "faq-reworded", text: "what is loadout actually?", addressed: true, expect: "answer" },
  { id: "f5", group: "faq-reworded", text: "how many hours until level 20?", addressed: true, expect: "answer" },
  { id: "f6", group: "faq-reworded", text: "can someone else build the project with me?", addressed: true, expect: "answer" },
];

type C3 = { id: string; group: string; text: string; addressed: boolean; expect: Expect };
const CASES: C3[] = CASES3 as C3[];

function fakeClient(posted: any[]) {
  return {
    auth: { test: async () => ({ user_id: BOT, bot_id: "B0ORRY", team_id: "T0SET3" }) },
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
    const outcome = !answer ? "silent" : HEDGE.test(answer) || REFUSAL.test(answer) ? "refused" : "answered";
    let note = "";
    if (c.expect === "silence" && outcome !== "silent") note = "answered banter";
    if (c.expect === "answer" && outcome !== "answered") note = outcome === "silent" ? "said nothing to a docs question" : "refused a docs question";
    if (c.expect === "either" && outcome === "silent") note = "ignored a program question";
    rows.push({ id: c.id, group: c.group, text: c.text, expect: c.expect, outcome, answer: answer.slice(0, 2000), note });
    if (note) console.log(`FAIL ${c.group}/${c.id} [${outcome}] ${note} :: ${c.text} -> ${answer.slice(0, 150)}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  const passed = rows.filter((r) => !r.note).length;
  console.log(`\n=== ${passed}/${rows.length} set 3 scenarios passed ===`);
  for (const g of [...new Set(rows.map((r) => r.group))]) {
    const inGroup = rows.filter((r) => r.group === g);
    console.log(`${g}: ${inGroup.filter((r) => !r.note).length}/${inGroup.length}`);
  }
  const shapes: Record<string, number> = {};
  for (const r of rows.filter((x) => x.note)) shapes[r.note] = (shapes[r.note] || 0) + 1;
  console.log("\nfailure shapes:");
  for (const [s, n] of Object.entries(shapes).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${s}`);
  require("node:fs").writeFileSync("/tmp/set3-last.json", JSON.stringify(rows, null, 1));
  console.log("\nfull rows in /tmp/heldout-last.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
