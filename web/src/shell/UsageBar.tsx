import { useSyncExternalStore } from "react";
import { GaugeIcon } from "lucide-react";
import { useConversationEntryValue } from "@/hooks/useConversationEntryState";
import { useNow } from "@/hooks/useNow";
import { useLoadedConversation } from "@/hooks/useSidebarData";
import { useHarnessLabels, useUsageHarnesses } from "@/lib/agentLabels";
import { formatSessionCostUsd } from "@/lib/formatCost";
import { nativeCodingAgentForHarness } from "@/lib/nativeCodingAgents";
import { formatDuration, formatMessageTimestamp } from "@/lib/relativeTime";
import type { RateLimitWindow } from "@/lib/types";
import { conversationRegistry } from "@/store/conversationRegistry";

function subscribe(notify: () => void) {
  const unsubscribe = conversationRegistry.subscribe(notify);
  const unsubscribeDisposed = conversationRegistry.subscribeDisposed(notify);
  return () => {
    unsubscribe();
    unsubscribeDisposed();
  };
}

// A stable primitive keeps streamed text from re-rendering the bar.
function liveSessions() {
  return JSON.stringify(
    conversationRegistry.all().flatMap((entry) => {
      const { sessionHarness, boundAgentName, subAgentName } = entry.getState();
      return entry.disposed
        ? []
        : [{ id: entry.id, harness: sessionHarness ?? "", agent: subAgentName ?? boundAgentName }];
    }),
  );
}

function PlanUsage({ limits }: { limits: RateLimitWindow[] }) {
  const now = useNow();
  const active = limits
    .map((limit, position) => ({ ...limit, slot: position === 0 ? "Primary" : "Secondary" }))
    .filter(({ resetsAt }) => !resetsAt || resetsAt * 1000 > now.getTime());
  if (!active.length) return <span>Awaiting update</span>;
  return active.map(({ slot, model, windowMinutes, usedPercent, resetsAt }) => {
    const remaining = usedPercent === undefined ? null : Math.round(100 - usedPercent);
    const duration = !windowMinutes
      ? slot
      : windowMinutes % 1440 === 0
        ? `${windowMinutes / 1440}d`
        : formatDuration(windowMinutes * 60);
    return (
      <span key={slot} className="inline-flex items-center gap-1.5">
        {model ? `${model} ${duration}` : duration}
        {remaining !== null && (
          <>
            <span aria-hidden="true" className="h-1 w-9 overflow-hidden rounded-full bg-muted">
              <span className="block h-full bg-primary" style={{ width: `${remaining}%` }} />
            </span>
            <span className="text-foreground">
              {remaining}% left{!resetsAt && " (stale)"}
            </span>
          </>
        )}
        {resetsAt && <span>Resets {formatMessageTimestamp(resetsAt, now)}</span>}
      </span>
    );
  });
}

function SessionUsage({ id, label, supported }: { id: string; label: string; supported: boolean }) {
  const cost = useConversationEntryValue(id, (state) => (supported ? state.sessionCostUsd : null));
  const limits = useConversationEntryValue(id, (state) =>
    supported ? state.sessionRateLimits : null,
  );
  const title = useLoadedConversation(id)?.title;
  return (
    <li className="flex shrink-0 items-center gap-2 px-3" title={title ?? label}>
      <span className="max-w-48 truncate font-medium text-foreground">{label}</span>
      {limits ? (
        <PlanUsage limits={limits} />
      ) : cost !== null ? (
        <span>{formatSessionCostUsd(cost)} session cost</span>
      ) : (
        <span aria-label="Usage unavailable">—</span>
      )}
    </li>
  );
}

/** One entry per live session. Parent costs already include sub-agents. */
export function UsageBar() {
  const snapshot = useSyncExternalStore(subscribe, liveSessions, liveSessions);
  const sessions = JSON.parse(snapshot) as { id: string; harness: string; agent: string | null }[];
  const supported = useUsageHarnesses(sessions.length > 0);
  const labels = useHarnessLabels(sessions.length > 0);
  if (!sessions.length || !supported) return null;
  return (
    <footer
      aria-label="Agent usage"
      className="flex shrink-0 items-center border-t border-border/60 px-3 pt-1.5 pb-[max(6px,env(safe-area-inset-bottom))] text-xs text-muted-foreground"
    >
      <GaugeIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <ul className="flex min-w-0 divide-x overflow-x-auto whitespace-nowrap tabular-nums">
        {sessions.map(({ id, harness, agent }) => {
          const native = nativeCodingAgentForHarness(harness);
          const name = native?.displayName ?? labels[harness] ?? (harness || agent || "Session");
          const label =
            agent && agent !== native?.agentName && agent !== name ? `${agent} · ${name}` : name;
          return <SessionUsage key={id} id={id} label={label} supported={supported.has(harness)} />;
        })}
      </ul>
    </footer>
  );
}
