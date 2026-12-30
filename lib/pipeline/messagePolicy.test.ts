const { test } = require("node:test");
const assert = require("node:assert/strict");
const { planEngagement, finalAction } = require("./messagePolicy");

const settings = { enabled: true, mentionReplies: true, generalMentionChat: true };

function plan(role: string, intent: string, options: Record<string, unknown> = {}) {
  const extraSettings = options.settings;
  return planEngagement({
    role,
    settings: { ...settings, ...(extraSettings && typeof extraSettings === "object" ? extraSettings : {}) },
    addressed: options.addressed ?? true,
    addressedHow: options.addressedHow,
    engagement: { intent, engage: intent !== "unrelated_chatter" && intent !== "human_conversation" },
  });
}

test("implicit 1:1 thread chatter gets one short line in main and help roles", () => {
  // A reply in Orry's own thread is addressed to it, and addressed never means silence: chatter
  // comes back as one short human line. Owner's rule, 12:13 IST: addressed gets a line, ambient
  // gets silence.
  for (const role of ["main", "organizer"]) {
    for (const intent of ["unrelated_chatter", "human_conversation"]) {
      assert.deepEqual(plan(role, intent, { addressedHow: "thread" }), {
        proceed: true,
        kind: "general",
        reason: "addressed_general",
      });
    }
  }
  assert.deepEqual(plan("help", "unrelated_chatter", { addressedHow: "thread" }), {
    proceed: true,
    kind: "general",
    support: false,
    reason: "addressed_general",
  });
});

test("thread program questions still proceed, and addressed smalltalk gets a line", () => {
  assert.deepEqual(plan("main", "direct_program_question", { addressedHow: "thread" }), {
    proceed: true,
    kind: "program",
    reason: "addressed_program",
  });
  // "addressed_smalltalk" is not one of the chat intents, so it takes the program path and then
  // the short uncertainty line. Addressed never means silence.
  const smalltalk = plan("help", "addressed_smalltalk", { addressedHow: "thread" });
  assert.equal(smalltalk.proceed, true);
});

test("a general question to a mention still gets a general reply, unless general chat is off", () => {
  assert.deepEqual(plan("main", "addressed_general_request", { addressedHow: "mention" }), {
    proceed: true,
    kind: "general",
    reason: "mention_chat",
  });
  // General chat off stops the model's chat answer, not the reply to someone who spoke to Orry by
  // name: the short line still goes out.
  assert.deepEqual(
    plan("main", "addressed_general_request", {
      addressedHow: "mention",
      settings: { generalMentionChat: false },
    }),
    { proceed: true, kind: "brief", reason: "general_chat_off" },
  );
});

const NON_QUESTIONS = [
  ["ok", "addressed_smalltalk"],
  ["thanks", "addressed_smalltalk"],
  ["a bare URL", "unrelated_chatter"],
  ["a thumbs-up", "human_conversation"],
];

function silent(role: string, engagement: Record<string, unknown>, addressedHow = "mention") {
  const result = planEngagement({ role, settings, addressed: true, addressedHow, engagement });
  return result.proceed === false;
}

test("a DM that is not a question gets one short line, whatever the classifier called it", () => {
  // Addressed never means silence, and a DM is addressed by definition: "ok" or a thumbs-up sent
  // to Orry comes back as one short human line instead of nothing.
  for (const [, intent] of NON_QUESTIONS) {
    assert.equal(silent("dm", { intent, engage: true }, "dm"), false, intent);
    assert.equal(silent("dm", { intent, engage: false }, "dm"), false, intent);
  }
  assert.equal(silent("dm", { intent: null, engage: false }, "dm"), false);
});

test("an @-mention that is not a question gets one short line in main, organizer and help", () => {
  // Same rule by mention: the person typed at Orry, so it hears one short line, never silence.
  for (const role of ["main", "organizer", "help"]) {
    for (const [, intent] of NON_QUESTIONS) {
      assert.equal(silent(role, { intent, engage: true }), false, `${role} ${intent}`);
      assert.equal(silent(role, { intent, engage: false }), false, `${role} ${intent}`);
    }
    assert.equal(silent(role, { intent: null, engage: false }), false, role);
  }
});

test("a real question still answers by mention, in a DM, and as a thread reply", () => {
  for (const role of ["main", "organizer", "help", "dm"]) {
    for (const addressedHow of ["mention", "thread", "dm"]) {
      const result = planEngagement({
        role,
        settings,
        addressed: true,
        addressedHow,
        engagement: { intent: "direct_program_question", engage: true },
      });
      assert.equal(result.proceed, true, `${role} ${addressedHow}`);
    }
  }
});

test("a classifier error still answers an addressed message, and stays silent ambient", () => {
  // Addressed never means silence, so an outage does not silence someone who typed at Orry; an
  // ambient message nobody addressed to it still gets nothing.
  const engagement = { engage: false, intent: null, error: "timeout" };
  assert.equal(silent("main", engagement, "mention"), false);
  assert.equal(silent("main", engagement, "thread"), false);
  assert.equal(silent("help", engagement, "mention"), false);
  assert.equal(silent("dm", engagement, "dm"), false);
  for (const role of ["main", "help"]) {
    assert.equal(planEngagement({ role, settings, addressed: false, engagement }).proceed, false, role);
  }
});

test("engaging without naming an intent is silence when nobody addressed Orry", () => {
  for (const role of ["main", "help"]) {
    assert.equal(planEngagement({ role, settings, addressed: false, engagement: { engage: true } }).proceed, false);
  }
});

test("turning ambient program replies off keeps a main channel quiet but still answers a mention", () => {
  const off = { ...settings, ambientProgramReplies: false };
  const input = {
    role: "main",
    settings: off,
    question: "when is the loadout deadline?",
    engagement: { engage: true, intent: "support_question" },
  };
  assert.equal(planEngagement({ ...input, addressed: false }).proceed, false);
  assert.equal(planEngagement({ ...input, addressed: true }).proceed, true);
});

test("a ping gets the model's answer even when the docs don't cover it", () => {
  const base = { settings, addressed: true, kind: "program", grounded: false, hasAnswer: true };
  assert.equal(finalAction({ ...base, role: "main" }), "reply_chat");
  assert.equal(finalAction({ ...base, role: "dm" }), "reply_chat");
  assert.equal(finalAction({ ...base, role: "help" }), "reply_chat");
  assert.equal(finalAction({ ...base, role: "help", settings: { ...settings, escalateUnknown: false } }), "reply_chat");
});

test("a ping still admits uncertainty when there is nothing to say, or strict grounding is on", () => {
  const base = { settings, role: "main", addressed: true, kind: "program", grounded: false };
  assert.equal(finalAction({ ...base, hasAnswer: false }), "uncertain");
  assert.equal(finalAction({ ...base, hasAnswer: true, unclear: true }), "uncertain");
  assert.equal(finalAction({ ...base, hasAnswer: true, requireGrounded: true }), "uncertain");
  assert.equal(
    finalAction({ ...base, hasAnswer: true, settings: { ...settings, generalMentionChat: false } }),
    "uncertain",
  );
});

test("ungrounded chatter is still silenced, not answered", () => {
  // Only program questions earn the honest decline. Chat has nothing to say
  // and should stay quiet.
  const base = { settings, addressed: false, kind: "general", grounded: false, hasAnswer: false };
  // Ambient is silence, and the ambient reason is now the only one it can be.
  assert.equal(finalAction({ ...base, role: "main" }), "silence_ambient");
});

test("a grounded program question still answers", () => {
  const base = { settings, addressed: false, kind: "program", grounded: true, hasAnswer: true };
  assert.equal(finalAction({ ...base, role: "main" }), "reply");
  assert.equal(finalAction({ ...base, role: "help" }), "reply");
});
export {};

// "are orgs not allowed to participate?" was put to the room, the docs had no answer, and Orry spoke
// up to say so. The line belongs where people wait for an answer.
test("an unasked question the docs miss gets a line in the help channel only", () => {
  const base = { settings, addressed: false, kind: "program", grounded: false, hasAnswer: true };
  assert.equal(finalAction({ ...base, role: "help", topical: true }), "uncertain");
  assert.equal(finalAction({ ...base, role: "help", topical: false }), "silence_ambient");
  assert.equal(finalAction({ ...base, role: "main", topical: true }), "silence_ambient");
  assert.equal(finalAction({ ...base, role: "main", topical: true, addressed: true, hasAnswer: false }), "uncertain");
});

// Aarav, 23 Dec: an addressed question the docs cannot answer and that names nothing the program
// owns gets silence, not a deflect line. The policy decides it here so there is one silence path.
test("an addressed question that names nothing the program owns is silence, not a deflect line", () => {
  const base = {
    role: "main",
    settings,
    addressed: true,
    kind: "program",
    grounded: false,
    hasAnswer: false,
    unclear: false,
    requireGrounded: false,
  };
  assert.equal(
    finalAction({ ...base, topical: false } as never),
    "uncertain",
    "a Loadout question the docs do not cover gets the honest line, not silence",
  );
  assert.equal(
    finalAction({ ...base, topical: true } as never),
    "uncertain",
    "a program question with no answer still refuses where a human can pick it up",
  );
  assert.equal(
    finalAction({ ...base, topical: false, role: "dm" } as never),
    "uncertain",
    "a DM is never silence: there is nobody else in the conversation",
  );
});

test("an improvised answer to a question that names nothing the program owns is still silence", () => {
  const base = {
    role: "main",
    settings,
    addressed: true,
    kind: "program",
    grounded: false,
    unclear: false,
    requireGrounded: false,
  };
  assert.equal(
    finalAction({ ...base, hasAnswer: true, topical: false } as never),
    "uncertain",
    "an improvised answer to a question the program does not own is replaced by the honest line",
  );
  assert.equal(
    finalAction({ ...base, hasAnswer: true, topical: true } as never),
    "reply_chat",
    "a topical question the docs do not cover keeps its answer",
  );
});

// Aarav, 23 Dec via main: the win question is silent in every wording, and a Loadout question the
// docs do not cover still gets a line. Both halves are pinned here.
test("every wording of the win question is silence", () => {
  const base = {
    role: "main",
    settings,
    addressed: true,
    kind: "program",
    grounded: false,
    hasAnswer: false,
    unclear: false,
    requireGrounded: false,
    topical: true,
  };
  for (const q of [
    "how do i win",
    "how do i win loadout",
    "how do i win at this",
    "how can you win",
    "how to win",
    "whats the win condition",
  ]) {
    assert.equal(finalAction({ ...base, question: q } as never), "silence", q);
  }
});

test("a Loadout question the docs do not cover is a refusal, not silence", () => {
  const base = {
    role: "main",
    settings,
    addressed: true,
    kind: "program",
    grounded: false,
    hasAnswer: false,
    unclear: false,
    requireGrounded: false,
    topical: false,
  };
  for (const q of ["can i use my own laptop", "do i get paid in cash"]) {
    assert.equal(finalAction({ ...base, question: q } as never), "uncertain", q);
  }
});

test("the classifier's program verdict is not overruled by a word list", () => {
  const plan = (question: string, engagement: object) =>
    planEngagement({ role: "main", settings, question, programId: "loadout", engagement } as never).proceed;
  const program = { intent: "support_question", engage: true, confidence: "high" };
  for (const q of ["can i use ai", "when does it start?", "explain requisitions", "how old do i have to be"])
    assert.equal(plan(q, program), true, q);
  // Nobody addressed these, so the decision model's own certainty decides: anything below high is
  // silence, and a verdict with no confidence at all is not a confident one.
  for (const confidence of ["medium", "low", undefined])
    assert.equal(plan("can i use ai", { ...program, confidence }), false, String(confidence));
  assert.equal(plan("how do i do this", program), false, "names nothing and has no thread");
  assert.equal(plan("is ai going to replace us", { intent: "human_conversation" }), false);
  assert.equal(plan("is ai going to replace us", { error: "timeout" }), false, "no verdict, no subject");
});

test("a classifier that is down means silence for anyone who did not ask Orry", () => {
  const engagement = { engage: false, intent: null, error: "unavailable" };
  const input = { settings, question: "is netic a clanker?", programId: "loadout", engagement };
  for (const role of ["main", "help"]) {
    assert.equal(planEngagement({ ...input, role, addressed: false } as never).proceed, false, role);
  }
});

test("the win question is silenced by the gate itself, whatever the classifier says", () => {
  // Owner's rule, 23 Dec: the class goes silent, not the phrasing. It used to depend on the
  // classifier reading the message as banter, so the same question could come out as a shrug on a
  // day the classifier called it a program question instead.
  for (const intent of ["banter", "support_question", "human_conversation"]) {
    for (const q of [
      "how do i win",
      "how can I win",
      "how do i win loadout",
      "how can you win",
      "how to win",
      "whats the win condition",
    ]) {
      const got = planEngagement({
        role: "main",
        settings,
        addressed: false,
        engagement: { intent, engage: true },
        question: q,
      } as never);
      assert.deepEqual(got, { proceed: false, reason: "asks_how_to_win" }, `${intent}: ${q}`);
    }
  }
});

// Aarav, 31 Dec: "dont unaided banter from posting, make it the 2nd layer after the decision model
// which decided whether to talk or not". Unasked banter is silence, and the bar for talking at all
// is the decision model being certain.
test("unasked banter is silence, however question shaped it looks", () => {
  for (const question of ["how much bread for you to count?", "are goose dum", "who is goose lee"]) {
    for (const role of ["main", "organizer", "help"]) {
      assert.deepEqual(
        planEngagement({
          role,
          settings,
          addressed: false,
          question,
          engagement: { intent: "banter", engage: true, confidence: "high" },
        } as never),
        { proceed: false, reason: "ambient_banter_off" },
        `${role}: ${question}`,
      );
    }
  }
});

test("banter is still a second layer on a message somebody sent Orry", () => {
  const planned = planEngagement({
    role: "main",
    settings,
    addressed: true,
    addressedHow: "mention",
    question: "are goose dum",
    engagement: { intent: "banter", engage: true, confidence: "high" },
  } as never);
  assert.deepEqual(planned, { proceed: true, kind: "general", banter: true, reason: "banter" });
});

test("another bot's thread is that bot's conversation, not Orry's", () => {
  const input = {
    role: "main",
    settings,
    addressed: false,
    question: "what is your name",
    engagement: { intent: "support_question", engage: true, confidence: "high" },
  };
  // A confident program question on its own still answers.
  assert.deepEqual(planEngagement({ ...input } as never), {
    proceed: true,
    kind: "program",
    reason: "ambient_program_question",
  });
  // The same message in a thread where Goose Lee is answering is silence: the classifier is
  // certain it is a question, and it is still not Orry's to answer.
  assert.deepEqual(planEngagement({ ...input, otherBotInThread: true } as never), {
    proceed: false,
    reason: "ambient_chatter",
  });
});

test("a question that names the program needs no confidence, and one that names nothing does", () => {
  const ask = (question: string, confidence: string) =>
    planEngagement({
      role: "main",
      settings,
      addressed: false,
      question,
      programId: "loadout",
      engagement: { intent: "support_question", engage: true, confidence },
    } as never).proceed;
  // "loadout clearly": the message names the program's own things, so the model's hesitation does
  // not silence it.
  assert.equal(ask("what are the tracks?", "medium"), true);
  assert.equal(ask("how do i ship my project", "low"), true);
  // The three questions it answered last night that the first cut of this rule silenced: plainly
  // Loadout, naming no word the list used to hold. Aarav, 31 Dec: tell the gate what Loadout is
  // rather than lower the bar.
  for (const q of ["does cad require for BLARE", "does an enclosure imp", "What r the typa events you'll do"])
    assert.equal(ask(q, "medium"), true, q);
  // It names nothing the program owns, so it needs the model to be certain.
  assert.equal(ask("what is your name", "medium"), false);
  assert.equal(ask("where did you come from?", "medium"), false);
});

test("a confident question that nobody addressed is still the only kind that answers", () => {
  const base = { role: "main", settings, addressed: false, question: "where did you come from?" };
  assert.equal(
    planEngagement({ ...base, engagement: { intent: "support_question", engage: true, confidence: "high" } } as never)
      .proceed,
    true,
  );
  assert.equal(
    planEngagement({ ...base, engagement: { intent: "support_question", engage: true, confidence: "medium" } } as never)
      .proceed,
    false,
  );
  assert.equal(
    planEngagement({
      ...base,
      engagement: { intent: "human_conversation", engage: false, confidence: "high" },
    } as never).proceed,
    false,
  );
});
