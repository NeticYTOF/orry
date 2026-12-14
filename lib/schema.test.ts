process.env.ORRY_DB_PATH = ":memory:";

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Database } = require("bun:sqlite");
const db = require("./db");
const { SCHEMA, MIGRATIONS, POST_MIGRATION_SCHEMA } = require("./schema") as typeof import("./schema");

const file = path.join(os.tmpdir(), `orry-schema-${process.pid}-${Date.now()}.sqlite`);

after(() => {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
});

function statements(sql: string) {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

function createdTables(sql: string) {
  const names = [];
  for (const statement of statements(sql)) {
    const match = statement.match(/^CREATE TABLE IF NOT EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)/i);
    if (match) names.push(match[1]);
  }
  return names;
}

test("nothing in the two schema blocks tries to create something twice", () => {
  // db.open runs both blocks on every boot, so a CREATE without IF NOT EXISTS turns
  // the second start into a crash rather than a no-op. The data statements (the
  // outbound_messages purge) are allowed and are safe to repeat.
  for (const [label, sql] of [
    ["SCHEMA", SCHEMA],
    ["POST_MIGRATION_SCHEMA", POST_MIGRATION_SCHEMA],
  ]) {
    for (const statement of statements(sql)) {
      if (/^CREATE\b/i.test(statement)) {
        assert.match(
          statement,
          /^CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS/i,
          `${label}: ${statement.slice(0, 60)}`,
        );
      } else {
        assert.match(statement, /^(?:UPDATE|DELETE|INSERT|ALTER)\b/i, `${label}: ${statement.slice(0, 60)}`);
      }
    }
  }
});

test("each migration names a table that exists by the time it runs", () => {
  const tables = new Set(createdTables(SCHEMA));
  for (const entry of MIGRATIONS) {
    assert.equal(entry.length, 3, `migration shape: ${JSON.stringify(entry)}`);
    const [table, , sql] = entry;
    if (sql.startsWith("CREATE TABLE")) {
      tables.add(table);
      continue;
    }
    assert.ok(tables.has(table), `migration targets a table SCHEMA never creates: ${table}`);
  }
});

test("opening the same database twice leaves the same schema", () => {
  const read = () => {
    const database = new Database(file);
    try {
      return database.query("SELECT type, name FROM sqlite_master ORDER BY type, name").all();
    } finally {
      database.close();
    }
  };
  db.ensureSchema(file);
  const first = read();
  db.ensureSchema(file);
  const second = read();
  assert.deepEqual(second, first);
  assert.ok(first.length > 0);
});

test("the tables and columns the app queries are there after a fresh open", () => {
  const database = new Database(file);
  after(() => database.close());
  const names = new Set(
    database
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row: { name: string }) => row.name),
  );
  for (const table of [
    "answered_messages",
    "thread_messages",
    "threads",
    "user_messages",
    "answer_cache",
    "doc_gaps",
    "metrics",
    "programs",
    "learned_facts",
    "tickets",
    "ticket_events",
    "ticket_notes",
    "ticket_metrics_migrations",
    "audit_events",
    "program_helpers",
    "outbound_messages",
    "answer_outcomes",
  ]) {
    assert.ok(names.has(table), `missing table: ${table}`);
  }
  const columns = new Set(
    database
      .query("PRAGMA table_info(tickets)")
      .all()
      .map((row: { name: string }) => row.name),
  );
  // Added by migrations rather than by SCHEMA, so this also proves the ALTERs ran.
  for (const column of ["program_id", "assignee_id", "last_human_reply_at", "text_redaction"]) {
    assert.ok(columns.has(column), `missing tickets.${column}`);
  }
});

export {};
