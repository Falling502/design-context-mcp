import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses safe defaults and parses environment overrides", () => {
    const config = loadConfig({
      LANHU_HEADLESS: "false",
      LANHU_TIMEOUT_MS: "4500",
      LANHU_MAX_DOWNLOAD_BYTES: "1234",
      LANHU_DEFAULT_VIEWPORT_WIDTH: "1600",
      LANHU_DEFAULT_VIEWPORT_HEIGHT: "1000",
    });

    expect(config.headless).toBe(false);
    expect(config.timeoutMs).toBe(4500);
    expect(config.maxDownloadBytes).toBe(1234);
    expect(config.viewport).toEqual({ width: 1600, height: 1000 });
  });
});
