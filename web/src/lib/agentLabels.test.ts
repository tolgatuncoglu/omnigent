import { describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "@/lib/identity";
import { fetchHarnessCatalog } from "./agentLabels";

vi.mock("@/lib/identity", () => ({ authenticatedFetch: vi.fn() }));

describe("fetchHarnessCatalog", () => {
  it("collects the rows that declare workspace_file_mentions", async () => {
    vi.mocked(authenticatedFetch).mockResolvedValue(
      Response.json({
        quota_harnesses: ["claude-sdk", "claude-native"],
        data: [
          {
            id: "claude-sdk",
            label: "Claude SDK",
            capabilities: { workspace_file_mentions: true },
          },
          { id: "codex", label: "Codex", capabilities: { workspace_file_mentions: null } },
          { id: "pi", label: "Pi" },
        ],
      }),
    );

    const catalog = await fetchHarnessCatalog();

    expect(catalog.quotaHarnesses).toEqual(new Set(["claude-sdk", "claude-native"]));
    expect(catalog.fileMentionHarnesses).toEqual(new Set(["claude-sdk"]));
  });
});
