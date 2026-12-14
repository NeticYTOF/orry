const { messageOrValue } = require("./errors");
// Append-only audit
import db = require("./db");
import log = require("./log");

function packMetadata(metadata: unknown) {
  if (metadata === null || metadata === undefined) return null;
  if (typeof metadata === "string") return metadata;
  try {
    return JSON.stringify(metadata);
  } catch (_: unknown) {
    return null;
  }
}

function packEntityId(entityId: unknown) {
  if (entityId === null || entityId === undefined) return null;
  return String(entityId);
}

function record({
  programId = null,
  actorId = null,
  action,
  entityType = null,
  entityId = null,
  metadata = null,
}: Record<string, unknown>) {
  if (!action) return null;
  try {
    return db.recordAuditEvent({
      programId,
      actorId,
      action,
      entityType,
      entityId: packEntityId(entityId),
      metadata: packMetadata(metadata),
    });
  } catch (e: unknown) {
    log.warn("audit", `record failed (${action}): ${messageOrValue(e)}`);
    return null;
  }
}

export = { record };
