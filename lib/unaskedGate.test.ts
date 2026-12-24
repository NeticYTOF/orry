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
}: Record<string, any>) {
  const saved = {
    programs: process.env.ORRY_PROGRAMS_JSON,
    complete: llm.complete,
    classify: intent.classifyIntent,
    evidence: knowledge.getEvidenceContext,
  };
  const posts: string[] = [];
  const prompts: string[] = [];
  process.env.ORRY_PROGRAMS_JSON = JSON.stringify([
    { id: "loadout", name: "Loadout", channels: ["C-main"], mainChannel: "C-main", requireGroundedAnswer: true },
  ]);
  programs.invalidate();
  intent.classifyIntent = async () => verdict;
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
      threadTs: `t-${Math.random()}`,
      userId: "U-asker",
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
  const review = (ok: boolean) => JSON.stringify({ askedAbout: "a", answerIsAbout: "b", problem: "p", ok });
  const run = (ok: boolean) =>
    ask({
      question: "who leads loadout these days?",
      reply: (operation: string) =>
        operation === "answer_review" ? review(ok) : operation === "answer_grounding" ? claims : written,
    });
  assert.match((await run(true)).posts.join(), /Jerry leads/, "the same answer goes out when the review passes");
  const failed = (await run(false)).posts;
  assert.equal(failed.length, 1);
  assert.doesNotMatch(failed[0], /Jerry/);
});

test("not knowing is not a veto: a Loadout question the docs miss still gets the honest line", async () => {
  const { posts } = await ask({ reply: DONT_KNOW });
  assert.equal(posts.length, 1);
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

export {};
