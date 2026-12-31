import { describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "@/lib/identity";
import { fetchHarnessCatalog } from "./agentLabels";

vi.mock("@/lib/identity", () => ({ authenticatedFetch: vi.fn() }));

describe("fetchHarnessCatalog", () => {
  it("distinguishes an empty usage list from a server without the capability", async () => {
    vi.mocked(authenticatedFetch)
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({ data: [], usage_harnesses: [] }));
    expect((await fetchHarnessCatalog()).usageHarnesses).toBeNull();
    expect((await fetchHarnessCatalog()).usageHarnesses).toEqual(new Set());
  });

  it("collects declared capabilities without adding native harnesses to the picker", async () => {
    vi.mocked(authenticatedFetch).mockResolvedValue(
      Response.json({
        usage_harnesses: ["claude-native"],
        idle_usage_providers: { "claude-sdk": "claude", "claude-native": "claude" },
        data: [
          {
            id: "claude-sdk",
            label: "Claude SDK",
            capabilities: { workspace_file_mentions: true, usage_reporting: true },
          },
          { id: "codex", label: "Codex", capabilities: { workspace_file_mentions: null } },
          { id: "pi", label: "Pi" },
        ],
      }),
    );

    const catalog = await fetchHarnessCatalog();

    expect(catalog.fileMentionHarnesses).toEqual(new Set(["claude-sdk"]));
    expect(catalog.usageHarnesses).toEqual(new Set(["claude-native", "claude-sdk"]));
    expect(catalog.idleUsageProviders).toEqual({
      "claude-sdk": "claude",
      "claude-native": "claude",
    });
    expect(catalog.labels["claude-native"]).toBeUndefined();
  });
});
