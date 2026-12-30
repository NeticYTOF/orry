// Speaking unasked takes two yeses: the classifier's, then the answer model's. Only the model's text
// is faked here; the prompt, the parser, the retry and the reply policy are the real ones.
process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const llm = require("./llm");
const intent = require("./intent");
const knowledge = require("./knowledge");
const programs = require("./programs");
const respond = require("./respond");

db.open(":memory:");

const NOT_OURS = "SOURCE: NONE\nANSWER: NOT_OURS";
const DONT_KNOW = "SOURCE: NONE\nANSWER: UNCLEAR\nUNCERTAINTY: Sorry, I can't confirm whether orgs can take part.";
const QUESTION = "are orgs not allowed to participate?";

async function ask({
  reply,
  question = QUESTION,
  verdict = intent.HELP_NEEDED,
  addressed = false,
  replies,
}: Record<string, any>) {
  const saved = {
    programs: process.env.ORRY_PROGRAMS_JSON,
    complete: llm.complete,
    classify: intent.classifyIntent,
    evidence: knowledge.getEvidenceContext,
  };
  let threadId = "";
  const posts: string[] = [];
  const prompts: string[] = [];
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "loadout", name: "Loadout", channels: ["C-main"], mainChannel: "C-main", requireGroundedAnswer: true },
  ]);
  programs.invalidate();
  // The real classifier answers with a structured verdict and a confidence, and an unaddressed
  // message only answers at high confidence. A bare string would test the new silence path instead
  // of the layer this file is about.
  intent.classifyIntent = async () =>
    typeof verdict === "string"
      ? {
          verdict,
          confidence: "high",
          addressedToOrry: Boolean(addressed),
          directedAtHuman: false,
          recentOrryParticipation: false,
          programRelevance: "relevant",
        }
      : verdict;
  knowledge.getEvidenceContext = () => ({
    context: "",
    weakMatch: false,
    passages: [
      {
        id: "p1",
        programId: "loadout",
        kind: "source",
        source: "Loadout site",
        heading: "Team",
        text: "Jerry leads. Fazin, Netic and Kernel are co-organizers.",
      },
    ],
  });
  llm.complete = async (request: any) => {
    const operation = request.telemetry?.operation;
    if (operation === "retrieval_query") return { text: "{}", finishReason: "stop" };
    prompts.push(request.messages.map((m: any) => m.content).join("\n"));
    return { text: typeof reply === "function" ? reply(operation) : reply, finishReason: "stop" };
  };
  const post = async ({ text }: { text?: string }) => {
    posts.push(text || "");
    return { ts: `m-${posts.length}` };
  };
  try {
    await respond.respond({
      client: { chat: { postMessage: post, update: post, delete: async () => ({}) } },
      channel: "C-main",
      // `replies` is a Slack thread that already exists, the question being its next message.
      ...(replies
        ? {
            threadTs: (threadId = `t-${Math.random()}`),
            messageTs: `${threadId}-q`,
            seedClient: { conversations: { replies: async () => ({ messages: replies }) } },
          }
        : { threadTs: `t-${Math.random()}` }),
      // A fresh asker each time, or the rate limit silences later cases and they pass for nothing.
      userId: `U-${Math.random()}`,
      question,
      mode: addressed ? respond.ALWAYS : respond.HELP_ONLY,
      addressed,
    });
  } finally {
    if (saved.programs === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved.programs;
    programs.invalidate();
    llm.complete = saved.complete;
    intent.classifyIntent = saved.classify;
    knowledge.getEvidenceContext = saved.evidence;
  }
  return { posts, prompts };
}

test("the answer model can veto a message the classifier let through, and the veto is final", async () => {
  const { posts, prompts } = await ask({ reply: NOT_OURS });
  assert.deepEqual(posts, [], "nothing is posted, not even the honest line");
  assert.equal(prompts.length, 1, "no fallback or retry argues the model out of it");
});

test("a true answer about the wrong thing is caught by the last review", async () => {
  const written = "SOURCE: Team\nANSWER: Jerry leads. [E1]\nUNRESOLVED: NONE";
  const claims = JSON.stringify({
    verdict: "supported",
    claims: [{ claim: "Jerry leads.", supported: true, evidenceIds: ["p1"] }],
    coverage: true,
  });
  // One verdict per attempt, in order.
  const run = (...verdicts: boolean[]) =>
    ask({
      question: "who leads loadout these days?",
      reply: (operation: string) =>
        operation === "answer_review"
          ? JSON.stringify({ askedAbout: "the lead", answerIsAbout: "b", problem: "p", ok: verdicts.shift() })
          : operation === "answer_grounding"
            ? claims
            : written,
    });
  assert.match((await run(true)).posts.join(), /Jerry leads/, "the same answer goes out when the review passes");
  const corrected = await run(false, true);
  assert.match(corrected.posts.join(), /Jerry leads/, "a second attempt that passes goes out");
  assert.ok(
    corrected.prompts.some((prompt) => /turned down in review[^\n]*the lead/.test(prompt)),
    "the second attempt is told what was really asked",
  );
  assert.deepEqual((await run(false, false)).posts, [], "two failures and nothing is posted");
});

test("not knowing is said only to someone who asked Orry", async () => {
  assert.deepEqual((await ask({ reply: DONT_KNOW })).posts, []);
  assert.ok((await ask({ reply: DONT_KNOW, addressed: true })).posts.length > 0);
});

test("the classifier is told what the docs are about", async () => {
  const sources = [{ name: "Docs", type: "text", content: "## Goose Lee, the duck (https://x.test/#goose)\nA duck." }];
  const saved = process.env.ORRY_PROGRAMS_JSON;
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([{ id: "topical", name: "Topical", channels: ["C-t"], sources }]);
  programs.invalidate();
  knowledge.invalidate();
  try {
    await knowledge.refreshCorpus();
    const topics = knowledge.topics("topical");
    assert.match(topics, /Goose Lee, the duck/);
    assert.doesNotMatch(topics, /https?:/);
  } finally {
    if (saved === undefined) delete process.env.ORRY_PROGRAMS_JSON;
    else process.env.ORRY_PROGRAMS_JSON = saved;
    programs.invalidate();
    knowledge.invalidate();
  }
});

test("the answer model is not consulted when the classifier says no", async () => {
  const { posts, prompts } = await ask({ reply: DONT_KNOW, verdict: intent.OFF_TOPIC });
  assert.deepEqual(posts, []);
  assert.equal(prompts.length, 0);
});

test("someone who addresses Orry is never vetoed", async () => {
  const { posts, prompts } = await ask({ reply: NOT_OURS, addressed: true });
  assert.ok(posts.length > 0, "a ping always hears something");
  assert.ok(
    prompts.every((prompt) => !prompt.includes("SHOULD YOU SPEAK AT ALL")),
    "the choice is not even offered",
  );
});

const JOKE = "a duck called goose. i rest my case.";
const banter = (reply: string, extra: Record<string, any> = {}) =>
  ask({ question: "are goose dum", verdict: intent.BANTER, reply, ...extra });

test("an unasked joke about Goose is silence", async () => {
  // Aarav, 31 Dec: unaided banter does not post. A joke nobody aimed at Orry gets nothing, however
  // much it is about him or Goose Lee, and the model is not even asked.
  const { posts, prompts } = await banter(JOKE);
  assert.deepEqual(posts, []);
  assert.equal(prompts.length, 0);
});

test("a joke aimed at Orry still gets a joke, not a trip through the docs", async () => {
  const { posts, prompts } = await banter(JOKE, { addressed: true });
  assert.match(posts.join(), /i rest my case/);
  assert.equal(prompts.length, 1, "no answer, fact check or review call");
});

test("a real question mistaken for a joke still gets its answer", async () => {
  const written = "SOURCE: Team\nANSWER: Jerry leads. [E1]\nUNRESOLVED: NONE";
  const { posts } = await ask({
    question: "lol who leads loadout these days?",
    verdict: intent.BANTER,
    addressed: true,
    reply: (operation: string) =>
      operation === "banter"
        ? "REAL_QUESTION"
        : operation === "answer_review"
          ? JSON.stringify({ askedAbout: "the lead", answerIsAbout: "the lead", problem: "none", ok: true })
          : operation === "answer_grounding"
            ? JSON.stringify({
                verdict: "supported",
                claims: [{ claim: "Jerry leads.", supported: true, evidenceIds: ["p1"] }],
                coverage: true,
              })
            : written,
  });
  assert.match(posts.join(), /Jerry leads/);
});

test("a joke that states a program number never goes out", async () => {
  const invented = "easy, you get 50 ore an hour";
  assert.deepEqual((await banter(invented)).posts, []);
  const tagged = (await banter(invented, { addressed: true })).posts;
  assert.equal(tagged.length, 1, "someone who tagged him still hears something");
  assert.doesNotMatch(tagged[0], /50/);
});

test("an untagged remark about Goose is left alone", async () => {
  assert.deepEqual((await banter(JOKE, { question: "goose lee is trash lol" })).posts, []);
  assert.equal((await banter(JOKE, { question: "goose lee is trash lol", addressed: true })).posts.length, 1);
});

test("a veto on one part of an unasked message holds for the whole message", async () => {
  const written = "SOURCE: Team\nANSWER: Jerry leads. [E1]\nUNRESOLVED: NONE";
  const answers = [written, NOT_OURS];
  const claims = JSON.stringify({
    verdict: "supported",
    claims: [{ claim: "Jerry leads.", supported: true, evidenceIds: ["p1"] }],
    coverage: true,
  });
  const { posts } = await ask({
    question: "who leads loadout these days? and what is quality btw?",
    reply: (operation: string) =>
      operation === "answer_review"
        ? JSON.stringify({ askedAbout: "a", answerIsAbout: "a", problem: "none", ok: true })
        : operation === "answer_grounding"
          ? claims
          : answers.shift() || NOT_OURS,
  });
  assert.deepEqual(posts, []);
});

export {};
