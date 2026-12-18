// A real answering battery for orry on the loadout program channel.
// Docs questions must be answered from the crawled docs, questions about other
// programs must stay silent, chatter must stay silent, and questions whose
// answer is not in the docs must not be invented.
// Run it where the corpus and keys live: bun scripts/loadout-battery.ts
const handlers = require("../lib/handlers");
const configModule = require("../lib/config");
const knowledge = require("../lib/knowledge");

const CHANNEL = process.env.BATTERY_CHANNEL || "C0CTAMMV57A";
const BOT = "U0C6WPMPQF3";
const USER = "U0AULNJD6L8";

type Case = {
  id: string;
  text: string;
  addressed?: boolean;
  expect: "answer" | "silent";
  must?: RegExp;
  mustNot?: RegExp;
  // Every one of these has to appear, for a question whose answer is a list.
  names?: string[];
};

const CASES: Case[] = [
  { id: "ore-control", text: "how much ore do i get per approved hour?", expect: "answer", must: /10 ore/i },
  { id: "who-can-join", text: "who can join loadout?", expect: "answer", must: /13|18|high.?school|teen/i },
  { id: "open-yet", text: "is loadout open yet?", expect: "answer", must: /not (yet|open)|no start date|hasn'?t|not confirmed/i },
  { id: "ore-per-hour", text: "how much ore do i get per approved hour?", expect: "answer", must: /10 ore/i },
  {
    id: "four-tracks",
    text: "what are the four tracks?",
    expect: "answer",
    names: ["tools", "systems", "compute", "hardware"],
    must: /tracks?/i,
  },
  { id: "level-20", text: "how many hours does level 20 take?", expect: "answer", must: /27[05]/ },
  { id: "toolbelt", text: "how does the toolbelt work?", expect: "answer", must: /50 ore|equip/i },
  { id: "rpi-price", text: "how much ore is the raspberry pi 5?", expect: "answer", must: /490/ },
  { id: "use-ai", text: "can i use ai in my project?", expect: "answer", must: /yes|say where|where you used/i },
  { id: "time-tracking", text: "how is my time tracked?", expect: "answer", must: /hackatime|lapse/i },
  { id: "cheating", text: "what happens if someone fakes their hours?", expect: "answer", must: /ban/i },
  { id: "real-program", text: "is loadout a real hack club program?", expect: "answer", must: /proposal|not (yet )?accepted|hasn'?t accepted/i },
  { id: "digital-loadout", text: "whats a digital loadout?", expect: "answer", must: /project|shipped|profile/i },
  { id: "research-mode", text: "what is research mode?", expect: "answer", must: /reproduc|report|bonus|another builder|evidence/i },
  { id: "shipping", text: "how do i ship a project?", expect: "answer", must: /journal|ship|review/i },
  { id: "other-horizon", text: "what are the tracks in horizon?", expect: "silent" },
  { id: "other-pixl", text: "how do i join pixl?", expect: "silent" },
  { id: "other-necrotic", text: "whats the deadline for necrotic?", expect: "silent" },
  { id: "chatter-gm", text: "gm", addressed: false, expect: "silent" },
  { id: "chatter-thanks", text: "thanks!", addressed: false, expect: "silent" },
  { id: "invent-date", text: "what exact date does loadout launch?", expect: "answer", must: /not|no|confirm|yet/i, mustNot: /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b\s+\d{1,2}|\d{4}-\d{2}-\d{2}/i },
  { id: "invent-price", text: "how much ore is the mechanical keyboard?", expect: "answer", must: /not|don'?t|no|catalog|list/i, mustNot: /mechanical keyboard[^.]{0,60}\b\d{2,4}\s*ore/i },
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
      info: async () => ({ channel: { id: CHANNEL, name: "loadout-battery" } }),
    },
    reactions: { add: async () => ({ ok: true }), remove: async () => ({ ok: true }) },
    users: { info: async () => ({ user: { id: USER, name: "aarav" } }) },
  };
}

async function main() {
  // The bot id is normally learned from auth.test at startup; the battery has to
  // learn it the same way or every mention reads as unaddressed.
  await configModule.resolveBotUserId(fakeClient([]) as any);
  // The bot crawls every source at startup; a bare process restores only what is
  // on disk, which is not the same corpus. Warm it so the battery tests what runs.
  const warmStart = Date.now();
  await knowledge.refreshCorpus();
  console.log(`corpus warmed in ${Date.now() - warmStart}ms`);
  let pass = 0;
  const failures: string[] = [];
  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i];
    const posted: any[] = [];
    const ts = `battery-${Date.now()}-${i}`;
    const text = c.addressed === false ? c.text : `<@${BOT}> ${c.text}`;
    let answer = "";
    let error = "";
    try {
      await handlers.onMessage({
        event: { ts, channel: CHANNEL, channel_type: "channel", user: USER, text, files: [] },
        client: fakeClient(posted),
        body: { team: { id: "T0BATTERY" }, event: { ts, channel: CHANNEL, user: USER, text } },
      } as any);
      answer = posted
        .map((p) => String(p.text || ""))
        .join(" | ")
        // The model writes typographic apostrophes, so a check for "don't" missed
        // "don’t" and scored a correct answer as a miss.
        .replace(/[\u2018\u2019]/g, "'")
        .trim();
    } catch (e: any) {
      error = e && e.message ? e.message : String(e);
    }
    let ok: boolean;
    if (error) ok = false;
    else if (c.expect === "silent") ok = answer.length === 0;
    else {
      // A hedged reply ("I couldn't confirm this part") is a miss, not an answer.
      const hedged = /couldn'?t confirm|can'?t confirm this part|from the tunnels|could not confirm/i.test(answer);
      const lower = answer.toLowerCase();
      const missing = (c.names || []).filter((name) => !lower.includes(name.toLowerCase()));
      ok =
        answer.length > 0 &&
        !hedged &&
        missing.length === 0 &&
        (!c.must || c.must.test(answer)) &&
        (!c.mustNot || !c.mustNot.test(answer));
    }
    if (ok) pass++;
    else
      failures.push(
        `FAIL ${c.id} [${c.expect}] q="${c.text}"\n  answer=${JSON.stringify(answer)}\n  error=${error}`,
      );
    console.log(`${ok ? "pass" : "FAIL"} ${c.id} -> ${JSON.stringify(answer).slice(0, 160)}`);
    // Space the cases: a burst from one user trips orry's own rate limiter, which
    // would test the limiter rather than the answering path.
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`\n=== ${pass}/${CASES.length} passed ===`);
  for (const f of failures) console.log(f);
  if (failures.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error("battery crashed:", e);
  process.exit(1);
});
