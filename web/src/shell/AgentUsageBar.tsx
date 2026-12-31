import { useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { composerHarnessLabel } from "@/components/composer/sessionPickerInputs";
import { ProgressRing } from "@/components/ui/progress-ring";
import { useConversationEntryValue } from "@/hooks/useConversationEntryState";
import { useNow } from "@/hooks/useNow";
import { useLoadedConversation } from "@/hooks/useSidebarData";
import { useHarnessLabels, useQuotaHarnesses } from "@/lib/agentLabels";
import { formatSessionCostUsd } from "@/lib/formatCost";
import { nativeCodingAgentForHarness } from "@/lib/nativeCodingAgents";
import { formatMessageTimestamp } from "@/lib/relativeTime";
import { isTempConvId } from "@/lib/tempConversationId";
import type { QuotaWindow } from "@/lib/types";
import type { ConversationState } from "@/store/chatStore";
import { conversationRegistry } from "@/store/conversationRegistry";

function subscribe(notify: () => void) {
  const changed = conversationRegistry.subscribe(notify);
  const disposed = conversationRegistry.subscribeDisposed(notify);
  return () => {
    changed();
    disposed();
  };
}

function liveIds(registry: typeof conversationRegistry) {
  return registry
    .all()
    .filter(
      (entry) =>
        !entry.disposed &&
        !isTempConvId(entry.id) &&
        entry.getState().sessionHarness &&
        !entry.getState().conversationLoadError,
    )
    .map((entry) => entry.id);
}

function Quota({ windows }: { windows: QuotaWindow[] }) {
  const now = useNow();
  const current = windows.filter(
    (window) => !window.resetsAt || window.resetsAt * 1000 > now.getTime(),
  );
  if (!current.length) return <>Awaiting update</>;
  return current.map(({ minutes, usedPercent, resetsAt }) => {
    const duration = !minutes
      ? ""
      : minutes % 1440 === 0
        ? `${minutes / 1440}d`
        : minutes % 60 === 0
          ? `${minutes / 60}h`
          : `${minutes}m`;
    const left = usedPercent == null ? null : Math.round(100 - usedPercent);
    return (
      <span
        className="inline-flex items-center gap-1.5"
        key={`${minutes}-${resetsAt ?? usedPercent}`}
      >
        {duration}
        {left != null && (
          <>
            <ProgressRing
              className={left <= 10 ? "size-3.5 text-warning" : "size-3.5 text-primary"}
              value={left}
              aria-label={`${duration} quota remaining`.trim()}
            />
            <span className="text-foreground">{left}% left</span>
          </>
        )}
        {resetsAt && <span>resets {formatMessageTimestamp(resetsAt, now)}</span>}
      </span>
    );
  });
}

function sessionUsage(state: ConversationState) {
  return {
    harness: state.sessionHarness,
    name: state.subAgentName ?? state.boundAgentName,
    cost: state.sessionCostUsd,
    windows: state.sessionQuotaWindows,
    loading: state.sessionUsageLoading,
  };
}

function AgentUsage({
  id,
  labels,
  quotaHarnesses,
}: {
  id: string;
  labels: Record<string, string>;
  quotaHarnesses: ReadonlySet<string>;
}) {
  const { harness, name, cost, windows, loading } = useConversationEntryValue(
    id,
    useShallow(sessionUsage),
  );
  const conversation = useLoadedConversation(id);
  if (!harness) return null;
  const label =
    composerHarnessLabel(null, name, harness, labels) ??
    nativeCodingAgentForHarness(harness)?.displayName ??
    harness;
  return (
    <li title={conversation?.title ?? id} className="flex shrink-0 items-center gap-3 px-3">
      <span className="max-w-52 truncate font-medium text-foreground">{label}</span>
      {windows && quotaHarnesses.has(harness) ? (
        <Quota windows={windows} />
      ) : cost != null ? (
        formatSessionCostUsd(cost)
      ) : loading ? (
        "Loading…"
      ) : (
        "Unavailable"
      )}
    </li>
  );
}

export function AgentUsageBar() {
  const selectIds = useShallow(liveIds);
  const ids = useSyncExternalStore(subscribe, () => selectIds(conversationRegistry));
  const labels = useHarnessLabels(ids.length > 0);
  const quotaHarnesses = useQuotaHarnesses(ids.length > 0);
  if (!ids.length) return null;
  return (
    <footer
      aria-label="Agent usage"
      className="absolute inset-x-0 bottom-[var(--omnigent-inset-bottom)] flex h-8 items-center border-t bg-sidebar text-xs text-muted-foreground"
    >
      <span className="pl-3 pr-1 font-medium">Usage</span>
      <ul className="flex min-w-0 items-center divide-x overflow-x-auto whitespace-nowrap tabular-nums">
        {ids.map((id) => (
          <AgentUsage key={id} id={id} labels={labels} quotaHarnesses={quotaHarnesses} />
        ))}
      </ul>
    </footer>
  );
}
