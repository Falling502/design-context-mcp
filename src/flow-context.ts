import { createHash } from "node:crypto";
import type { FlowDocument, FlowEdge } from "./flow-store.js";
import type { SidebarGroup, SidebarPage, SidebarSummary } from "./types.js";

export interface FlowSelection {
  project: FlowDocument["project"];
  pages: FlowPage[];
  groups: SidebarGroup[];
  edges: FlowEdge[];
  warnings: string[];
}

export type FlowPage = SidebarPage & { description?: string };

export interface FlowContext extends FlowSelection {
  description?: string;
  mermaid: string;
  developmentContext: string;
}

function pageNodeId(pageId: string): string {
  return `p_${createHash("sha256").update(pageId).digest("hex").slice(0, 12)}`;
}

function escapeMermaid(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("]", "\\]").replace(/\r?\n/g, "\\n");
}

function selectedIds(pageIds: string[] | undefined, pages: SidebarPage[], nodes: FlowDocument["nodes"]): Set<string> {
  if (pageIds && pageIds.length) return new Set(pageIds);
  if (pages.length) return new Set(pages.map((page) => page.id));
  return new Set(nodes.map((node) => node.pageId));
}

export function selectFlow(flow: FlowDocument, sidebar?: SidebarSummary, pageIds?: string[]): FlowSelection {
  const nodeMap = new Map(flow.nodes.map((node) => [node.pageId, node]));
  const sidebarPages = sidebar?.pages || [];
  const ids = selectedIds(pageIds, sidebarPages, flow.nodes);
  const pages: FlowPage[] = (sidebarPages.length ? sidebarPages : flow.nodes.map((node) => ({
    id: node.pageId,
    name: node.name,
    pageUrl: node.pageUrl,
    ...(node.thumbnailUrl ? { thumbnailUrl: node.thumbnailUrl } : {}),
    groupId: "flow",
    groupPath: node.groupPath,
    selected: false,
  }))).filter((page) => ids.has(page.id)).map((page) => ({ ...page, ...(nodeMap.get(page.id)?.description ? { description: nodeMap.get(page.id)!.description } : {}) }));
  const pageSet = new Set(pages.map((page) => page.id));
  const edges = flow.edges.filter((edge) => pageSet.has(edge.fromPageId) && pageSet.has(edge.toPageId));
  const warnings: string[] = [];
  for (const id of ids) if (!nodeMap.has(id) && sidebarPages.length && flow.nodes.length) warnings.push(`page ${id} has no saved flow node`);
  return {
    project: flow.project,
    pages,
    groups: sidebar?.groups || [],
    edges,
    warnings: [...(sidebar?.warnings || []), ...warnings],
  };
}

export function buildMermaid(pages: SidebarPage[], edges: FlowEdge[]): string {
  const lines = ["flowchart LR"];
  for (const page of pages) lines.push(`  ${pageNodeId(page.id)}["${escapeMermaid(page.name)}"]`);
  const pageSet = new Set(pages.map((page) => page.id));
  for (const edge of edges) {
    if (!pageSet.has(edge.fromPageId) || !pageSet.has(edge.toPageId)) continue;
    const label = [edge.label, edge.condition].filter(Boolean).join(" / ");
    lines.push(`  ${pageNodeId(edge.fromPageId)} -->${label ? `|${escapeMermaid(label)}|` : ""} ${pageNodeId(edge.toPageId)}`);
  }
  return lines.join("\n");
}

function pageDetails(page: FlowPage, incoming: FlowEdge[], outgoing: FlowEdge[]): string {
  const lines = [`页面：${page.name}`, `ID：${page.id}`, `链接：${page.pageUrl}`, `分组：${page.groupPath.join(" / ") || "未分组"}`];
  if (page.description) lines.push(`页面开发说明：${page.description}`);
  if (incoming.length) lines.push(`进入：${incoming.map((edge) => `${edge.label || "未命名"}${edge.condition ? `（条件：${edge.condition}）` : ""}${edge.description ? `：${edge.description}` : ""}`).join("；")}`);
  if (outgoing.length) lines.push(`离开：${outgoing.map((edge) => `${edge.label || "未命名"} → ${edge.toPageId}${edge.condition ? `（条件：${edge.condition}）` : ""}${edge.description ? `：${edge.description}` : ""}`).join("；")}`);
  return lines.join("\n");
}

export function buildDevelopmentContext(pages: FlowPage[], edges: FlowEdge[]): string {
  const blocks = pages.map((page) => pageDetails(
    page,
    edges.filter((edge) => edge.toPageId === page.id),
    edges.filter((edge) => edge.fromPageId === page.id),
  ));
  return blocks.join("\n\n");
}

export function buildFlowContext(flow: FlowDocument, sidebar?: SidebarSummary, pageIds?: string[]): FlowContext {
  const selection = selectFlow(flow, sidebar, pageIds);
  return {
    ...selection,
    ...(flow.description ? { description: flow.description } : {}),
    mermaid: buildMermaid(selection.pages, selection.edges),
    developmentContext: [flow.description ? `模块开发需求：\n${flow.description}` : "", buildDevelopmentContext(selection.pages, selection.edges)].filter(Boolean).join("\n\n"),
  };
}
