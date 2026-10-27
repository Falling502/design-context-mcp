import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses safe defaults and parses environment overrides", () => {
    const config = loadConfig({
      LANHU_HEADLESS: "false",
      LANHU_BROWSER_EXECUTABLE_PATH: "C:/Program Files/Google/Chrome/Application/chrome.exe",
      LANHU_TIMEOUT_MS: "4500",
      LANHU_MAX_DOWNLOAD_BYTES: "1234",
      LANHU_DEFAULT_VIEWPORT_WIDTH: "1600",
      LANHU_DEFAULT_VIEWPORT_HEIGHT: "1000",
    });

    expect(config.headless).toBe(false);
    expect(config.browserExecutablePath).toBe("C:/Program Files/Google/Chrome/Application/chrome.exe");
    expect(config.figmaStorageStatePath).toContain(".auth");
    expect(config.figmaAccessTokenFile).toContain("figma-api-token");
    expect(config.figmaAccessToken).toBeUndefined();
    expect(config.mockplusStorageStatePath).toContain(".auth");
    expect(config.timeoutMs).toBe(4500);
    expect(config.maxDownloadBytes).toBe(1234);
    expect(config.viewport).toEqual({ width: 1600, height: 1000 });
  });

  it("loads values from a project .env file when using process.env", async () => {
    const root = await mkdtemp(join(tmpdir(), "lanhu-mcp-config-"));
    await writeFile(join(root, ".env"), "LANHU_HEADLESS=false\nLANHU_TIMEOUT_MS=7000\n", "utf8");
    const previousRoot = process.env.LANHU_PROJECT_ROOT;
    const previousHeadless = process.env.LANHU_HEADLESS;
    const previousTimeout = process.env.LANHU_TIMEOUT_MS;
    delete process.env.LANHU_HEADLESS;
    delete process.env.LANHU_TIMEOUT_MS;
    process.env.LANHU_PROJECT_ROOT = root;
    try {
      const config = loadConfig();
      expect(config.headless).toBe(false);
      expect(config.timeoutMs).toBe(7000);
    } finally {
      if (previousRoot === undefined) delete process.env.LANHU_PROJECT_ROOT;
      else process.env.LANHU_PROJECT_ROOT = previousRoot;
      if (previousHeadless === undefined) delete process.env.LANHU_HEADLESS;
      else process.env.LANHU_HEADLESS = previousHeadless;
      if (previousTimeout === undefined) delete process.env.LANHU_TIMEOUT_MS;
      else process.env.LANHU_TIMEOUT_MS = previousTimeout;
      await rm(root, { recursive: true, force: true });
    }
  });

  it("auto-selects existing platform-specific browser sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "lanhu-mcp-platform-auth-"));
    const authDir = join(root, ".auth");
    await mkdir(authDir, { recursive: true });
    await writeFile(join(authDir, "figma-storage-state.json"), "{}", "utf8");
    await writeFile(join(authDir, "mockplus-storage-state.json"), "{}", "utf8");
    try {
      const config = loadConfig({ LANHU_PROJECT_ROOT: root });
      expect(config.figmaStorageStatePath).toBe(join(root, ".auth", "figma-storage-state.json"));
      expect(config.mockplusStorageStatePath).toBe(join(root, ".auth", "mockplus-storage-state.json"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("marks an explicitly configured platform session even when the file is missing", () => {
    const config = loadConfig({ LANHU_PROJECT_ROOT: "D:/project", FIGMA_STORAGE_STATE: ".auth/missing-figma.json", MOCKPLUS_STORAGE_STATE: ".auth/missing-mockplus.json" });
    expect(config.figmaStorageStateConfigured).toBe(true);
    expect(config.mockplusStorageStateConfigured).toBe(true);
    expect(config.figmaStorageStatePath).toContain("missing-figma.json");
  });
});
