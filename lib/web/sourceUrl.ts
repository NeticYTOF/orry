// One sanitiser for source URLs shown to people. Credentials, query and hash are
// stripped, and a value that is not a URL falls back to the bare string. Two
// copies of this drifted once; keep it in one place.
function publicSourceUrl(value: unknown): string | null {
  if (!value) return null;
  try {
    const url = new URL(String(value));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch (_) {
    return String(value).split(/[?#]/, 1)[0];
  }
}

module.exports = { publicSourceUrl };
