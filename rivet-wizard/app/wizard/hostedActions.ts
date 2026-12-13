"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import * as rivetCore from "@/lib/rivetCore";
import * as sessionApi from "@/lib/session";
import { getSession, ownsIdentifier } from "@/lib/session";
import { creatorEligible, insertHostedProgram, claimHostedChannels, validateOrDeriveSlug, findChannelConflicts } from "@/lib/programClaim";
import { sourceUrlProblem } from "@/lib/sourceUrls";
import { getHostedProgram, listHostedChannels, updateHostedProgram, markSyncState, logHostedAudit, addHostedHelper, setHelperVisibility as setHelperVisibilityRow, upsertWizardPerson, setWizardSuperadmin, setHostedHelperRole, revokeHostedHelper, isWizardSuperadmin, revokeWizardSuperadmin } from "@/lib/hostedPrograms";
import { relationshipFor, linkedSlackSession, requireWizardSuperadmin, loadProgramContext } from "@/lib/programAccess";
import { query } from "@/lib/db";
const syncProgramToCore = rivetCore.syncProgramToCore ?? (async () => ({ ok: true }));
const coreTicketAction = rivetCore.coreTicketAction;
const coreTicketReply = rivetCore.coreTicketReply;
const coreTicketNote = rivetCore.coreTicketNote;
const coreCopilot = rivetCore.coreCopilot;
const coreChannelMembership = rivetCore.coreChannelMembership ?? (async () => ({ ok: false, hasAccess: false }));
const coreConfigured = rivetCore.coreConfigured ?? (() => false);
const coreHelpersSync = rivetCore.coreHelpersSync ?? (async () => ({ ok: true }));
const coreHelpers = rivetCore.coreHelpers;
const coreRoutingExpertise = rivetCore.coreRoutingExpertise ?? (async () => ({ ok: true }));
const coreKnowledgePropose = rivetCore.coreKnowledgePropose;
const coreKnowledgeReview = rivetCore.coreKnowledgeReview;
const coreFaqPropose = rivetCore.coreFaqPropose;
const coreMacroSave = rivetCore.coreMacroSave;
const coreMacroDelete = rivetCore.coreMacroDelete;
const coreMacroSend = rivetCore.coreMacroSend;
const coreIncidentDetect = rivetCore.coreIncidentDetect;
const coreIncidentAction = rivetCore.coreIncidentAction;
const coreIncidentNotify = rivetCore.coreIncidentNotify;
const coreRadarEvaluate = rivetCore.coreRadarEvaluate;
const coreRadarAction = rivetCore.coreRadarAction;
const coreRetentionPolicy = rivetCore.coreRetentionPolicy;
const coreRetentionSweep = rivetCore.coreRetentionSweep;
const coreTestQuestion = rivetCore.coreTestQuestion ?? (async () => ({}));
import { HELPER_TAGS } from "@/lib/onboardingDraft";
import { validateActivationGuards, isValidSlackChannelId } from "@/lib/activationGuards";
import { BEHAVIOR_FIELDS, behaviorFlag, effectiveBehavior } from "@/lib/types";
import type { ActionState, ProgramBehavior, RuntimeStatus } from "@/lib/types";
import type { DocSource } from "@/lib/types";

const CENTRAL_WORKSPACE = (process.env.RIVET_WORKSPACE_ID || "default").trim() || "default";

// Creating a hosted program is invite-only (creatorEligible). Managing one you
// already own is NOT — ownership of this specific program is the authorization,
// so an owner who predates the creator allowlist can still change their
// settings. Only the creation actions call this.
async function requireHostedSession() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (!creatorEligible(session)) throw new Error("This account is not eligible to create hosted programs.");
  return session;
}

// A hosted program must be manageable by its owner. Organizer/helper reads of
// other programs' tickets are enforced per-action below via Core membership.
async function requireProgramOwner(programId: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const program = await getHostedProgram(programId);
  if (!program) throw new Error("Program not found");
  if (!ownsIdentifier(program.owner_hca_id, session)) throw new Error("Only the program owner can change these settings.");
  return { session, program };
}

// Owner or an active organizer (the "admin" relationship) — used for the
// smaller set of actions that don't need to be owner-exclusive, like
// choosing what shows on the public roster. Still server-authorized on
// every call, not just gated by what the page happens to render.
async function requireProgramOwnerOrAdmin(programId: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const program = await getHostedProgram(programId);
  if (!program) throw new Error("Program not found");
  const relationship = await relationshipFor(program, session);
  if (relationship !== "owner" && relationship !== "admin" && !(await isWizardSuperadmin(session.hcaId)) && !(await isWizardSuperadmin(session.email))) {
    throw new Error("Only the program owner or an admin can change this.");
  }
  return { session, program, relationship };
}

function parseSources(formData: FormData): { sources: DocSource[]; error: string | null } {
  const types = formData.getAll("sourceType").map(String);
  const urls = formData.getAll("sourceUrl").map(String);
  const labels = formData.getAll("sourceLabel").map(String);
  const contents = formData.getAll("sourceContent").map(String);
  const jsonContents = formData.getAll("sourceContentJson").map(String);
  const publicValues = formData.getAll("sourcePublic").map(String);
  const siteUrls = formData.getAll("sourceSiteUrl").map(String);
  const rowCount = Math.max(urls.length, types.length, contents.length, jsonContents.length);
  if (rowCount > 20) return { sources: [], error: "Add no more than 20 sources at a time." };
  const sources: DocSource[] = [];
  let totalContentLength = 0;
  for (let i = 0; i < rowCount; i++) {
    const url = (urls[i] || "").trim();
    const rawContent = (contents[i] || "").trim();
    const jsonContent = (jsonContents[i] || "").trim();
    const type = (types[i] || "").trim() as DocSource["type"];
    if (!url && !rawContent && !jsonContent) continue;
    if (!["url", "json-faq", "gdoc", "github-dir", "text"].includes(type)) {
      return { sources: [], error: `Source row ${i + 1} has an unknown type.` };
    }
    let content: unknown = rawContent || undefined;
    if (jsonContent) {
      try {
        content = JSON.parse(jsonContent) as unknown;
      } catch {
        return { sources: [], error: `Source row ${i + 1} has invalid structured content.` };
      }
    }
    const hasContent = content !== undefined && content !== "";
    if (type === "text" && !hasContent) {
      return { sources: [], error: `Source row ${i + 1} is missing its text content.` };
    }
    if (type !== "text" && type !== "json-faq" && !url) {
      return { sources: [], error: `Source row ${i + 1} is missing its URL.` };
    }
    const sourceUrl = type === "text" ? undefined : url || undefined;
    const sourceContent = type === "text" || (type === "json-faq" && !sourceUrl) ? content : undefined;
    if (sourceUrl) {
      const problem = sourceUrlProblem(sourceUrl);
      if (problem) return { sources: [], error: `Row ${i + 1}: ${problem}` };
    }
    totalContentLength += rawContent.length + jsonContent.length;
    if (totalContentLength > 300_000) return { sources: [], error: "Combined source content is too large." };
    const label = (labels[i] || "").trim() || `Source ${i + 1}`;
    sources.push({
      type,
      url: sourceUrl,
      content: sourceContent,
      name: label,
      label,
      public: publicValues[i] === "true" || undefined,
      siteUrl: (siteUrls[i] || "").trim() || undefined,
    });
  }
  return { sources, error: null };
}

// Unchecked boxes submit only the hidden "off" value; checked boxes submit
// ["off", "on"]. Reading getAll means unchecking genuinely turns a flag off.
function flagOn(formData: FormData, name: string, fallback: boolean): boolean {
  const values = formData.getAll(name).map(String);
  if (values.length === 0) return fallback;
  return values.includes("on");
}

function parseBehaviorForm(formData: FormData, stored: ProgramBehavior | null | undefined): ProgramBehavior {
  const fallback = effectiveBehavior(stored);
  const behavior: ProgramBehavior = { main: {}, help: {} };
  for (const field of BEHAVIOR_FIELDS) {
    const raw = formData.get(`behavior.${field.section}.${field.key}`);
    const value = raw === "on" ? true : raw === "off" ? false : behaviorFlag(fallback[field.section], field.key);
    (behavior[field.section] as Record<string, boolean>)[field.key] = value;
  }
  return behavior;
}

// One atomic Activate: program row → channel claims → config → Core sync.
// No Slack app, no tokens, no Railway, no AI keys. Double-submit collapses
// onto the existing row via the live-slug unique index.
export async function activateHostedProgram(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session: Awaited<ReturnType<typeof requireHostedSession>>;
  try {
    session = await requireHostedSession();
  } catch (err) {
    if (err instanceof Error && err.message === "Unauthorized") {
      return { error: "Your session expired. Sign in again — your setup is saved on this device." };
    }
    throw err;
  }
  if (session.hcaId === "dev-local" && sessionApi.isLocalDemoEnabled?.()) {
    return { error: "Demo mode is preview-only. Start a real setup to activate a program." };
  }

  const programName = String(formData.get("programName") ?? "").trim();
  const programSlug = String(formData.get("programSlug") ?? "").trim();
  const programDescription = String(formData.get("programDescription") ?? "").trim();
  const supportName = String(formData.get("supportName") ?? "").trim();
  const iconUrl = String(formData.get("iconUrl") ?? "").trim();

  const helpChannelId = String(formData.get("helpChannelId") ?? formData.get("helpChannelIdRaw") ?? "").trim();
  const organizerChannelId = String(formData.get("organizerChannelId") ?? formData.get("organizerChannelIdRaw") ?? "").trim();
  const rawExtra = formData.getAll("extraChannelId").map(String);
  const extraChannelIds: string[] = [];
  for (const item of rawExtra) {
    for (const part of item.split(/[\r\n,]+/)) {
      const t = part.trim();
      if (t) extraChannelIds.push(t);
    }
  }

  const allowPublicOrganizer = flagOn(formData, "allowPublicOrganizer", false);
  const aiAnswers = flagOn(formData, "aiAnswers", true);
  const ticketsEnabled = flagOn(formData, "ticketsEnabled", true);
  const autoEscalate = flagOn(formData, "autoEscalate", true);
  const autoAssign = flagOn(formData, "autoAssign", false);
  const posture = (String(formData.get("posture") ?? "active") || "active") as "active" | "passive" | "muted";
  const scope = (String(formData.get("scope") ?? "program") || "program") as "any" | "program";

  const rawHelpers = String(formData.get("initialHelperIds") ?? "");
  const helperIds = rawHelpers
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter((s) => /^[UW][A-Z0-9]{8,14}$/.test(s));

  const parsed = parseSources(formData);
  if (parsed.error) return { error: parsed.error };
  const sources = parsed.sources;

  // HARD ACTIVATION GUARDS
  const guard = await validateActivationGuards({
    workspaceId: CENTRAL_WORKSPACE,
    expectedWorkspaceId: CENTRAL_WORKSPACE,
    programName,
    programSlug: programSlug || null,
    programDescription: programDescription || null,
    helpChannelId,
    organizerChannelId,
    extraChannelIds,
    supportName: supportName || null,
    iconUrl: iconUrl || null,
    sources,
    allowPublicOrganizer,
    checkDbConflicts: true,
    membershipChecker: coreConfigured() ? coreChannelMembership : undefined,
  });

  if (!guard.ok) {
    return { error: guard.error ?? "Activation guard failed." };
  }

  const slug = guard.validatedSlug!;
  const channels = guard.channels!;

  let program;
  try {
    program = await insertHostedProgram({
      id: slug,
      workspaceId: CENTRAL_WORKSPACE,
      programName,
      programDescription: programDescription || null,
      ownerHcaId: session.hcaId,
      ownerSlackId: session.slackId,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not create the program." };
  }

  const claim = await claimHostedChannels({
    workspaceId: CENTRAL_WORKSPACE,
    programId: slug,
    channels,
    claimedByHcaId: session.hcaId,
  });
  if (!claim.ok) {
    await query(`delete from hosted_programs where id = $1 and workspace_id = $2`, [slug, CENTRAL_WORKSPACE]);
    return { error: `Channel <#${claim.conflictChannel}> is already owned by another program. Pick a different channel and activate again.` };
  }

  const patched = await updateHostedProgram(slug, {
    support_name: supportName || `${programName} Help`,
    icon_url: iconUrl || null,
    program_description: programDescription || null,
    ai_answers: aiAnswers,
    tickets_enabled: ticketsEnabled,
    auto_escalate: autoEscalate,
    posture: ["active", "passive", "muted"].includes(posture) ? posture : "active",
    scope: scope === "any" ? "any" : "program",
    sources,
    settings: {
      ...(programDescription ? { description: programDescription } : {}),
      autoAssign,
    },
  });

  // Helpers bootstrapping: creator as owner/organizer, initial helpers as helpers
  if (session.slackId) {
    await addHostedHelper({
      programId: slug,
      slackUserId: session.slackId,
      role: "owner",
      helperSource: "creator",
    }).catch(() => null);
  }
  for (const hId of helperIds) {
    await addHostedHelper({
      programId: slug,
      slackUserId: hId,
      role: "helper",
      helperSource: "manual",
    }).catch(() => null);
  }

  const allHelperMembers = [
    ...(session.slackId ? [session.slackId] : []),
    ...helperIds,
  ];
  if (allHelperMembers.length > 0) {
    await coreHelpersSync(slug, {
      actorId: session.slackId || allHelperMembers[0],
      members: allHelperMembers,
      source: "manual",
    }).catch(() => null);
  }

  // Expertise picked during onboarding ("U123:Hardware,Grants"). Best-effort
  // like the helper sync above; it can be edited from the Helpers page later.
  for (const row of formData.getAll("helperTags").map(String)) {
    const [userId, rawTags = ""] = row.split(":");
    const tags = rawTags.split(",").filter((tag) => (HELPER_TAGS as readonly string[]).includes(tag));
    if (!allHelperMembers.includes(userId) || tags.length === 0) continue;
    await coreRoutingExpertise(slug, { actorId: session.slackId || userId, userId, tags }).catch(() => null);
  }

  await logHostedAudit({
    programId: slug,
    actorHcaId: session.hcaId,
    actorSlackId: session.slackId,
    action: "program.activated",
    entityType: "program",
    entityId: slug,
    metadata: {
      channels: channels.map((c) => c.id),
      hasIcon: Boolean(iconUrl),
      sourcesCount: sources.length,
      helpersCount: allHelperMembers.length,
    },
  });

  // Best-effort sync to Core
  const sync = await syncProgramToCore(slug, {
    name: patched.program_name,
    description: programDescription || null,
    workspaceId: CENTRAL_WORKSPACE,
    supportName: patched.support_name,
    iconUrl: patched.icon_url,
    helpChannel: helpChannelId,
    channels: channels.map((c) => c.id),
    posture: patched.posture,
    scope: patched.scope,
    aiAnswers,
    ticketsEnabled,
    autoEscalate,
    autoAssign,
    sources,
    claimedBy: session.slackId,
    workspace_id: CENTRAL_WORKSPACE,
    programChannels: channels,
  });
  await markSyncState(slug, sync, patched.core_synced_at);

  redirect(`/programs/${slug}`);
  return { error: null };
}

// Onboarding's Helpers step: resolve Slack IDs to display names/avatars via
// Core's cached identity lookup. Display identity only, never email.
export async function lookupSlackPeople(ids: string[]): Promise<{
  ok: boolean;
  reason?: "offline" | "failed";
  people: Record<string, { name: string; handle: string | null; avatarUrl: string | null } | null>;
}> {
  await requireHostedSession();
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((id) => /^[UW][A-Z0-9]{8,14}$/.test(id)))].slice(0, 20);
  if (wanted.length === 0) return { ok: true, people: {} };
  if (!coreConfigured()) return { ok: false, reason: "offline", people: {} };
  try {
    const profiles = await rivetCore.coreUserInfoBatch(wanted);
    const people = Object.fromEntries(wanted.map((id) => {
      const p = profiles[id];
      return [id, p ? { name: p.displayName || p.realName || p.username || id, handle: p.username, avatarUrl: p.avatarUrl } : null];
    }));
    return { ok: true, people };
  } catch {
    return { ok: false, reason: "failed", people: {} };
  }
}

export async function saveHostedSettings(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "");
  // Authorization failures render as an inline error, not the route error
  // boundary. requireProgramOwner checks ownership of THIS program — not the
  // creator allowlist, so an owner who predates invite-only can still save.
  let session: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["session"];
  let program: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["program"];
  try {
    ({ session, program } = await requireProgramOwnerOrAdmin(programId));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Not authorized." };
  }

  const minutes = (name: string) => {
    const v = Number(formData.get(name) ?? "");
    return Number.isFinite(v) && v > 0 ? Math.round(v * 60000) : null;
  };
  const sla = {
    unassignedMs: minutes("slaUnassignedMin"),
    assignedMs: minutes("slaAssignedMin"),
    waitingMs: minutes("slaWaitingMin"),
  };
  const supportName = String(formData.get("supportName") ?? program.support_name ?? "").trim() || program.support_name;
  const iconUrl = String(formData.get("iconUrl") ?? program.icon_url ?? "").trim() || null;
  // A short catchphrase the program appends to its genuine answers only.
  // Empty clears it. Collapse any pasted newlines/runs of space to one space
  // so it stays a one-line sign-off, then trim and cap length.
  const replySignature = String(formData.get("replySignature") ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null;
  const programDescription = String(formData.get("programDescription") ?? program.program_description ?? "").trim() || null;
  if (iconUrl) {
    const iconProb = sourceUrlProblem(iconUrl);
    if (iconProb) return { error: `Invalid icon URL: ${iconProb}` };
  }
  const autoAssign = flagOn(formData, "autoAssign", false);
  const helperPing = flagOn(formData, "helperPing", false);
  const behavior = parseBehaviorForm(formData, program.behavior);
  const VALID_INCIDENT_MODES = ["ANSWER_ONLY", "ANSWER_AND_TRACK", "NORMAL_TICKET"] as const;
  const rawIncidentMode = String(formData.get("incidentMode") ?? program.incident_mode);
  const incidentMode = (VALID_INCIDENT_MODES as readonly string[]).includes(rawIncidentMode)
    ? (rawIncidentMode as (typeof VALID_INCIDENT_MODES)[number])
    : program.incident_mode;
  const patch = {
    support_name: supportName,
    icon_url: iconUrl,
    reply_signature: replySignature,
    program_description: programDescription,
    ai_answers: flagOn(formData, "aiAnswers", program.ai_answers),
    tickets_enabled: flagOn(formData, "ticketsEnabled", program.tickets_enabled),
    auto_escalate: flagOn(formData, "autoEscalate", program.auto_escalate),
    incident_mode: incidentMode,
    public_tickets_enabled: flagOn(formData, "publicTicketsEnabled", program.public_tickets_enabled),
    posture: (String(formData.get("posture") ?? program.posture) || program.posture) as "active" | "passive" | "muted",
    scope: (String(formData.get("scope") ?? program.scope) || program.scope) as "any" | "program",
    behavior,
    settings: {
      ...((program.settings as Record<string, unknown>) || {}),
      ...(programDescription ? { description: programDescription } : {}),
      autoAssign,
      helperPing,
    },
  };
  const updated = await updateHostedProgram(programId, patch);
  await logHostedAudit({ programId, actorHcaId: session.hcaId, actorSlackId: session.slackId, action: "program.settings_updated", entityType: "program", entityId: programId });
  const sync = await syncProgramToCore(programId, {
    name: updated.program_name,
    description: updated.program_description ?? null,
    workspaceId: updated.workspace_id,
    supportName: updated.support_name,
    iconUrl: updated.icon_url,
    replySignature: updated.reply_signature,
    posture: updated.posture,
    scope: updated.scope,
    aiAnswers: updated.ai_answers,
    ticketsEnabled: updated.tickets_enabled,
    autoEscalate: updated.auto_escalate,
    incidentMode: updated.incident_mode,
    publicTicketsEnabled: updated.public_tickets_enabled,
    autoAssign,
    helperPing,
    behavior,
    sensitiveCategories: String(formData.get("sensitiveCategories") ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    sources: updated.sources,
    sla: Object.fromEntries(Object.entries(sla).filter(([, v]) => v !== null)),
  });
  await markSyncState(programId, sync, updated.core_synced_at);

  revalidatePath(`/programs/${programId}/settings`);
  revalidatePath(`/programs/${programId}`);
  return { error: null };
}

export async function saveHostedSources(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "");
  let session: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["session"];
  try {
    ({ session } = await requireProgramOwnerOrAdmin(programId));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Not authorized." };
  }
  const parsed = parseSources(formData);
  if (parsed.error) return { error: parsed.error };
  if (parsed.sources.length === 0) return { error: "Add at least one doc source." };
  const sources = parsed.sources;
  const updated = await updateHostedProgram(programId, { sources });
  await logHostedAudit({ programId, actorHcaId: session.hcaId, actorSlackId: session.slackId, action: "program.sources_updated", entityType: "program", entityId: programId, metadata: { count: sources.length } });
  const sync = await syncProgramToCore(programId, { name: updated.program_name, workspaceId: updated.workspace_id, sources });
  await markSyncState(programId, sync, updated.core_synced_at);
  revalidatePath(`/programs/${programId}/settings`);
  return { error: null };
}

// Ticket workspace actions. The acting Slack user is the logged-in owner's
// linked Slack id; Core re-verifies helper membership before mutating.
export async function hostedTicketAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account to act on tickets." };
  const programId = String(formData.get("programId") ?? "");
  const ticketId = Number(formData.get("ticketId") ?? "");
  const action = String(formData.get("ticketAction") ?? "");
  if (!programId || !ticketId || !action) return { error: "Missing ticket action fields." };
  // Wizard-side program scoping — being able to open the dashboard is not the
  // same as being a helper on this program. Core re-checks membership against
  // the ticket's own program too; this fails fast with a readable message.
  const { relationship } = await loadProgramContext(programId);
  if (relationship === "public") return { error: "You don't have helper access to this program." };
  let status: string | undefined;
  try {
    const result = (await coreTicketAction(ticketId, action, {
      programId,
      actorId: session.slackId,
      assigneeId: String(formData.get("assigneeId") ?? "").trim() || undefined,
      resolution: String(formData.get("resolution") ?? "").trim() || undefined,
      canonicalId: String(formData.get("canonicalId") ?? "").trim() || undefined,
      until: String(formData.get("until") ?? "").trim() || undefined,
    })) as { ticket?: { ticket?: { status?: string } } } | undefined;
    status = result?.ticket?.ticket?.status;
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Ticket action failed." };
  }
  revalidatePath(`/programs/${programId}/tickets/${ticketId}`);
  revalidatePath(`/programs/${programId}/tickets`);
  revalidatePath(`/programs/${programId}`);
  return { error: null, ok: true, status };
}

export async function hostedTicketReply(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account to reply." };
  const programId = String(formData.get("programId") ?? "");
  const ticketId = Number(formData.get("ticketId") ?? "");
  const text = String(formData.get("replyText") ?? "").trim();
  if (!programId || !ticketId || !text) return { error: "Write a reply first." };
  try {
    await coreTicketReply(ticketId, { programId, actorId: session.slackId, text });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Reply failed." };
  }
  revalidatePath(`/programs/${programId}/tickets/${ticketId}`);
  return { error: null };
}

export async function hostedTicketNote(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account to add notes." };
  const programId = String(formData.get("programId") ?? "");
  const ticketId = Number(formData.get("ticketId") ?? "");
  const bodyText = String(formData.get("noteBody") ?? "").trim();
  if (!programId || !ticketId || !bodyText) return { error: "Write a note first." };
  try {
    await coreTicketNote(ticketId, { programId, actorId: session.slackId, body: bodyText });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Note failed." };
  }
  revalidatePath(`/programs/${programId}/tickets/${ticketId}`);
  return { error: null };
}

// Helper copilot passthrough. Returns copilot data (draft/summary/verdicts)
// for client-side display — never sends anything to Slack.
export async function hostedCopilot(input: {
  programId: string;
  ticketId?: number;
  action: "draft" | "improve" | "summarize" | "factcheck" | "similar" | "ask";
  question?: string;
  text?: string;
  threadTs?: string;
}): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const session = await linkedSlackSession();
  if (!session) return { ok: false, error: "Link your Slack account to use copilot." };
  try {
    const data = await coreCopilot(input.action, {
      programId: input.programId,
      actorId: session.slackId,
      ticketId: input.ticketId,
      question: input.question,
      text: input.text,
      threadTs: input.threadTs,
    });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Copilot failed." };
  }
}

// Knowledge review: propose from a resolved ticket, approve/edit/reject a
// candidate, propose an FAQ draft from a gap cluster. Approval is the only
// path into the corpus.
export async function hostedKnowledgePropose(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const ticketId = Number(formData.get("ticketId") ?? "");
  if (!programId || !ticketId) return { error: "Pick a resolved ticket first." };
  try {
    await coreKnowledgePropose(programId, { actorId: session.slackId, ticketId });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Proposal failed." };
  }
  revalidatePath(`/programs/${programId}/knowledge`);
  return { error: null };
}

export async function hostedCandidateReview(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const candidateId = Number(formData.get("candidateId") ?? "");
  const reviewAction = String(formData.get("reviewAction") ?? "");
  if (!programId || !candidateId || !["approve", "reject"].includes(reviewAction)) {
    return { error: "Missing review fields." };
  }
  try {
    await coreKnowledgeReview(candidateId, {
      actorId: session.slackId,
      action: reviewAction,
      edits: {
        question: String(formData.get("editQuestion") ?? "").trim() || undefined,
        answer: String(formData.get("editAnswer") ?? "").trim() || undefined,
        category: String(formData.get("editCategory") ?? "").trim() || undefined,
      },
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Review failed." };
  }
  revalidatePath(`/programs/${programId}/knowledge`);
  return { error: null };
}

export async function hostedFaqPropose(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const question = String(formData.get("faqQuestion") ?? "").trim();
  if (!programId || !question) return { error: "Missing FAQ question." };
  try {
    await coreFaqPropose(programId, { actorId: session.slackId, question });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "FAQ proposal failed." };
  }
  revalidatePath(`/programs/${programId}/gaps`);
  return { error: null };
}

// Macros: organizer-managed, helper-invoked. Sends go through Core so program
// branding, permissions, and optional ticket transitions all apply.
export async function hostedMacroSave(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const id = Number(formData.get("macroId") ?? "");
  const trigger = String(formData.get("trigger") ?? "").trim();
  const name = String(formData.get("macroName") ?? "").trim();
  const content = String(formData.get("macroContent") ?? "").trim();
  if (!programId || !trigger || !name || !content) return { error: "Trigger, name, and content are required." };
  try {
    await coreMacroSave(programId, {
      actorId: session.slackId,
      ...(id ? { id } : {}),
      trigger,
      name,
      description: String(formData.get("macroDescription") ?? "").trim() || null,
      content,
      on_send_transition: String(formData.get("macroTransition") ?? "").trim() || null,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Macro save failed." };
  }
  revalidatePath(`/programs/${programId}/macros`);
  return { error: null };
}

export async function hostedMacroDelete(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const id = Number(formData.get("macroId") ?? "");
  if (!programId || !id) return { error: "Missing macro fields." };
  try {
    await coreMacroDelete(id, { actorId: session.slackId });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Macro delete failed." };
  }
  revalidatePath(`/programs/${programId}/macros`);
  return { error: null };
}

export async function hostedMacroSend(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const id = Number(formData.get("macroId") ?? "");
  const ticketId = Number(formData.get("ticketId") ?? "");
  if (!programId || !id || !ticketId) return { error: "Pick a macro and a ticket first." };
  try {
    await coreMacroSend(id, { actorId: session.slackId, ticketId });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Macro send failed." };
  }
  revalidatePath(`/programs/${programId}/tickets/${ticketId}`);
  return { error: null };
}

export async function hostedMacroBulkSend(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const macroId = Number(formData.get("macroId") ?? "");
  const selector = String(formData.get("selector") ?? "waiting_for_helper");
  const category = String(formData.get("category") ?? "").trim() || undefined;
  if (!programId || !macroId) return { error: "Pick a macro first." };
  try {
  const data = await rivetCore.coreMacroBulk(macroId, { actorId: session.slackId, selector, ...(category ? { category } : {}) });
    revalidatePath(`/programs/${programId}/tickets`);
    return { error: null, ok: true, data };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Bulk macro send failed." };
  }
}

// Helpers: manual membership, expertise tags, reconciliation.
export async function hostedHelperSave(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "");
  const access = await requireProgramOwnerOrAdmin(programId);
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const userId = String(formData.get("helperUserId") ?? "").trim();
  const tags = String(formData.get("helperTags") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  if (!programId || !userId) return { error: "Helper user ID is required." };
  try {
    const current = ((await coreHelpers(programId)) as Array<{ user_id: string }>) ?? [];
    const members = [...new Set([...current.map((h) => h.user_id), userId])];
    await addHostedHelper({ programId, slackUserId: userId, role: "helper", helperSource: "manual" });
    await coreHelpersSync(programId, { actorId: session.slackId, members, source: "manual" });
    if (tags.length > 0) {
      await coreRoutingExpertise(programId, { actorId: session.slackId, userId, tags });
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Helper save failed." };
  }
  await logHostedAudit({ programId, actorHcaId: access.session.hcaId, actorSlackId: access.session.slackId, action: "PROGRAM_ACCESS_GRANTED", entityType: "person", entityId: userId, metadata: { role: "helper" } });
  revalidatePath(`/programs/${programId}/helpers`);
  return { error: null };
}

export async function grantPersonAccess(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const requestedProgramId = String(formData.get("programId") ?? "").trim();
  let actor;
  let programAccess = null;
  if (requestedProgramId) {
    programAccess = await requireProgramOwnerOrAdmin(requestedProgramId);
    actor = programAccess.session;
  } else {
    actor = await requireWizardSuperadmin();
  }
  const hcaId = String(formData.get("hcaId") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const displayName = String(formData.get("displayName") ?? "").trim();
  const slackUserId = String(formData.get("slackUserId") ?? "").trim() || null;
  const programId = requestedProgramId;
  const role = String(formData.get("role") ?? "helper") as "helper" | "organizer";
  if (!hcaId || !email || !displayName || !slackUserId || !programId || !["helper", "organizer"].includes(role)) return { error: "Choose a verified person with a linked Slack ID, program, and valid role." };
  if (role === "organizer" && programAccess?.relationship === "admin" && !(await isWizardSuperadmin(actor.hcaId)) && !(await isWizardSuperadmin(actor.email))) return { error: "Only the program owner or superadmin can grant Organizer access." };
  try {
    await upsertWizardPerson({ hcaId, email, displayName, slackUserId, addedByHcaId: actor.hcaId });
    await addHostedHelper({ programId, slackUserId: slackUserId || hcaId, role, helperSource: "manual" });
    await logHostedAudit({ programId, actorHcaId: actor.hcaId, actorSlackId: actor.slackId, action: "PROGRAM_ACCESS_GRANTED", entityType: "person", entityId: hcaId, metadata: { role } });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not grant access." };
  }
  revalidatePath("/people");
  revalidatePath(`/programs/${programId}/people`);
  return { error: null };
}

export async function grantSuperadmin(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireWizardSuperadmin();
  const hcaId = String(formData.get("hcaId") ?? "").trim();
  if (!hcaId || hcaId === actor.hcaId) return { error: "Choose another existing person." };
  try {
    await setWizardSuperadmin(hcaId, actor.hcaId, true);
    await logHostedAudit({ programId: null, actorHcaId: actor.hcaId, actorSlackId: actor.slackId, action: "SUPERADMIN_GRANTED", entityType: "person", entityId: hcaId });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not grant superadmin access." };
  }
  revalidatePath("/people");
  return { error: null };
}

export async function revokeSuperadmin(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireWizardSuperadmin();
  const hcaId = String(formData.get("hcaId") ?? "").trim();
  if (!hcaId) return { error: "Missing person." };
  try {
    await revokeWizardSuperadmin(hcaId, actor.hcaId);
    await logHostedAudit({ programId: null, actorHcaId: actor.hcaId, actorSlackId: actor.slackId, action: "SUPERADMIN_REVOKED", entityType: "person", entityId: hcaId });
  } catch (err) { return { error: err instanceof Error ? err.message : "Could not revoke superadmin access." }; }
  revalidatePath("/people");
  revalidatePath(`/people/${encodeURIComponent(hcaId)}`);
  return { error: null };
}

export async function changePersonProgramRole(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "").trim();
  const slackUserId = String(formData.get("slackUserId") ?? "").trim();
  const role = String(formData.get("role") ?? "helper") as "helper" | "organizer";
  const access = await requireProgramOwnerOrAdmin(programId);
  if (!slackUserId || !["helper", "organizer"].includes(role)) return { error: "Choose a valid program role." };
  if (role === "organizer" && access.relationship === "admin" && !(await isWizardSuperadmin(access.session.hcaId)) && !(await isWizardSuperadmin(access.session.email))) return { error: "Only the program owner or superadmin can grant Organizer access." };
  try {
    await setHostedHelperRole(programId, slackUserId, role);
    await logHostedAudit({ programId, actorHcaId: access.session.hcaId, actorSlackId: access.session.slackId, action: "ROLE_CHANGED", entityType: "person", entityId: slackUserId, metadata: { newRole: role } });
  } catch (err) { return { error: err instanceof Error ? err.message : "Could not change role." }; }
  revalidatePath("/people");
  revalidatePath(`/programs/${programId}/people`);
  return { error: null };
}

export async function revokePersonProgramAccess(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "").trim();
  const slackUserId = String(formData.get("slackUserId") ?? "").trim();
  const access = await requireProgramOwnerOrAdmin(programId);
  try {
    await revokeHostedHelper(programId, slackUserId);
    await logHostedAudit({ programId, actorHcaId: access.session.hcaId, actorSlackId: access.session.slackId, action: "PROGRAM_ACCESS_REVOKED", entityType: "person", entityId: slackUserId });
  } catch (err) { return { error: err instanceof Error ? err.message : "Could not revoke access." }; }
  revalidatePath("/people");
  revalidatePath(`/programs/${programId}/people`);
  return { error: null };
}

// Incidents: detect/confirm/dismiss/resolve/link/unlink/declare. Announcement
// drafts return data for display; posting stays human.
export async function hostedIncidentAction(input: {
  programId: string;
  incidentId?: number;
  action: string;
  ticketId?: number;
  description?: string;
  publicMessage?: string;
}): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const session = await linkedSlackSession();
  if (!session) return { ok: false, error: "Link your Slack account first." };
  try {
    if (input.action === "detect") {
      const data = await coreIncidentDetect(input.programId, { actorId: session.slackId });
      return { ok: true, data };
    }
    if (!input.incidentId) return { ok: false, error: "Missing incident." };
    const data = await coreIncidentAction(input.incidentId, {
      actorId: session.slackId,
      action: input.action,
      ticketId: input.ticketId,
      description: input.description,
      publicMessage: input.publicMessage,
    });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Incident action failed." };
  }
}

export async function hostedManualIncident(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const publicMessage = String(formData.get("publicMessage") ?? "").trim();
  if (!programId || !title || !publicMessage) return { error: "Title and the member message are required." };
  try {
    await rivetCore.coreIncidentManual(programId, { actorId: session.slackId, title, description: description || undefined, publicMessage });
    revalidatePath(`/programs/${programId}/incidents`);
    return { error: null, ok: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Incident creation failed." };
  }
}

// Affected-user resolution notice: an explicit, human-triggered, retry-safe
// broadcast to every thread that got the "known issue" answer while this
// incident was active. Never fires on its own.
export async function hostedIncidentNotify(input: {
  incidentId: number;
  resolutionMessage?: string;
}): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const session = await linkedSlackSession();
  if (!session) return { ok: false, error: "Link your Slack account first." };
  try {
    const data = await coreIncidentNotify(input.incidentId, { actorId: session.slackId, resolutionMessage: input.resolutionMessage });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Notify failed." };
  }
}

// Support Radar: on-demand refresh plus acknowledge/resolve/suppress on one signal.
export async function hostedRadarAction(input: {
  programId: string;
  signalId?: number;
  action: "evaluate" | "acknowledge" | "resolve" | "suppress";
  duration?: "1h" | "24h" | "7d";
}): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const session = await linkedSlackSession();
  if (!session) return { ok: false, error: "Link your Slack account first." };
  try {
    if (input.action === "evaluate") {
      const data = await coreRadarEvaluate(input.programId, { actorId: session.slackId });
      return { ok: true, data };
    }
    if (!input.signalId) return { ok: false, error: "Missing signal." };
    const data = await coreRadarAction(input.signalId, { actorId: session.slackId, action: input.action, duration: input.duration });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Radar action failed." };
  }
}

// Retention: policy update (helpers) and confirmed sweep (organizers).
export async function hostedRetentionPolicy(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  if (!programId) return { error: "Missing program." };
  const policy: Record<string, number> = {};
  for (const key of ["contextDays", "ticketsDays", "notesDays", "tracesDays", "analyticsDays", "auditDays"]) {
    const v = Number(formData.get(key) ?? "");
    if (Number.isFinite(v) && v > 0) policy[key] = v;
  }
  try {
    await coreRetentionPolicy(programId, { actorId: session.slackId, policy });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Retention update failed." };
  }
  revalidatePath(`/programs/${programId}/retention`);
  return { error: null };
}

export async function hostedRetentionSweep(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await linkedSlackSession();
  if (!session) return { error: "Link your Slack account first." };
  const programId = String(formData.get("programId") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (!programId || confirm !== `DELETE ${programId}`) return { error: "Type the exact confirmation phrase to sweep." };
  try {
    await coreRetentionSweep(programId, { actorId: session.slackId, confirm: true });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Retention sweep failed." };
  }
  revalidatePath(`/programs/${programId}/retention`);
  return { error: null };
}

// Help-channel move: verify Rivet access, claim the new channel, release the
// old claim, keep ticket history untouched. Any failure leaves routing exactly
// as it was — claims are atomic on both sides.
export async function hostedChannelsUpdate(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await getSession();
  if (!session) return { error: "Unauthorized." };
  const programId = String(formData.get("programId") ?? "");
  const rawNew = String(formData.get("newHelpChannelId") ?? formData.get("newHelpChannelIdRaw") ?? "").trim();
  if (!programId || !rawNew) return { error: "Pick a new help channel." };

  let access: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>;
  try {
    access = await requireProgramOwnerOrAdmin(programId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Not authorized." };
  }
  const program = access.program;
  const current = await listHostedChannels(programId);
  const oldHelp = current.find((c) => c.kind === "help");
  if (oldHelp && oldHelp.channel_id === rawNew) return { error: "That's already the help channel." };

  try {
    const membership = await coreChannelMembership(rawNew);
    if (!membership.ok || !membership.hasAccess) {
      return { error: "Rivet can't see that channel yet. Run /invite @Rivet there, then retry." };
    }
  } catch {
    return { error: "Could not verify channel access. Rivet Core may be down; try again shortly." };
  }

  const claim = await claimHostedChannels({
    workspaceId: program.workspace_id,
    programId,
    channels: [{ id: rawNew, kind: "help" }],
    claimedByHcaId: session.hcaId,
  });
  if (!claim.ok) {
    return { error: `Channel is already owned by another program.` };
  }

  const sync = await syncProgramToCore(programId, {
    name: program.program_name,
    workspaceId: program.workspace_id,
    helpChannel: rawNew,
    programChannels: [
      { id: rawNew, kind: "help" },
      ...(oldHelp ? [{ id: oldHelp.channel_id, kind: "release" }] : []),
    ],
  });
  if (!sync.ok) {
    await query(
      `delete from hosted_program_channels where workspace_id = $1 and channel_id = $2 and program_id = $3`,
      [program.workspace_id, rawNew, programId],
    );
    return { error: sync.error ?? "Core sync failed; routing unchanged." };
  }

  if (oldHelp) {
    await query(
      `delete from hosted_program_channels where workspace_id = $1 and channel_id = $2 and program_id = $3`,
      [program.workspace_id, oldHelp.channel_id, programId],
    );
  }
  await logHostedAudit({
    programId,
    actorHcaId: session.hcaId,
    actorSlackId: session.slackId,
    action: "program.help_channel_moved",
    entityType: "program",
    entityId: programId,
    metadata: { from: oldHelp?.channel_id ?? null, to: rawNew },
  });
  revalidatePath(`/programs/${programId}/settings`);
  return { error: null };
}

export interface SandboxHelperInput {
  slackUserId: string;
  role?: "helper" | "organizer";
  expertise?: string[];
  eligibleForPings?: boolean;
}

export interface SandboxSourceInput {
  type: "url" | "github-dir" | "gdoc" | "json-faq" | "text";
  url?: string;
  label?: string;
  content?: string;
}

export interface SandboxCreateInput {
  programName: string;
  programSlug?: string | null;
  programDescription?: string | null;
  supportName?: string | null;
  iconUrl?: string | null;
  mainChannelId?: string | null;
  helpChannelId?: string | null;
  behavior?: ProgramBehavior | null;
  sources: SandboxSourceInput[];
  helpers: SandboxHelperInput[];
}

export type SandboxCreateResult =
  | { ok: true; programId: string; syncError?: string }
  | { ok: false; error: string };

const SLACK_USER_REGEX = /^[UW][A-Z0-9]{8,14}$/;

function sanitizeSandboxBehavior(input: ProgramBehavior | null | undefined): ProgramBehavior {
  const out: ProgramBehavior = { main: {}, help: {} };
  for (const f of BEHAVIOR_FIELDS) {
    const section = (input?.[f.section] ?? {}) as Record<string, unknown>;
    (out[f.section] as Record<string, boolean>)[f.key] = section[f.key] === true;
  }
  return out;
}

function normalizeSandboxSources(input: SandboxSourceInput[]): { sources?: DocSource[]; error?: string } {
  const sources: DocSource[] = [];
  for (let i = 0; i < input.length; i++) {
    const s = input[i];
    const label = (s.label || "").trim();
    if (s.type === "text") {
      const content = (s.content || "").trim();
      if (!content) continue;
      sources.push({ type: "text", name: label || `Pasted notes ${sources.length + 1}`, content });
      continue;
    }
    const url = (s.url || "").trim();
    if (!url) continue;
    if (!["url", "json-faq", "gdoc", "github-dir"].includes(s.type)) return { error: `Source row ${i + 1} has an unknown type.` };
    const problem = sourceUrlProblem(url);
    if (problem) return { error: `Source row ${i + 1}: ${problem}` };
    sources.push({ type: s.type, url, label: label || undefined });
  }
  if (sources.length === 0) return { error: "Add at least one knowledge source — a docs URL or pasted text." };
  return { sources };
}

export async function createSandboxProgram(input: SandboxCreateInput): Promise<SandboxCreateResult> {
  let session: Awaited<ReturnType<typeof requireHostedSession>>;
  try {
    session = await requireHostedSession();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized." };
  }
  const programName = (input.programName || "").trim();
  if (!programName) return { ok: false, error: "Program name is required." };
  if (programName.length > 80) return { ok: false, error: "Keep the program name under 80 characters." };
  let slug: string;
  try {
    slug = validateOrDeriveSlug(programName, input.programSlug);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Bad program name or slug." };
  }
  const iconUrl = (input.iconUrl || "").trim() || null;
  if (iconUrl) {
    if (!iconUrl.startsWith("https://")) return { ok: false, error: "Support icon URL must be a secure https:// URL." };
    const iconProb = sourceUrlProblem(iconUrl);
    if (iconProb) return { ok: false, error: `Support icon URL rejected: ${iconProb}` };
  }
  const mainChannelId = (input.mainChannelId || "").trim() || null;
  const helpChannelId = (input.helpChannelId || "").trim() || null;
  if (!mainChannelId && !helpChannelId) return { ok: false, error: "Pick a main channel, a help channel, or both." };
  for (const [label, id] of [["Main", mainChannelId], ["Help", helpChannelId]] as const) {
    if (id && !isValidSlackChannelId(id)) return { ok: false, error: `Invalid ${label.toLowerCase()} channel ID format (${id}). Expected a Slack channel ID like C0123456789.` };
  }
  if (mainChannelId && mainChannelId === helpChannelId) return { ok: false, error: "Main channel and help channel must be different channels." };
  const claims = [
    ...(mainChannelId ? [{ id: mainChannelId, kind: "discussion" as const }] : []),
    ...(helpChannelId ? [{ id: helpChannelId, kind: "help" as const }] : []),
  ];
  const normalized = normalizeSandboxSources(input.sources || []);
  if (normalized.error) return { ok: false, error: normalized.error };
  const sources = normalized.sources!;
  const behavior = sanitizeSandboxBehavior(input.behavior);
  const helpers: SandboxHelperInput[] = [];
  for (const h of input.helpers || []) {
    const slackUserId = (h.slackUserId || "").trim().toUpperCase();
    if (!slackUserId) continue;
    if (!SLACK_USER_REGEX.test(slackUserId)) return { ok: false, error: `Invalid helper Slack ID (${h.slackUserId}). Expected something like U01234567.` };
    if (helpers.some((seen) => seen.slackUserId === slackUserId)) return { ok: false, error: `Helper ${slackUserId} is listed twice.` };
    helpers.push({ slackUserId, role: h.role === "organizer" ? "organizer" : "helper", expertise: [...new Set((h.expertise || []).map((t) => t.trim()).filter(Boolean))].slice(0, 10), eligibleForPings: h.eligibleForPings !== false });
  }
  const conflict = await findChannelConflicts(CENTRAL_WORKSPACE, slug, claims.map((c) => c.id));
  if (conflict) return { ok: false, error: `Channel <#${conflict.conflictChannel}> is already claimed by program "${conflict.ownerProgramId}". Pick a different channel.` };
  if (coreConfigured()) {
    for (const c of claims) {
      let membership: Awaited<ReturnType<typeof coreChannelMembership>>;
      try { membership = await coreChannelMembership(c.id); } catch { return { ok: false, error: "Could not verify channel access. Rivet Core may be down; try again shortly." }; }
      if (!membership.ok || !membership.hasAccess) return { ok: false, error: `Rivet is not a member of <#${c.id}>. Run /invite @Rivet there first, then retry.` };
      if (membership.isArchived) return { ok: false, error: `Channel <#${c.id}> is archived. Please select an active channel.` };
    }
  }
  try {
    await insertHostedProgram({ id: slug, workspaceId: CENTRAL_WORKSPACE, programName, programDescription: (input.programDescription || "").trim() || null, ownerHcaId: session.hcaId, ownerSlackId: session.slackId });
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : "Could not create the program." }; }
  const claim = await claimHostedChannels({ workspaceId: CENTRAL_WORKSPACE, programId: slug, channels: claims, claimedByHcaId: session.hcaId });
  if (!claim.ok) {
    await query(`delete from hosted_programs where id = $1 and workspace_id = $2`, [slug, CENTRAL_WORKSPACE]);
    return { ok: false, error: `Channel <#${claim.conflictChannel}> is already owned by another program. Pick a different channel.` };
  }
  const programDescription = (input.programDescription || "").trim() || null;
  const patched = await updateHostedProgram(slug, { support_name: (input.supportName || "").trim() || `${programName} Help`, icon_url: iconUrl, program_description: programDescription, behavior, sources, settings: { ...(programDescription ? { description: programDescription } : {}) } });
  if (session.slackId) await addHostedHelper({ programId: slug, slackUserId: session.slackId, role: "owner", helperSource: "creator" }).catch(() => null);
  for (const h of helpers) await addHostedHelper({ programId: slug, slackUserId: h.slackUserId, role: h.role, helperSource: "manual", eligibleForPings: h.eligibleForPings }).catch(() => null);
  const coreMembers = [...new Set([...(session.slackId ? [session.slackId] : []), ...helpers.map((h) => h.slackUserId)])];
  if (coreMembers.length > 0) {
    const pingIneligible = helpers.filter((h) => h.eligibleForPings === false).map((h) => h.slackUserId);
    await coreHelpersSync(slug, { actorId: coreMembers[0], members: coreMembers, source: "manual", pingIneligible }).catch(() => null);
    for (const h of helpers) if (h.expertise && h.expertise.length > 0) await coreRoutingExpertise(slug, { actorId: coreMembers[0], userId: h.slackUserId, tags: h.expertise }).catch(() => null);
  }
  await logHostedAudit({ programId: slug, actorHcaId: session.hcaId, actorSlackId: session.slackId, action: "program.sandbox_created", entityType: "program", entityId: slug, metadata: { channels: claims.map((c) => c.id), sourcesCount: sources.length, helpersCount: helpers.length } });
  const sync = await syncProgramToCore(slug, { name: patched.program_name, description: programDescription, workspaceId: CENTRAL_WORKSPACE, supportName: patched.support_name, iconUrl: patched.icon_url, helpChannel: helpChannelId ?? "", channels: claims.map((c) => c.id), behavior, status: "sandbox", sources, claimedBy: session.slackId, workspace_id: CENTRAL_WORKSPACE, programChannels: claims });
  await markSyncState(slug, sync, patched.core_synced_at);
  if (!sync.ok) return { ok: true, programId: slug, syncError: sync.error ?? "Core sync failed; it will retry automatically." };
  return { ok: true, programId: slug };
}

export async function askTestQuestion(input: { programId: string; question: string; role: "help" | "main" }): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const session = await linkedSlackSession();
  if (!session) return { ok: false, error: "Link your Slack account to test." };
  const { program, relationship } = await loadProgramContext(input.programId);
  if (!program) return { ok: false, error: "Program not found." };
  if (relationship === "public") return { ok: false, error: "You don't have access to this program." };
  const question = (input.question || "").trim();
  if (!question) return { ok: false, error: "Write a test question first." };
  try {
    const data = await coreTestQuestion(input.programId, { question, role: input.role === "main" ? "main" : "help" });
    return { ok: true, data };
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : "Test question failed." }; }
}

export async function launchProgramAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "");
  if (String(formData.get("confirm") ?? "") !== "launch") return { error: "Tick the confirmation to launch." };
  let session: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["session"];
  let program: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["program"];
  try { ({ session, program } = await requireProgramOwnerOrAdmin(programId)); } catch (e) { return { error: e instanceof Error ? e.message : "Not authorized." }; }
  if ((program.runtime_status as RuntimeStatus | undefined) === "live") return { error: null, ok: true, status: "live" };
  const updated = await updateHostedProgram(programId, { runtime_status: "live" });
  await logHostedAudit({ programId, actorHcaId: session.hcaId, actorSlackId: session.slackId, action: "program.launched", entityType: "program", entityId: programId });
  const sync = await syncProgramToCore(programId, { name: updated.program_name, description: updated.program_description ?? null, workspaceId: updated.workspace_id, behavior: updated.behavior ?? {}, status: "live" });
  await markSyncState(programId, sync, updated.core_synced_at);
  revalidatePath(`/programs/${programId}`);
  revalidatePath(`/programs/${programId}/settings`);
  if (!sync.ok) return { error: `Live, but Core sync failed: ${sync.error ?? "unknown error"}. It will retry automatically.` };
  redirect(`/programs/${programId}`);
  return { error: null, ok: true, status: "live" };
}

// Display-only toggle: whether a helper appears on the program's public
// profile roster. Never changes their actual role/active status — a hidden
// helper keeps every real permission they had. Owner or admin only, and
// setHelperVisibility() itself is scoped to (programId, slackUserId), so
// this can't be used to touch a different program's row even by mistake.
export async function setHelperVisibilityAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const programId = String(formData.get("programId") ?? "");
  const slackUserId = String(formData.get("slackUserId") ?? "");
  const visible = formData.get("visible") === "on";

  let session: Awaited<ReturnType<typeof requireProgramOwnerOrAdmin>>["session"];
  try {
    ({ session } = await requireProgramOwnerOrAdmin(programId));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Not authorized." };
  }
  if (!slackUserId) return { error: "Missing helper." };

  await setHelperVisibilityRow(programId, slackUserId, visible);
  await logHostedAudit({
    programId,
    actorHcaId: session.hcaId,
    actorSlackId: session.slackId,
    action: visible ? "helper.shown_on_profile" : "helper.hidden_from_profile",
    entityType: "helper",
    entityId: slackUserId,
    metadata: { visible },
  });

  revalidatePath(`/programs/${programId}/helpers`);
  return { error: null };
}
