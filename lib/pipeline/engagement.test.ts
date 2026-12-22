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
    return messagePolicy.planEngagement({
      role,
      settings,
      addressed,
      addressedHow: "mention",
      engagement: engaged,
      question: message,
    });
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

test("addressed greetings and thanks get one short line", async () => {
  // Addressed never means silence: a greeting or a thanks spoken to Orry comes back as one short
  // human line rather than nothing.
  for (const message of ["hi", "hello", "thanks", "ty", "gm"]) {
    const plan = await gate(message, "main", true, { verdict: intent.CASUAL_CHAT, directedAtHuman: false });
    assert.equal(plan.proceed, true, message);
  }
});

test("an addressed or ambient program question is still answered", async () => {
  const question = { verdict: intent.HELP_NEEDED, directedAtHuman: false };
  assert.equal((await gate("how do i submit my project", "main", true, question)).proceed, true);
  assert.equal((await gate("how do i submit my project", "main", false, question)).proceed, true);
  assert.equal((await gate("how do i submit my project", "dm", true, question)).proceed, true);
});

test("a classifier that is down is silence unless the message is addressed", async () => {
  // A main channel still tries a question that names the program; chatter and help stay quiet.
  assert.equal((await gate("how do i submit my project", "main", false, null)).proceed, true);
  assert.equal((await gate("why is it so quiet?", "main", false, null)).proceed, false);
  assert.equal((await gate("how do i submit my project", "help", false, null)).proceed, false);
  for (const role of ["main", "help", "dm"]) {
    assert.equal((await gate("how do i submit my project", role, true, null)).proceed, true, role);
    // Addressed never means silence: "ok" spoken to Orry gets one short line even on an outage.
    assert.equal((await gate("ok", role, true, null)).proceed, true, role);
  }
});

test("classifier down: an addressed question is answered only when topical, and ambient is not", async () => {
  const recipe = "give me a chocolate chip cookie recipe";
  const grant = await engagement.classify({
    message: "how do i get my grant code",
    program: null,
    role: "main",
    addressed: true,
  });
  assert.equal(grant.engage, true);
  // With a reachable classifier this lands on its verdict; with the classifier
  // down it lands on the shape fallback. Either way the question is answered.
  assert.ok(["addressed_general_request", "support_question"].includes(grant.intent), grant.intent);
  // Addressed off-topic gets the short "cannot confirm" line, not silence; ambient stays quiet.
  assert.equal((await gate(recipe, "main", true, null)).proceed, true);
  assert.equal((await gate("how do i get my grant code", "main", false, null)).proceed, false);
  assert.equal((await gate("how do i get my grant code", "main", true, null)).proceed, true);
  assert.equal((await gate("ok", "main", true, null)).proceed, true);
});

test("classifier up: its verdict decides topicality, the term list does not rescue OFF_TOPIC", async () => {
  const offTopic = { verdict: intent.OFF_TOPIC, directedAtHuman: false };
  const help = { verdict: intent.HELP_NEEDED, directedAtHuman: false };
  for (const message of [
    "which ship was the Titanic",
    "linux kernel",
    "review my essay",
    "give me a chocolate chip cookie recipe",
    "how do i get my grant code",
  ]) {
    // Addressed is answered even when the verdict is OFF_TOPIC: the verdict decides the words, not
    // whether the person who spoke to Orry hears back.
    assert.equal((await gate(message, "main", true, offTopic)).proceed, true, message);
  }
  for (const message of ["how do i unlock the next region", "is my build broken?", "what does the wiki say about X"]) {
    assert.equal((await gate(message, "main", true, help)).proceed, true, message);
  }
});

test("looksTopical: Loadout and Hack Club terms and the program name, not everyday questions", () => {
  const program = { id: "acme", name: "Acme" };
  for (const text of [
    "how do i earn bolts",
    "when does the next event start",
    "what is my grant code",
    "<@U1> what is acme?",
  ]) {
    assert.equal(engagement.looksTopical(text, program), true, text);
  }
  for (const text of [
    "give me a cookie recipe",
    "which language should i learn",
    "why is the sky blue",
    "what happened before",
  ]) {
    assert.equal(engagement.looksTopical(text, program), false, text);
  }
});

test("looksTopical: the outage fallback needs an owned channel, an error and an interrogative", () => {
  const q = "what is restoration energy?";
  assert.equal(engagement.looksTopical(q, null, { role: "main", error: "unavailable" }), true);
  assert.equal(engagement.looksTopical(q, null, { role: "main", error: null }), false);
  assert.equal(engagement.looksTopical(q, null, { role: "dm", error: "unavailable" }), false);
  assert.equal(engagement.looksTopical(q, null, { role: "none", error: "unavailable" }), false);
  assert.equal(
    engagement.looksTopical("give me a chocolate chip cookie recipe", null, { role: "main", error: "unavailable" }),
    false,
  );
});

test("looksLikeQuestion strips the mention and reads the first word or trailing mark", () => {
  assert.equal(engagement.looksLikeQuestion("<@U1> is there a deadline"), true);
  assert.equal(engagement.looksLikeQuestion("<@U1> ok"), false);
  assert.equal(engagement.looksLikeQuestion(""), false);
});
