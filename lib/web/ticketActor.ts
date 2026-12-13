// One copy of the "is this actor a helper of this program" check: the dashboard and
// the API both ask it before letting anyone edit a ticket, and a security check that
// lives twice will drift. ../tickets is required lazily, as it is at the call sites,
// because tickets.ts reaches back into this module.
function ticketActorAllowed(programId: string, actorId: string | null): boolean {
  try {
    return require("../tickets").isActorAllowed(programId, actorId, false);
  } catch (_) {
    return false;
  }
}

export = { ticketActorAllowed };
