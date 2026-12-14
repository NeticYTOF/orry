const { test } = require("node:test");
const assert = require("node:assert/strict");
const { publicSourceUrl } = require("./sourceUrl") as { publicSourceUrl: (value: unknown) => string | null };

test("an empty source is null, not an empty string", () => {
  assert.equal(publicSourceUrl(null), null);
  assert.equal(publicSourceUrl(undefined), null);
  assert.equal(publicSourceUrl(""), null);
});

test("credentials, query and hash are stripped from a real URL", () => {
  assert.equal(publicSourceUrl("https://user:pw@example.com/page?token=abc#frag"), "https://example.com/page");
  assert.equal(publicSourceUrl("http://example.com:8080/x?y=1"), "http://example.com:8080/x");
});

test("a bare host keeps the trailing slash the URL parser adds", () => {
  assert.equal(publicSourceUrl("https://example.com"), "https://example.com/");
});

test("a value that is not a URL falls back to the string before any ? or #", () => {
  assert.equal(publicSourceUrl("example.com/x?y=1"), "example.com/x");
  assert.equal(publicSourceUrl("just-a-title#frag"), "just-a-title");
});

export {};
