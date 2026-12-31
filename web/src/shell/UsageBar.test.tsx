import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TICK_MS } from "@/hooks/useNow";
import { formatMessageTimestamp } from "@/lib/relativeTime";
import { conversationRegistry } from "@/store/conversationRegistry";
import { UsageBar } from "./UsageBar";

afterEach(() => {
  cleanup();
  conversationRegistry.clear();
  vi.useRealTimers();
});

function renderBar() {
  const client = new QueryClient();
  client.setQueryData(["harness-labels"], {
    usageHarnesses: new Set(["claude-native", "codex-native", "pi"]),
    labels: { pi: "Pi" },
  });
  render(
    <QueryClientProvider client={client}>
      <UsageBar />
    </QueryClientProvider>,
  );
}

it("waits for a live harness and gates each session’s cost on the catalog", () => {
  const loading = conversationRegistry.acquire("loading");
  conversationRegistry.acquire("temp:draft").setState({ sessionHarness: "pi" });
  conversationRegistry.acquire("failed").setState({
    sessionHarness: "pi",
    conversationLoadError: new Error("Unavailable"),
  });
  renderBar();
  expect(screen.queryByLabelText("Agent usage")).toBeNull();

  act(() => {
    loading.setState({ sessionHarness: "pi", boundAgentName: "reviewer", sessionCostUsd: 0.004 });
    for (const harness of ["goose-native", "qwen-native", "hermes"]) {
      conversationRegistry
        .acquire(harness)
        .setState({ sessionHarness: harness, sessionCostUsd: 45 });
    }
  });
  const bar = screen.getByLabelText("Agent usage");
  expect(within(bar).getAllByLabelText("Usage unavailable")).toHaveLength(3);
  expect(bar).not.toHaveTextContent("$45");
  expect(bar).toHaveTextContent("<$0.01");
  fireEvent.click(within(bar).getByRole("button"));
  const panel = screen.getByRole("dialog", { name: "Usage breakdown" });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(4);
  expect(panel).toHaveTextContent("Reviewer (Pi)");
  expect(panel).toHaveTextContent("Session cost");
  expect(panel).toHaveTextContent("<$0.01");
  act(() => loading.setState({ sessionCostUsd: 0 }));
  expect(bar).toHaveTextContent("$0.00");
  act(() => loading.setState({ sessionCostUsd: null }));
  expect(within(bar).getAllByLabelText("Usage unavailable")).toHaveLength(4);
  expect(panel).not.toHaveTextContent("$0.00");
  act(() => conversationRegistry.clear());
  expect(screen.queryByLabelText("Agent usage")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows the soonest reset per session and toggles all windows and low quota", () => {
  vi.useFakeTimers();
  const now = Math.floor(Date.now() / 1000);
  const plan = conversationRegistry.acquire("plan");
  plan.setState({
    sessionHarness: "claude-native",
    sessionCostUsd: 32,
    sessionRateLimits: [
      { windowMinutes: 300, usedPercent: 32, resetsAt: now + 300 },
      { windowMinutes: 10080, usedPercent: 58, resetsAt: now + 10 },
      { windowMinutes: 10080, model: "Opus", usedPercent: 90 },
      { windowMinutes: 10080, model: "Sonnet", usedPercent: 50 },
    ],
  });
  conversationRegistry.acquire("other").setState({
    sessionHarness: "codex-native",
    sessionRateLimits: [{ usedPercent: 0 }, { usedPercent: 11, resetsAt: now + 600 }],
  });
  renderBar();
  const toggle = screen.getByRole("button", { name: /Usage/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle.querySelector('[data-harness-icon="claude"]')).toBeInTheDocument();
  expect(toggle.querySelector('[data-harness-icon="codex"]')).toBeInTheDocument();
  expect(toggle).toHaveTextContent(/7d.*42% left/);
  expect(toggle).toHaveTextContent(/Secondary.*89% left/);
  expect(toggle).not.toHaveTextContent(/68% left|100% left|Opus|\$32/);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(toggle);
  const panel = screen.getByRole("dialog", { name: "Usage breakdown" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
  expect(panel).toHaveTextContent("Claude Code");
  expect(panel).toHaveTextContent(/5h.*68% left/);
  expect(panel).toHaveTextContent(/7d.*42% left/);
  expect(panel).toHaveTextContent(`Resets ${formatMessageTimestamp(now + 10)}`);
  expect(panel).toHaveTextContent(/Opus 7d.*10% left.*\(no reset time\)/);
  expect(panel).toHaveTextContent(/Sonnet 7d.*50% left/);
  expect(panel).toHaveTextContent(/Codex.*Primary.*100% left/);
  expect(within(panel).getAllByText("Low quota")).toHaveLength(1);

  act(() => vi.advanceTimersByTime(TICK_MS));
  expect(toggle).toHaveTextContent("68% left");
  expect(panel).not.toHaveTextContent("42% left");
  fireEvent.click(toggle);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  act(() => plan.setState({ sessionRateLimits: [{ usedPercent: 75 }] }));
  expect(toggle).toHaveTextContent("25% left (no reset time)");
  act(() => plan.setState({ sessionRateLimits: [{ resetsAt: now + 60 }] }));
  expect(toggle).toHaveTextContent(`Resets ${formatMessageTimestamp(now + 60)}`);
  act(() => vi.advanceTimersByTime(TICK_MS));
  expect(toggle).toHaveTextContent("$32.00");
});
