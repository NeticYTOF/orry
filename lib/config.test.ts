type TestAny = any;
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeBaseUrl,
  missingVars,
  isAdmin,
  config,
  nextHcaiApiKey,
  collectHcaiKeys,
  penalizeHcaiKey,
  nextGroqApiKey,
  collectGroqKeys,
  penalizeGroqKey,
  AI_GATEWAY_BASE_URL,
  HCAI_BASE_URL,
  GROQ_BASE_URL,
} = require("./config");

test("isAdmin denies everyone when no allowlist is configured", () => {
  const saved = config.slack.adminUserIds;
  config.slack.adminUserIds = [];
  try {
    assert.equal(isAdmin("U1"), false);
    assert.equal(isAdmin(undefined), false);
  } finally {
    config.slack.adminUserIds = saved;
  }
});

test("isAdmin allows only listed users", () => {
  const saved = config.slack.adminUserIds;
  config.slack.adminUserIds = ["U1", "U2"];
  try {
    assert.equal(isAdmin("U1"), true);
    assert.equal(isAdmin("U2"), true);
    assert.equal(isAdmin("U3"), false);
    assert.equal(isAdmin(""), false);
  } finally {
    config.slack.adminUserIds = saved;
  }
});

test("normalizeBaseUrl falls back when unset", () => {
  assert.equal(normalizeBaseUrl(undefined, AI_GATEWAY_BASE_URL), AI_GATEWAY_BASE_URL);
  assert.equal(normalizeBaseUrl("", AI_GATEWAY_BASE_URL), AI_GATEWAY_BASE_URL);
});

test("normalizeBaseUrl strips a trailing slash", () => {
  assert.equal(normalizeBaseUrl("https://example.com/v1/", AI_GATEWAY_BASE_URL), "https://example.com/v1");
});

test("normalizeBaseUrl tolerates a full chat/completions URL", () => {
  assert.equal(
    normalizeBaseUrl("https://ai-gateway.vercel.sh/v1/chat/completions", AI_GATEWAY_BASE_URL),
    "https://ai-gateway.vercel.sh/v1",
  );
});

test("missingVars reports every absent required var at once", () => {
  const saved = { ...process.env };
  delete process.env.VERCEL_AI_GATEWAY_KEY;
  delete process.env.SLACK_BOT_TOKEN;
  delete process.env.SLACK_APP_TOKEN;
  delete process.env.SLACK_HELP_CHANNEL;
  delete process.env.SLACK_FAQ_CHANNELS;

  try {
    const missing = missingVars({ needsSlack: true });
    assert.ok(missing.includes("VERCEL_AI_GATEWAY_KEY"));
    assert.ok(missing.includes("SLACK_BOT_TOKEN"));
    // SLACK_HELP_CHANNEL is optional: a program can run every channel in
    // normal mode instead of replying to every top-level message.
    assert.ok(!missing.includes("SLACK_HELP_CHANNEL"));
    assert.equal(missing.length, 4);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("config.answer has a real fallback, not null", () => {
  assert.notEqual(config.answer.fallback, null);
});

test("pingAnswer has a real fallback, not null", () => {
  assert.notEqual(config.pingAnswer.fallback, null);
});

test("collectHcaiKeys finds bare and numbered keys in order, filtering blanks", () => {
  const mockEnv = {
    HCAI_API_KEY_2: "hc-2",
    HCAI_API_KEY: "hc-1",
    HCAI_API_KEY_5: " hc-5 ",
    HCAI_API_KEY_3: "",
    VERCEL_AI_GATEWAY_KEY: "ignore",
  };
  const keys = collectHcaiKeys(mockEnv);
  assert.deepEqual(keys, ["hc-1", "hc-2", "hc-5"]);
});

test("nextHcaiApiKey round-robins independently of the Zen pool", () => {
  const savedHcai = config.hcaiApiKeys;
  config.hcaiApiKeys = ["hc-a", "hc-b"];
  try {
    const first = nextHcaiApiKey();
    const second = nextHcaiApiKey();
    assert.notEqual(first, second);
    assert.ok(["hc-a", "hc-b"].includes(first));
  } finally {
    config.hcaiApiKeys = savedHcai;
  }
});

test("penalizeHcaiKey skips a cooling key without touching the Zen pool's cooldown", () => {
  const savedHcai = config.hcaiApiKeys;
  config.hcaiApiKeys = ["hc-a", "hc-b"];
  try {
    penalizeHcaiKey("hc-a", 10000);
    assert.equal(nextHcaiApiKey(), "hc-b");
    assert.equal(nextHcaiApiKey(), "hc-b");
  } finally {
    config.hcaiApiKeys = savedHcai;
    penalizeHcaiKey("hc-a", 0);
  }
});

test("HCAI_BASE_URL is a distinct endpoint from the AI Gateway's", () => {
  assert.notEqual(HCAI_BASE_URL, AI_GATEWAY_BASE_URL);
  assert.equal(HCAI_BASE_URL, "https://ai.hackclub.com/proxy/v1");
});

test("collectGroqKeys finds bare and numbered keys in order, filtering blanks", () => {
  const mockEnv = {
    GROQ_API_KEY_2: "gsk-2",
    GROQ_API_KEY: "gsk-1",
    GROQ_API_KEY_5: " gsk-5 ",
    GROQ_API_KEY_3: "",
    VERCEL_AI_GATEWAY_KEY: "ignore",
  };
  const keys = collectGroqKeys(mockEnv);
  assert.deepEqual(keys, ["gsk-1", "gsk-2", "gsk-5"]);
});

test("nextGroqApiKey round-robins independently of the Zen pool", () => {
  const savedGroq = config.groqApiKeys;
  config.groqApiKeys = ["groq-a", "groq-b"];
  try {
    const first = nextGroqApiKey();
    const second = nextGroqApiKey();
    assert.notEqual(first, second);
    assert.ok(["groq-a", "groq-b"].includes(first));
  } finally {
    config.groqApiKeys = savedGroq;
  }
});

test("penalizeGroqKey skips a cooling key without touching other pools", () => {
  const savedGroq = config.groqApiKeys;
  config.groqApiKeys = ["groq-a", "groq-b"];
  try {
    penalizeGroqKey("groq-a", 10000);
    assert.equal(nextGroqApiKey(), "groq-b");
    assert.equal(nextGroqApiKey(), "groq-b");
  } finally {
    config.groqApiKeys = savedGroq;
    penalizeGroqKey("groq-a", 0);
  }
});

test("GROQ_BASE_URL is pointed at Groq OpenAI-compatible endpoint", () => {
  assert.equal(GROQ_BASE_URL, "https://api.groq.com/openai/v1");
});

test("missingVars ignores Slack vars when Slack is not needed", () => {
  const saved = { ...process.env };
  process.env.VERCEL_AI_GATEWAY_KEY = "test-key";
  delete process.env.SLACK_BOT_TOKEN;

  try {
    assert.deepEqual(missingVars({ needsSlack: false }), []);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("validate fails closed listing every missing var at once", () => {
  const saved = { ...process.env };
  delete process.env.VERCEL_AI_GATEWAY_KEY;
  delete process.env.SLACK_BOT_TOKEN;
  delete process.env.SLACK_APP_TOKEN;
  delete process.env.SLACK_HELP_CHANNEL;
  delete process.env.SLACK_FAQ_CHANNELS;
  const { validate } = require("./config");
  try {
    assert.throws(() => validate({ needsSlack: true }), /missing required environment variable/);
    assert.deepEqual(missingVars({ needsSlack: false }), ["VERCEL_AI_GATEWAY_KEY"]);
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("tier objects carry no secret strings — only thunks", () => {
  for (const tier of [config.answer, config.intent, config.vision, config.pingAnswer, config.helpAnswer]) {
    const blob = JSON.stringify(tier);
    assert.equal(/xoxb-/.test(blob), false, "slack token leaked into tier JSON");
    assert.equal(/sk-/.test(blob), false, "api key leaked into tier JSON");
  }
  assert.equal(typeof config.answer.apiKey, "function");
});

test("reportChannel defaults to null and never to a secret", () => {
  assert.ok(config.reportChannel === null || typeof config.reportChannel === "string");
  if (config.reportChannel) assert.equal(/xoxb-|sk-/.test(config.reportChannel), false);
});

test("refreshIntervalMin is a positive number", () => {
  assert.ok(Number.isFinite(config.refreshIntervalMin) && config.refreshIntervalMin > 0);
});
test("envText prefers ORRY over RIVET and reads per call", () => {
  const { envText } = require("./config");
  const savedOrry = process.env.ORRY_SAMPLE_FLAG;
  const savedRivet = process.env.RIVET_SAMPLE_FLAG;
  try {
    delete process.env.ORRY_SAMPLE_FLAG;
    process.env.RIVET_SAMPLE_FLAG = "rivet";
    assert.equal(envText("SAMPLE_FLAG"), "rivet");
    process.env.ORRY_SAMPLE_FLAG = "orry";
    assert.equal(envText("SAMPLE_FLAG"), "orry");
    assert.equal(envText("NOT_SET_ANYWHERE"), undefined);
  } finally {
    if (savedOrry === undefined) delete process.env.ORRY_SAMPLE_FLAG;
    else process.env.ORRY_SAMPLE_FLAG = savedOrry;
    if (savedRivet === undefined) delete process.env.RIVET_SAMPLE_FLAG;
    else process.env.RIVET_SAMPLE_FLAG = savedRivet;
  }
});

test("envOn treats only 1 as true", () => {
  const { envOn } = require("./config");
  const savedOrry = process.env.ORRY_SAMPLE_FLAG2;
  const savedRivet = process.env.RIVET_SAMPLE_FLAG2;
  try {
    const cases: Array<[string, boolean]> = [
      ["1", true],
      ["true", false],
      ["0", false],
      ["", false],
    ];
    for (const [value, expected] of cases) {
      process.env.ORRY_SAMPLE_FLAG2 = value;
      assert.equal(envOn("SAMPLE_FLAG2"), expected, `value ${JSON.stringify(value)}`);
    }
    delete process.env.ORRY_SAMPLE_FLAG2;
    process.env.RIVET_SAMPLE_FLAG2 = "1";
    assert.equal(envOn("SAMPLE_FLAG2"), true);
  } finally {
    if (savedOrry === undefined) delete process.env.ORRY_SAMPLE_FLAG2;
    else process.env.ORRY_SAMPLE_FLAG2 = savedOrry;
    if (savedRivet === undefined) delete process.env.RIVET_SAMPLE_FLAG2;
    else process.env.RIVET_SAMPLE_FLAG2 = savedRivet;
  }
});

export {};
