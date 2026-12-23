import { useMemo } from "react";
import { ComposerAgentIcon } from "@/components/ComposerAgentIcon";
import { Button } from "@/components/ui/button";
import type { AvailableAgent } from "@/hooks/useAvailableAgents";
import type { Host } from "@/hooks/useHosts";
import { isNativeCodingAgent } from "@/lib/nativeCodingAgents";
import { AgentHarnessPicker } from "./NewChatDialog";

export function ProjectAgentPicker({
  agentList,
  agentId,
  host,
  sandboxSelected,
  onChange,
  onOpenChange,
}: {
  agentList: AvailableAgent[];
  agentId: string | null;
  host: Host | null;
  sandboxSelected: boolean;
  onChange: (agentId: string | null) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const harnessEntries = useMemo(() => agentList.filter(isNativeCodingAgent), [agentList]);
  const agentEntries = useMemo(
    () => agentList.filter((agent) => !isNativeCodingAgent(agent)),
    [agentList],
  );
  const selectedAgent = agentList.find((agent) => agent.id === agentId);
  return (
    <div className="flex flex-col items-end gap-1" data-testid="project-settings-agent">
      <AgentHarnessPicker
        agentEntries={agentEntries}
        harnessEntries={harnessEntries}
        effectiveAgentId={agentId}
        agentLabel={selectedAgent?.display_name ?? agentId ?? "Automatic"}
        hasAgents={agentList.length > 0}
        host={host}
        onSelectAgent={(agent) => onChange(agent.id)}
        pendingAgent={null}
        pendingAgentId="__unused_pending_agent__"
        onSelectPending={() => {}}
        onCreateCustomAgent={() => {}}
        allowCreateCustomAgent={false}
        sandboxSelected={sandboxSelected}
        dropdownModal
        onOpenChange={onOpenChange}
        contentClassName="max-h-80 w-80"
        contentAlign="end"
        triggerClassName="h-8 w-full justify-between rounded-md border border-input bg-transparent px-3 text-foreground hover:bg-transparent hover:text-foreground"
        triggerLabelClassName="max-w-none flex-1 text-ui"
        triggerIcon={
          selectedAgent ? (
            <span
              className="flex size-4 shrink-0 items-center justify-center"
              data-testid="project-settings-agent-icon"
            >
              <ComposerAgentIcon agent={selectedAgent} />
            </span>
          ) : undefined
        }
      />
      {agentId && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto p-0 text-muted-foreground text-sm hover:bg-transparent"
          onClick={() => onChange(null)}
        >
          Clear
        </Button>
      )}
    </div>
  );
}
