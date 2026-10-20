import { describe, expect, it } from "vitest";
import { createBrowserManager, isProjectNavigationApi } from "../src/browser.js";

describe("BrowserManager", () => {
  it("recognizes only the three project navigation APIs", () => {
    expect(isProjectNavigationApi("https://lanhuapp.com/api/project/images?project_id=p")).toBe(true);
    expect(isProjectNavigationApi("https://lanhuapp.com/api/account/user_profile")).toBe(false);
  });

  it("reports an actionable error when storage state is absent", async () => {
    const manager = createBrowserManager({
      projectRoot: "D:/MCP/lanhu-mcp/.worktrees/lanhu-mcp-implementation",
      storageStatePath: "D:/missing/lanhu-storage-state.json",
      downloadDir: "D:/tmp/lanhu-downloads",
      headless: true,
      timeoutMs: 1000,
      maxDownloadBytes: 1024,
      viewport: { width: 1440, height: 900 },
    });
    await expect(manager.ensure()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });
});
