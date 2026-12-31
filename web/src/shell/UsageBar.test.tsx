import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TICK_MS } from "@/hooks/useNow";
import { conversationRegistry } from "@/store/conversationRegistry";
import { UsageBar } from "./UsageBar";

afterEach(() => {
  cleanup();
  conversationRegistry.clear();
  vi.useRealTimers();
});

it("lists every live session and gates its usage on the catalog", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  client.setQueryData(["harness-labels"], {
    usageHarnesses: new Set(["claude-native", "api"]),
    labels: { api: "API" },
  });
  for (const harness of ["goose-native", "qwen-native", "hermes"]) {
    conversationRegistry.acquire(harness).setState({ sessionHarness: harness, sessionCostUsd: 45 });
  }
  render(
    <QueryClientProvider client={client}>
      <UsageBar />
    </QueryClientProvider>,
  );
  const bar = screen.getByLabelText("Agent usage");
  expect(screen.getAllByLabelText("Usage unavailable")).toHaveLength(3);
  expect(bar).not.toHaveTextContent("$45");

  const plan = conversationRegistry.acquire("plan");
  const api = conversationRegistry.acquire("api");
  act(() => {
    plan.setState({
      sessionHarness: "claude-native",
      sessionCostUsd: 32,
      sessionRateLimits: [
        { windowMinutes: 300, usedPercent: 75, resetsAt: Math.ceil(Date.now() / 1000) + 10 },
        { windowMinutes: 10080, usedPercent: 0 },
      ],
    });
    api.setState({ sessionHarness: "api", boundAgentName: "Research", sessionCostUsd: 0.004 });
  });
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  expect(bar).toHaveTextContent("Claude Code");
  expect(bar).toHaveTextContent("25% left");
  expect(bar).toHaveTextContent("Resets");
  expect(bar).toHaveTextContent("100% left (stale)");
  expect(bar).not.toHaveTextContent("$32");
  expect(bar).toHaveTextContent("Research · API");
  expect(bar).toHaveTextContent("<$0.01");
  act(() => vi.advanceTimersByTime(TICK_MS));
  expect(bar).not.toHaveTextContent("25% left");
  expect(bar).toHaveTextContent("100% left");
  act(() =>
    plan.setState({
      sessionRateLimits: [{ usedPercent: 10 }, { usedPercent: 50 }],
    }),
  );
  expect(bar).toHaveTextContent("Primary");
  expect(bar).toHaveTextContent("Secondary");
  act(() =>
    plan.setState({
      sessionRateLimits: [
        { windowMinutes: 10080, model: "Opus", usedPercent: 10 },
        { windowMinutes: 10080, model: "Sonnet", usedPercent: 50 },
      ],
    }),
  );
  expect(bar).toHaveTextContent("Opus 7d");
  expect(bar).toHaveTextContent("Sonnet 7d");
  act(() => api.setState({ sessionCostUsd: 0 }));
  expect(bar).toHaveTextContent("$0.00");
  act(() => api.setState({ sessionCostUsd: null }));
  expect(screen.getAllByLabelText("Usage unavailable")).toHaveLength(4);
  expect(bar).not.toHaveTextContent("$0.00");
  act(() => conversationRegistry.clear());
  expect(screen.queryByLabelText("Agent usage")).toBeNull();
});
