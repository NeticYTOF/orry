type TestAny = any;
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { config } = require("./config") as TestAny;
const policy = require("./slackEventPolicy") as typeof import("./slackEventPolicy");

// The allow list is read from config on every call, so a test can swap it in and put it back.
function withStagingChannels(channels: string[] | null, run: () => void) {
  const slack = config.slack as TestAny;
  const original = slack.stagingOnlyChannels;
  slack.stagingOnlyChannels = channels;
  try {
    run();
  } finally {
    slack.stagingOnlyChannels = original;
  }
}

test("no staging allow list blocks nothing", () => {
  withStagingChannels(null, () => assert.equal(policy.stagingBlocked("C-anything"), false));
  withStagingChannels([], () => assert.equal(policy.stagingBlocked("C-anything"), false));
});

test("a staging allow list blocks every channel it does not name", () => {
  withStagingChannels(["C-staging"], () => {
    assert.equal(policy.stagingBlocked("C-staging"), false);
    assert.equal(policy.stagingBlocked("C-production"), true);
  });
});

test("the allow list matches channel ids exactly, not case-insensitively", () => {
  withStagingChannels(["C-STAGING"], () => {
    assert.equal(policy.stagingBlocked("c-staging"), true);
  });
});

export {};
