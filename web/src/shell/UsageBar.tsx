import { useSyncExternalStore } from "react";
import { AlertTriangleIcon, ChevronDownIcon } from "lucide-react";
import { ComposerAgentIcon } from "@/components/ComposerAgentIcon";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useConversationEntryValue } from "@/hooks/useConversationEntryState";
import { useHosts } from "@/hooks/useHosts";
import { useNowSelector } from "@/hooks/useNow";
import { useLoadedConversation } from "@/hooks/useSidebarData";
import { capitalizeAgentName, useHarnessLabels, useUsageHarnesses } from "@/lib/agentLabels";
import { agentRootName } from "@/lib/forkHarness";
import { formatSessionCostUsd } from "@/lib/formatCost";
import { nativeCodingAgentForHarness } from "@/lib/nativeCodingAgents";
import { formatDuration, formatMessageTimestamp } from "@/lib/relativeTime";
import { isTempConvId } from "@/lib/tempConversationId";
import type { RateLimitWindow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";
import { conversationRegistry } from "@/store/conversationRegistry";

function subscribe(notify: () => void) {
  const unsubscribe = conversationRegistry.subscribe(notify);
  const unsubscribeDisposed = conversationRegistry.subscribeDisposed(notify);
  return () => {
    unsubscribe();
    unsubscribeDisposed();
  };
}

interface UsageEntry {
  id: string | null;
  harness: string;
  agent: string | null;
}

// A stable primitive keeps streamed text from re-rendering the bar.
function liveSessions() {
  return JSON.stringify(
    conversationRegistry.all().flatMap((entry) => {
      const { sessionHarness, boundAgentName, subAgentName, conversationLoadError } =
        entry.getState();
      if (entry.disposed || isTempConvId(entry.id) || !sessionHarness || conversationLoadError)
        return [];
      const harness = nativeCodingAgentForHarness(sessionHarness)?.harness ?? sessionHarness;
      return [{ id: entry.id, harness, agent: subAgentName ?? boundAgentName }];
    }),
  );
}

function quotaWindow(
  { model, windowMinutes, usedPercent, resetsAt }: RateLimitWindow,
  slot: number,
) {
  const duration = !windowMinutes
    ? (["Primary", "Secondary"][slot] ?? `Window ${slot + 1}`)
    : windowMinutes % 1440 === 0
      ? `${windowMinutes / 1440}d`
      : formatDuration(windowMinutes * 60);
  const used = usedPercent === undefined ? null : Math.round(usedPercent);
  return {
    slot,
    windowLabel: model ? `${model} ${duration}` : duration,
    resetsAt,
    used,
    nearLimit: usedPercent !== undefined && usedPercent >= 90,
  };
}

function SessionUsage({
  session: { id, harness, agent },
  label,
  multiple,
  supported,
  expanded,
}: {
  session: UsageEntry;
  label: string;
  multiple: boolean;
  supported: boolean;
  expanded: boolean;
}) {
  const cost = useConversationEntryValue(id, (state) => (supported ? state.sessionCostUsd : null));
  const limits = useConversationEntryValue(id, (state) =>
    supported ? state.sessionRateLimits : null,
  );
  const title = useLoadedConversation(id)?.title || (multiple ? id : null);
  const now = useNowSelector((date) => date.getTime(), { enabled: !!limits });
  const active = (limits ?? [])
    .map(quotaWindow)
    .filter(({ resetsAt }) => !resetsAt || resetsAt * 1000 > now)
    .sort((first, second) => (first.resetsAt ?? Infinity) - (second.resetsAt ?? Infinity));

  const icon = (
    <ComposerAgentIcon
      agent={{ name: expanded && agent ? agent : harness, harness }}
      className="size-[18px]"
    />
  );
  const fallback =
    cost !== null ? (
      formatSessionCostUsd(cost)
    ) : (
      <span role="img" aria-label="Usage unavailable" title="Usage unavailable">
        <AlertTriangleIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
      </span>
    );
  const windows = (expanded ? active : active.slice(0, 1)).map(
    ({ slot, windowLabel, resetsAt, used, nearLimit }) => (
      <span key={slot} className={cn("flex items-center gap-2", expanded && "flex-wrap")}>
        <span className="min-w-6 text-muted-foreground">{windowLabel}</span>
        {used !== null && (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "overflow-hidden rounded-full bg-foreground/20",
                expanded ? "h-[7px] min-w-12 flex-1" : "h-[5px] w-[46px]",
              )}
            >
              <span
                className={cn(
                  "block h-full rounded-full",
                  nearLimit ? "bg-warning-mark" : "bg-pink-400",
                )}
                style={{ width: `${used}%` }}
              />
            </span>
            <span
              className={cn(
                "font-medium",
                expanded && "min-w-16 text-right",
                nearLimit && "text-warning-strong",
              )}
            >
              {used}% used
            </span>
          </>
        )}
        {(expanded || !resetsAt || used === null) && (
          <span
            className={cn(
              "text-muted-foreground",
              expanded && "ml-auto min-w-40 text-right text-xs",
            )}
          >
            {resetsAt
              ? `Resets ${formatMessageTimestamp(resetsAt, new Date(now))}`
              : " (no reset time)"}
          </span>
        )}
      </span>
    ),
  );

  if (!expanded) {
    return (
      <span
        title={title ? `${label} · ${title}` : label}
        className="flex shrink-0 items-center gap-2 px-4"
      >
        {icon}
        <span className="sr-only">{label}</span>
        {windows.length ? windows : fallback}
      </span>
    );
  }
  return (
    <li title={title ?? label} className="space-y-1.5 py-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        <span className="truncate">
          {label}
          {multiple && ` · ${title}`}
        </span>
        {active.some(({ nearLimit }) => nearLimit) && (
          <Badge className="rounded-md bg-warning/15 text-xs text-warning-strong">Near limit</Badge>
        )}
        {!windows.length && (
          <span className="ml-auto flex items-center gap-5 whitespace-nowrap">
            {cost !== null && (
              <span className="text-xs font-normal text-muted-foreground">Session cost</span>
            )}
            {fallback}
          </span>
        )}
      </div>
      {windows}
    </li>
  );
}

/** One spot per harness. Session costs can already include sub-agents. */
export function UsageBar() {
  const snapshot = useSyncExternalStore(subscribe, liveSessions, liveSessions);
  const sessions = JSON.parse(snapshot) as UsageEntry[];
  const activeId = useChatStore((state) => state.conversationId);
  const { data: hosts = [] } = useHosts({ enabled: false });
  const supported = useUsageHarnesses(sessions.length > 0);
  const labels = useHarnessLabels(sessions.length > 0);
  if (!supported) return null;

  const harnesses = new Set(sessions.map((session) => session.harness));
  for (const host of hosts) {
    for (const [id, ready] of Object.entries(host.configured_harnesses ?? {})) {
      if (ready !== true || id === "acp") continue;
      // Host reports include aliases and can default unknown spellings to ready.
      const native = nativeCodingAgentForHarness(id);
      if (native || supported.has(id) || Object.hasOwn(labels, id) || id.startsWith("acp:")) {
        harnesses.add(native?.harness ?? id);
      }
    }
  }
  if (!harnesses.size) return null;

  const groups = [...harnesses].sort().map((harness) => {
    const entries = sessions.filter((session) => session.harness === harness);
    if (!entries.length) entries.push({ id: null, harness, agent: null });
    const native = nativeCodingAgentForHarness(harness);
    const name = native?.displayName ?? labels[harness] ?? harness;
    return entries.map((session) => {
      const root = session.agent && agentRootName(session.agent);
      const display = root && root !== native?.agentName && capitalizeAgentName(root);
      const label = display && display !== name ? `${display} (${name})` : name;
      return { session, label, multiple: entries.length > 1, supported: supported.has(harness) };
    });
  });
  return (
    <footer
      aria-label="Agent usage"
      className="min-w-0 shrink-0 border-t bg-sidebar pb-[env(safe-area-inset-bottom)]"
    >
      <Popover>
        <PopoverTrigger className="group flex h-[38px] w-full cursor-pointer items-center px-3 text-[13px] font-medium tabular-nums">
          <span className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground group-hover:bg-accent group-aria-expanded:bg-accent group-aria-expanded:text-foreground">
            Usage{" "}
            <ChevronDownIcon aria-hidden="true" className="size-4 group-aria-expanded:rotate-180" />
          </span>
          <span className="flex min-w-0 divide-x overflow-x-auto whitespace-nowrap">
            {groups.map((rows) => {
              // The registry orders live sessions from least to most recently viewed.
              const row =
                rows.find(({ session }) => session.id === activeId) ?? rows[rows.length - 1];
              return <SessionUsage key={row.session.harness} {...row} expanded={false} />;
            })}
          </span>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          alignOffset={14}
          sideOffset={12}
          collisionPadding={12}
          aria-label="Usage breakdown"
          className="max-h-(--radix-popover-content-available-height) w-[min(32rem,var(--radix-popover-content-available-width))] gap-0 rounded-2xl p-0 text-[13px] tabular-nums"
        >
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <span className="text-[15px] font-semibold">Usage</span>
            <span className="text-xs text-muted-foreground">Quota used</span>
          </div>
          <ul className="divide-y overflow-y-auto px-4">
            {groups.flat().map((row) => (
              <SessionUsage
                key={row.session.id ?? `idle:${row.session.harness}`}
                {...row}
                expanded
              />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </footer>
  );
}
