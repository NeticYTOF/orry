const { test } = require("node:test");
const assert = require("node:assert/strict");
const { stripChannelMentions, stripSafetyPrefixes, stripThinkBlocks } =
  require("./textCleanup") as typeof import("./textCleanup");

test("stripChannelMentions returns an empty string for nothing", () => {
  assert.equal(stripChannelMentions(""), "");
  assert.equal(stripChannelMentions(null), "");
});

test("stripChannelMentions keeps a channel as a name instead of deleting the destination", () => {
  assert.equal(stripChannelMentions("<#C0ABC|general> take a look"), "#general take a look");
  assert.equal(stripChannelMentions("ask <#C0ABC> about it"), "ask the help channel about it");
  assert.equal(stripChannelMentions("Head to <#C0ABC> and ask there"), "Head to the help channel and ask there");
});

test("stripChannelMentions leaves a written #channel alone", () => {
  assert.equal(stripChannelMentions("see #loadout-help for that"), "see #loadout-help for that");
  assert.equal(stripChannelMentions("a bare # stays"), "a bare # stays");
});

test("stripChannelMentions collapses the gap a removed mention leaves and trims", () => {
  assert.equal(stripChannelMentions("  two   spaces  "), "two spaces");
});

test("stripThinkBlocks returns an empty string for nothing", () => {
  assert.equal(stripThinkBlocks(""), "");
  assert.equal(stripThinkBlocks(null), "");
});

test("stripThinkBlocks drops a closed reasoning block and keeps the text either side", () => {
  assert.equal(stripThinkBlocks("a<think>secret</think>b"), "ab");
  assert.equal(stripThinkBlocks("answer<thinking>hmm</thinking>"), "answer");
});

test("stripThinkBlocks drops an opening tag that never closes", () => {
  assert.equal(stripThinkBlocks("hello <THINK>unfinished"), "hello");
});

test("stripThinkBlocks drops everything before a closing tag the model echoed", () => {
  assert.equal(stripThinkBlocks("leaked reasoning</thought>the answer"), "the answer");
});

test("stripThinkBlocks leaves an answer with no tags untouched", () => {
  assert.equal(stripThinkBlocks("plain answer"), "plain answer");
});

test("stripSafetyPrefixes removes a leading safety verdict line", () => {
  assert.equal(stripSafetyPrefixes("Safety: low risk\nHere is the answer"), "Here is the answer");
  assert.equal(stripSafetyPrefixes("Content Filter: none\n\nBody text"), "Body text");
});

test("stripSafetyPrefixes removes stacked prefix lines in one pass", () => {
  assert.equal(
    stripSafetyPrefixes("User Safety: ok\nSafety Assessment: fine\nSafety Category: none\nThe real answer"),
    "The real answer",
  );
});

test("stripSafetyPrefixes leaves ordinary text and empty input alone", () => {
  assert.equal(stripSafetyPrefixes("Safety first, then speed"), "Safety first, then speed");
  assert.equal(stripSafetyPrefixes(""), "");
  assert.equal(stripSafetyPrefixes(null), "");
  assert.equal(stripSafetyPrefixes("  padded  "), "padded");
});

export {};
