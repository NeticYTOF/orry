process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const intent = require("../intent");
const engagement = require("./engagement");
const messagePolicy = require("./messagePolicy");

const settings = { enabled: true, mentionReplies: true, generalMentionChat: true };

async function gate(message: string, role: string, addressed: boolean, classifierResult: unknown) {
  const original = intent.classifyIntentContext;
  intent.classifyIntentContext = async () => classifierResult;
  try {
    const engaged = await engagement.classify({ message, program: null, role, addressed });
    return messagePolicy.planEngagement({ role, settings, addressed, addressedHow: "mention", engagement: engaged });
  } finally {
    intent.classifyIntentContext = original;
  }
}

test("addressed identity questions are answered without asking the classifier", async () => {
  for (const message of ["who are you", "what are you?", "<@U1> your name", "who made you"]) {
    const plan = await gate(message, "main", true, null);
    assert.equal(plan.proceed, true, message);
  }
});

test("addressed greetings and thanks are silence", async () => {
  for (const message of ["hi", "hello", "thanks", "ty", "gm"]) {
    const plan = await gate(message, "main", true, { verdict: intent.CASUAL_CHAT, directedAtHuman: false });
    assert.equal(plan.proceed, false, message);
  }
});

test("an addressed or ambient program question is still answered", async () => {
  const question = { verdict: intent.HELP_NEEDED, directedAtHuman: false };
  assert.equal((await gate("how do i submit my project", "main", true, question)).proceed, true);
  assert.equal((await gate("how do i submit my project", "main", false, question)).proceed, true);
  assert.equal((await gate("how do i submit my project", "dm", true, question)).proceed, true);
});

test("a classifier that is down means silence, addressed or not", async () => {
  for (const [role, addressed] of [
    ["main", true],
    ["main", false],
    ["help", false],
    ["dm", true],
  ] as const) {
    const plan = await gate("how do i submit my project", role, addressed, null);
    assert.equal(plan.proceed, false, `${role} addressed=${addressed}`);
  }
});
