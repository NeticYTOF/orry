import { Suspense } from "react";
import { requireProgramMembership } from "@/lib/programAccess";
import { PageHeader, Section } from "@/app/_components/DashboardShell";
import { ProgramSettingsForms } from "../ProgramSettingsForms";
import { ChannelsSection } from "../ChannelsSection";
import { LaunchSection } from "./LaunchSection";

export default async function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { program, relationship } = await requireProgramMembership(id);

  return (
    <>
      <PageHeader
        title="Settings"
        description="How Rivet behaves here, what she reads, and where she answers."
      />
      <div className="max-w-4xl space-y-8">
        <Suspense fallback={<ChannelsPlaceholder />}>
          <ChannelsSection programId={id} workspaceId={program.workspace_id} />
        </Suspense>
        {relationship === "owner" || relationship === "admin" ? (
          <ProgramSettingsForms program={program} />
        ) : (
          <Section title="Behavior" description="Helpers and viewers can read settings but not change them.">
            <p className="text-sm text-text-muted">Only the program owner or an organizer can edit these settings.</p>
          </Section>
        )}
        {(relationship === "owner" || relationship === "admin") && (
          <LaunchSection programId={id} runtimeStatus={program.runtime_status} />
        )}
      </div>
    </>
  );
}

// The streamed boundary keeps the section's own title and description so the
// page doesn't jump when the channel list lands — only the body is a skeleton.
function ChannelsPlaceholder() {
  return (
    <Section bordered title="Channels" description="Where Rivet answers, and where work lands for your helpers.">
      <div className="space-y-2.5" aria-busy="true" aria-label="Loading channels">
        <div className="rivet-skeleton h-4 w-56 max-w-full" />
        <div className="rivet-skeleton h-9 w-full max-w-md" />
        <div className="rivet-skeleton h-9 w-full max-w-md" />
        <span className="sr-only">Loading channels.</span>
      </div>
    </Section>
  );
}
