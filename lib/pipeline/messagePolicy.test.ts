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
    reason: "addressed_general",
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
    // Ambient is silence even when the classifier engages and names a support intent: nobody spoke
    // to Orry, so a program question in a busy channel is not its to answer.
    assert.equal(
      planEngagement({ role, settings, addressed: false, engagement: { engage: true, intent: "support_question" } })
        .proceed,
      false,
    );
  }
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

test("an ungrounded ambient program question in main stays quiet by default", () => {
  // Changed twice: this used to be "uncertain" (a public "not confirmed yet"
  // reply), then a :thinking_face: reaction. Orry adds no reactions now, so the
  // quiet outcome is all that is left, and the action name says so.
  const base = { settings, addressed: false, kind: "program", grounded: false, hasAnswer: true };
  assert.equal(finalAction({ ...base, role: "main" }), "silence_ambient");
  assert.equal(finalAction({ ...base, role: "help" }), "silence_ambient");
});

test("ambientUncertainReply chooses the quiet outcome (default) or a public reply", () => {
  const base = { addressed: false, kind: "program", grounded: false, hasAnswer: true, role: "main" };
  // "react" is the retired default: Orry adds no reactions, so it is quiet now.
  assert.equal(finalAction({ ...base, settings: { ...settings, ambientUncertainReply: "react" } }), "silence_ambient");
  assert.equal(finalAction({ ...base, settings: { ...settings, ambientUncertainReply: "silent" } }), "silence_ambient");
  // The setting used to allow a public "not confirmed yet" line for an ambient miss. Ambient is
  // silence now, so every value of it lands on silence_ambient.
  assert.equal(finalAction({ ...base, settings: { ...settings, ambientUncertainReply: "reply" } }), "silence_ambient");
  // Unknown or malformed values fall back to the quiet default, never to public text.
  assert.equal(finalAction({ ...base, settings: { ...settings, ambientUncertainReply: "loud" } }), "silence_ambient");
  assert.equal(finalAction({ ...base, settings: { ...settings, ambientUncertainReply: 3 } }), "silence_ambient");
});

test("the ambient setting does not change addressed decisions, and a help channel follows it like main", () => {
  const replyMode = { ...settings, ambientUncertainReply: "reply" };
  const silentMode = { ...settings, ambientUncertainReply: "silent" };
  const addressed = { addressed: true, kind: "program", grounded: false, hasAnswer: false, role: "main" };
  assert.equal(finalAction({ ...addressed, settings: silentMode }), "uncertain");
  assert.equal(finalAction({ ...addressed, settings: replyMode }), "uncertain");
  const help = { addressed: false, kind: "program", grounded: false, hasAnswer: true, role: "help" };
  assert.equal(finalAction({ ...help, settings: silentMode }), "silence_ambient");
  // Ambient in a help channel is silence too, whatever the setting says.
  assert.equal(finalAction({ ...help, settings: replyMode }), "silence_ambient");
});

test("an unaddressed unanswered help request answers exactly like main: quiet", () => {
  const base = { settings, addressed: false, kind: "program", grounded: false, hasAnswer: false };
  assert.equal(finalAction({ ...base, role: "help" }), "silence_ambient");
  assert.equal(finalAction({ ...base, role: "help" }), finalAction({ ...base, role: "main" }));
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
