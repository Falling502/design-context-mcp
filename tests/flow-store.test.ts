import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmptyFlow, flowFilePath, readFlow, upsertFlowConnection, writeFlow } from "../src/flow-store.js";
import type { SidebarPage } from "../src/types.js";

const pageA: SidebarPage = { id: "page-a", name: "首页", pageUrl: "https://lanhuapp.com/page-a", groupId: "g", groupPath: ["主流程"], selected: false };
const pageB: SidebarPage = { id: "page-b", name: "审核", pageUrl: "https://lanhuapp.com/page-b", groupId: "g", groupPath: ["主流程"], selected: false };

describe("local Lanhu flow store", () => {
  it("creates a project-scoped file and keeps the same edge idempotent", () => {
    const flow = createEmptyFlow({ id: "project-1", teamId: "team-1", name: "Demo" }, "https://lanhuapp.com/project");
    const once = upsertFlowConnection(flow, pageA, pageB, { label: "提交", description: "通过校验后进入审核" });
    const twice = upsertFlowConnection(once, pageA, pageB, { label: "提交", description: "通过校验后进入审核" });
    expect(twice.edges).toHaveLength(1);
    expect(flowFilePath("D:/tmp/lanhu-flows", "project-1")).toBe(join("D:/tmp/lanhu-flows", "project-1.json"));
  });

  it("supports replace and preserves malformed files for diagnosis", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-flow-"));
    try {
      const path = flowFilePath(tempDir, "project-1");
      await writeFile(path, "{bad", "utf8");
      await expect(readFlow(tempDir, "project-1")).rejects.toMatchObject({ code: "FLOW_INVALID" });
      expect(await readFile(path, "utf8")).toBe("{bad");

      const flow = createEmptyFlow({ id: "project-1" }, "source");
      const first = upsertFlowConnection(flow, pageA, pageB, { label: "提交", description: "旧" });
      const second = upsertFlowConnection(first, pageA, pageB, { label: "提交", description: "新", replace: true });
      expect(second.edges).toHaveLength(1);
      expect(second.edges[0].description).toBe("新");

      const file = await writeFlow(tempDir, second);
      expect(file).toBe(path);
      expect((await readFlow(tempDir, "project-1")).edges).toHaveLength(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("migrates version one Lanhu files in memory", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-flow-v1-"));
    try {
      const path = flowFilePath(tempDir, "project-1");
      await writeFile(path, JSON.stringify({ version: 1, project: { id: "project-1" }, sourceUrl: "source", updatedAt: "2026-01-01T00:00:00.000Z", nodes: [{ pageId: "page-a", name: "首页", pageUrl: pageA.pageUrl, groupPath: [] }], edges: [] }), "utf8");
      const flow = await readFlow(tempDir, "project-1");
      expect(flow.version).toBe(2);
      expect(flow.project.provider).toBe("lanhu");
      expect(flow.nodes[0]).toMatchObject({ provider: "lanhu", projectId: "project-1" });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("includes provider and project identity in cross-platform edge IDs", () => {
    const figmaPage = { ...pageA, provider: "figma" as const, projectId: "shared", groupPath: [] };
    const mockplusPage = { ...pageB, provider: "mockplus" as const, projectId: "shared", groupPath: [] };
    const flow = createEmptyFlow({ id: "shared", provider: "figma" }, "source");
    const edge = upsertFlowConnection(flow, figmaPage, mockplusPage, { label: "下一步" }).edges[0];
    expect(edge.fromProvider).toBe("figma");
    expect(edge.toProvider).toBe("mockplus");
    expect(edge.id).not.toBe(upsertFlowConnection(flow, pageA, pageB, { label: "下一步" }).edges[0].id);
  });
});
