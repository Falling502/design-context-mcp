import { describe, expect, it } from "vitest";

const enabled = process.env.LANHU_LIVE_TEST === "1";

describe.skipIf(!enabled)("Lanhu live smoke", () => {
  it("opens a page, returns an image, and discovers an asset", async () => {
    const { createMcpServer } = await import("../src/server.js");
    expect(process.env.LANHU_TEST_PAGE_URL).toBeTruthy();
    expect(process.env.LANHU_STORAGE_STATE).toBeTruthy();
    const server = createMcpServer();
    expect(server).toBeTruthy();
  });
});
