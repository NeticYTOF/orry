process.env.ORRY_DB_PATH = ":memory:";

const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const programs = require("./programs");
const { config } = require("./config");
const channelPolicy = require("./channelPolicy");

db.open(":memory:");

let seq = 0;
function program(extra: Record<string, unknown> = {}) {
  seq += 1;
  const id = `pol-${seq}`;
  const main = `C-${id}-main`;
  const help = `C-${id}-help`;
  db.saveProgram({
    id,
    name: id.toUpperCase(),
    channels: [main],
    helpChannel: help,
    ...extra,
  });
  programs.invalidate();
  return { id, main, help };
}

beforeEach(() => {
  const savedFaq = config.slack.faqChannels;
  const savedHelp = config.slack.helpChannel;
  config.slack.faqChannels = [];
  config.slack.helpChannel = null;
  return () => {
    config.slack.faqChannels = savedFaq;
    config.slack.helpChannel = savedHelp;
  };
});

test("a channel that is both listed and the help channel resolves as help, not main", () => {
  seq += 1;
  const id = `pol-${seq}`;
  const shared = `C-${id}-shared`;
  db.saveProgram({ id, name: id.toUpperCase(), channels: [shared], helpChannel: shared });
  programs.invalidate();

  assert.equal(channelPolicy.resolve(shared).role, "help");
});

test("a claimed organizer room wins over the same channel being listed", () => {
  const { id, main } = program();
  db.claimProgramChannel({ workspaceId: "default", channelId: main, programId: id, kind: "organizer" });
  programs.invalidate();

  assert.equal(channelPolicy.resolve(main).role, "organizer");
});

test("help wins over organizer when one channel is claimed both ways", () => {
  const { id, help } = program();
  db.claimProgramChannel({ workspaceId: "default", channelId: help, programId: id, kind: "organizer" });
  programs.invalidate();

  assert.equal(channelPolicy.resolve(help).role, "help");
});

test("an organizer room turns ambient replies, tickets and escalation off", () => {
  const { id, main } = program();
  db.claimProgramChannel({ workspaceId: "default", channelId: main, programId: id, kind: "organizer" });
  programs.invalidate();

  const { settings } = channelPolicy.resolve(main);
  assert.equal(settings.ambientProgramReplies, false);
  assert.equal(settings.ticketsEnabled, false);
  assert.equal(settings.helperEscalationEnabled, false);
});

test("a direct message is a DM even when its id is a configured channel", () => {
  const { main } = program();
  const resolved = channelPolicy.resolve(main, null, { isDm: true });

  assert.equal(resolved.role, "dm");
  assert.equal(resolved.settings, null, "a DM has no channel behavior settings");
});

test("a channel no program claims belongs to nobody", () => {
  program();
  const resolved = channelPolicy.resolve("C-nobody-here");

  assert.equal(resolved.role, "none");
  assert.equal(resolved.settings, null);
});

test("a paused program resolves read-only settings in its own channels", () => {
  const { help } = program({ status: "paused" });
  const resolved = channelPolicy.resolve(help);

  assert.equal(resolved.role, "help");
  assert.equal(resolved.status, "paused");
  assert.equal(resolved.settings.enabled, false);
});

test("legacy FAQ channels still resolve as main", () => {
  const legacy = "C-legacy-faq";
  config.slack.faqChannels = [legacy];
  program();

  const resolved = channelPolicy.resolve(legacy);
  assert.equal(resolved.role, "main");
});

test("a muted posture is read as paused", () => {
  const { main } = program({ posture: "muted" });
  const resolved = channelPolicy.resolve(main);

  assert.equal(resolved.status, "paused");
  assert.equal(resolved.settings.enabled, false);
});

export {};
