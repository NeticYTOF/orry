import { test, expect } from "bun:test";

process.env.ORRY_DB_PATH = ":memory:";
const db = require("./db");
db.open(":memory:");
const { config } = require("./config");
const handlers = require("./handlers");
const respond = require("./respond");
const eligibility = require("./eligibility");

const CHANNEL = "C0THREADQ";
config.slack.faqChannels = [CHANNEL];
config.slack.botUserId = "UBOT";

let next = 0;
// A reply in a thread the bot has never spoken in, started by someone else.
async function replyInThread(text: string, others: string[] = []) {
  next += 1;
  const threadTs = `${next}000.0`;
  const calls: any[] = [];
  const saved = respond.respond;
  respond.respond = async (args: any) => void calls.push(args);
  const client = {
    conversations: {
      replies: async () => ({ messages: others.map((user, i) => ({ user, ts: `${next}000.${i + 1}`, text: "hm" })) }),
    },
  };
  try {
    await handlers.onMessage({
      event: { ts: `${next}000.9`, thread_ts: threadTs, channel: CHANNEL, user: "U0ASKER", text },
      client,
    });
  } finally {
    respond.respond = saved;
  }
  return calls;
}

test("a question in a thread the bot never joined goes to the classifier as an ambient message", async () => {
  const calls = await replyInThread("how do i earn ore?");
  expect(calls.map((c) => [c.mode, c.addressed])).toEqual([[respond.HELP_ONLY, false]]);
});

test("other people being in the thread does not stop a question being classified", async () => {
  const calls = await replyInThread("how do i earn ore?", ["U0OTHER"]);
  expect(calls).toHaveLength(1);
});

test("a question put to a person in the thread is left to that person", async () => {
  for (const text of ["did you try reseating the cable?", "what error do you get?", "can you send your code?"]) {
    expect([text, (await replyInThread(text, ["U0OTHER"])).length]).toEqual([text, 0]);
  }
});

test("eligibility no longer drops a thread message just because the bot is not in the thread", () => {
  const verdict = eligibility.shouldOrryRespond({
    text: "how do i link hackatime to my project?",
    isTopLevel: false,
    thread: {},
  });
  expect(verdict.decision).toBe(eligibility.REPLY);
});
