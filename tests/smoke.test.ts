import { describe, expect, it } from "vitest";

describe("project scaffold", () => {
  it("exposes the package name used by MCP clients", async () => {
    const pkg = await import("../package.json");
    expect(pkg.default.name).toBe("lanhu-mcp");
    expect(pkg.default.type).toBe("module");
  });
});
