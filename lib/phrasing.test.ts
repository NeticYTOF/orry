import { test, expect } from "bun:test";

process.env.ORRY_DB_PATH = ":memory:";
const db = require("./db");
db.open(":memory:");
const respond = require("./respond");
const handlers = require("./handlers");
const eligibility = require("./eligibility");

test("a question that mentions stopping or quiet does not mute the thread", () => {
  for (const question of [
    "orry how do i stop the server",
    "orry can i mute a pin on the board",
    "hey orry, when does my project leave review?",
    "orry why is my build so quiet",
    "stop motion projects count orry?",
    "how do i stop pinging my server",
  ]) {
    expect([question, respond.isMuteRequest(question)]).toEqual([question, false]);
  }
  for (const request of ["orry please stop", "stop it orry", "orry leave this thread", "orry stop replying", "!mute"]) {
    expect([request, respond.isMuteRequest(request)]).toEqual([request, true]);
  }
});

test("a name that closes a question addresses the bot", () => {
  expect(handlers.mentionsOrryByName("who is jerry, orry?")).toBe(true);
  expect(handlers.mentionsOrryByName("i asked jerry, orry is down?")).toBe(false);
});

test("asking for a human in plain words reaches one", () => {
  for (const text of ["i need a human", "get me a real person", "can a human help?"]) {
    expect([text, eligibility.sensitiveHit(text)]).toEqual([text, true]);
  }
  for (const text of ["i need a person to test my game", "can a human help me understand pointers"]) {
    expect([text, eligibility.sensitiveHit(text)]).toEqual([text, false]);
  }
});

test("a thread summary is posted publicly only when asked for up front", async () => {
  const sumThread = require("./sumThread");
  const { config } = require("./config");
  const saved = sumThread.summarizeThreadForHelper;
  config.slack.adminUserIds = ["U0ADMIN"];
  sumThread.summarizeThreadForHelper = async () => "summary";
  const run = async (question: string) => {
    let publicPosts = 0;
    const client = {
      chat: { postMessage: async () => ((publicPosts += 1), { ts: "1" }), postEphemeral: async () => ({}) },
    };
    await handlers.handleSumRequest({
      event: { ts: "s2", thread_ts: "s1", channel: "C1", user: "U0ADMIN", text: question },
      client,
      question,
      prog: { id: "p", name: "P" },
      mentionOnly: false,
      claimFirst: false,
    });
    return publicPosts;
  };
  try {
    expect(await run("!sum the blog post argument")).toBe(0);
    expect(await run("!sum public")).toBe(1);
  } finally {
    sumThread.summarizeThreadForHelper = saved;
  }
});

test("a DM that @mentions the bot is handled as a DM", async () => {
  const { config } = require("./config");
  const savedBot = config.slack.botUserId;
  const savedRespond = respond.respond;
  config.slack.botUserId = "UBOT";
  const calls: any[] = [];
  respond.respond = async (args: any) => calls.push(args);
  try {
    await handlers.onMessage({
      event: { ts: "dm-1", channel: "D1", channel_type: "im", user: "U1", text: "<@UBOT> how do i join" },
      client: {},
    });
    expect(calls.map((c) => [c.isDm, c.question])).toEqual([[true, "how do i join"]]);
  } finally {
    respond.respond = savedRespond;
    config.slack.botUserId = savedBot;
  }
});
