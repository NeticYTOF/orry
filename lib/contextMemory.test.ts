import { test, expect } from "bun:test";

process.env.ORRY_DB_PATH = ":memory:";
const db = require("./db");
db.open(":memory:");
const context = require("./context");

test("thread context is forgotten after an idle hour, like the thread row", () => {
  const realNow = Date.now;
  try {
    context.addToThread("t-idle", "user", "my grant code is missing");
    Date.now = () => realNow() + 61 * 60 * 1000;
    expect(context.getThreadContext("t-idle")).toBeNull();
  } finally {
    Date.now = realNow;
  }
});

test("seeding a long thread keeps the question and the latest replies", async () => {
  const all = Array.from({ length: 60 }, (_, i) => ({ ts: String(i + 1), user: "U1", text: `message ${i + 1}` }));
  const client = {
    conversations: {
      replies: async ({ limit }: { limit: number }) => ({ messages: all.slice(0, limit) }),
    },
  };
  await context.seedFromSlack(client, "C1", "t-long", "UBOT");
  const texts = context.getThreadMessages("t-long", 100).map((m: { text: string }) => m.text);
  expect(texts).toContain("message 60");
  expect(texts).toContain("message 1");
});
