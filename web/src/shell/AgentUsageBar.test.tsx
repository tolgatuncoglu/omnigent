import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { conversationRegistry } from "@/store/conversationRegistry";
import { AgentUsageBar } from "./AgentUsageBar";

afterEach(() => {
  cleanup();
  conversationRegistry.clear();
});

it("shows live sessions separately, honors quota capabilities and removes released sessions", () => {
  const client = new QueryClient();
  client.setQueryData(["harness-labels"], {
    labels: { "claude-sdk": "Claude SDK", pi: "Pi" },
    quotaHarnesses: new Set(["claude-sdk", "codex-native"]),
  });
  render(
    <QueryClientProvider client={client}>
      <AgentUsageBar />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("contentinfo")).toBeNull();

  const sdk = conversationRegistry.acquire("session-one");
  const native = conversationRegistry.acquire("session-two");
  const api = conversationRegistry.acquire("session-three");
  act(() => {
    sdk.setState({
      boundAgentName: "planner",
      sessionHarness: "claude-sdk",
      sessionCostUsd: 3,
      sessionQuotaWindows: [{ minutes: 300, usedPercent: 25, resetsAt: 4102444800 }],
    });
    native.setState({ sessionHarness: "codex-native" });
    api.setState({
      sessionHarness: "pi",
      sessionCostUsd: 0,
      sessionQuotaWindows: [{ usedPercent: 10 }],
    });
  });
  const bar = screen.getByRole("contentinfo", { name: "Agent usage" });
  expect(bar.textContent).toContain("Planner (Claude SDK)");
  expect(bar.textContent).toMatch(/5h.*75% left.*resets/i);
  expect(bar.textContent).not.toContain("$3.00");
  expect(bar.textContent).toContain("Codex");
  expect(bar.textContent).toContain("Unavailable");
  expect(bar.textContent).toContain("$0.00");
  expect(bar.textContent).not.toContain("90% left");

  act(() => {
    native.setState({
      sessionQuotaWindows: [
        { usedPercent: 100, resetsAt: 1 },
        { minutes: 10080, usedPercent: 0 },
      ],
    });
    api.setState({ sessionCostUsd: 0.004 });
    conversationRegistry.release(sdk.id);
  });
  expect(bar.textContent).not.toContain("Planner");
  expect(bar.textContent).toMatch(/7d.*100% left/);
  expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  expect(bar.textContent).toContain("<$0.01");
  act(() => conversationRegistry.clear());
  expect(screen.queryByRole("contentinfo")).toBeNull();
});
