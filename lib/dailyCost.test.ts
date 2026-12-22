import { test, expect } from "bun:test";

process.env.ORRY_DB_PATH = ":memory:";
const db = require("./db");
db.open(":memory:");
const { config } = require("./config");
const { dayStart, dayOf } = require("./daySeries");
const report = require("./report");

function usage(createdAt: number, costUsd: number) {
  db.recordLlmUsage({ operation: "answer", status: "success", costUsd });
  db.handle().query("UPDATE llm_usage SET created_at = ? WHERE id = (SELECT MAX(id) FROM llm_usage)").run(createdAt);
}

test("the daily cost digest covers the whole of the last finished IST day, once", async () => {
  const today = dayStart(Date.now());
  // 01:00 and 23:00 IST yesterday, plus one call today that belongs to the next digest.
  usage(today - 23 * 3600000, 1);
  usage(today - 3600000, 2);
  usage(today, 4);
  config.reportChannel = "C-COSTS";
  const posts: string[] = [];
  const client = {
    chat: {
      postMessage: async (p: { text: string }) => {
        posts.push(p.text);
        return { ts: "1" };
      },
    },
  };

  await report.tick(client);
  await report.tick(client);

  const digests = posts.filter((text) => text.includes("api costs"));
  expect(digests).toHaveLength(1);
  expect(digests[0]).toContain(`api costs ${dayOf(today - 1)}`);
  expect(digests[0]).toContain("total $3.000");
});
