import { describe, expect, it } from "vitest";
import { buildFlowContext } from "../src/flow-context.js";
import { createEmptyFlow, upsertFlowConnection } from "../src/flow-store.js";
import type { SidebarPage, SidebarSummary } from "../src/types.js";

const pages: SidebarPage[] = [
  { id: "page-a", name: "开始\"页", pageUrl: "https://lanhuapp.com/a", groupId: "g", groupPath: ["流程"], selected: false },
  { id: "page-b", name: "审核页", pageUrl: "https://lanhuapp.com/b", groupId: "g", groupPath: ["流程"], selected: false },
  { id: "page-c", name: "完成页", pageUrl: "https://lanhuapp.com/c", groupId: "g", groupPath: ["流程"], selected: false },
];
const sidebar: SidebarSummary = { sourceUrl: "source", stageUrl: "stage", project: { id: "p" }, activePageId: null, groups: [], pages, warnings: [] };

describe("flow context", () => {
  it("filters pages and edges and escapes Mermaid labels", () => {
    let flow = createEmptyFlow({ id: "p" }, "source");
    flow = upsertFlowConnection(flow, pages[0], pages[1], { label: "提交]", description: "通过校验后进入审核" });
    flow = upsertFlowConnection(flow, pages[1], pages[2], { label: "完成" });
    const context = buildFlowContext(flow, sidebar, ["page-a", "page-b"]);
    expect(context.mermaid).toContain("flowchart LR");
    expect(context.mermaid).toContain("提交\\]");
    expect(context.developmentContext).toContain("通过校验后进入审核");
    expect(context.mermaid).not.toContain("完成");
    expect(context.pages).toHaveLength(2);
  });
});
