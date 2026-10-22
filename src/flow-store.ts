import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { McpError } from "./errors.js";
import { assertInsideDirectory } from "./security.js";
import type { DesignPage, DesignProviderId } from "./providers/types.js";
import type { SidebarPage } from "./types.js";

export interface FlowProject {
  id: string;
  provider?: DesignProviderId;
  teamId?: string;
  name?: string;
}

export interface FlowNode {
  provider: DesignProviderId;
  projectId: string;
  pageId: string;
  name: string;
  pageUrl: string;
  thumbnailUrl?: string;
  groupPath: string[];
  description?: string;
  position?: { x: number; y: number };
}

export interface FlowEdge {
  id: string;
  fromPageId: string;
  toPageId: string;
  fromProvider?: DesignProviderId;
  fromProjectId?: string;
  toProvider?: DesignProviderId;
  toProjectId?: string;
  label?: string;
  description?: string;
  condition?: string;
}

export interface FlowDocument {
  version: 2;
  project: FlowProject;
  sourceUrl: string;
  updatedAt: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  description?: string;
}

export interface FlowEdgeOptions {
  label?: string;
  description?: string;
  condition?: string;
  replace?: boolean;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function validPageUrl(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function createEmptyFlow(project: FlowProject, sourceUrl: string): FlowDocument {
  return {
    version: 2,
    project: { ...project, provider: project.provider || "lanhu" },
    sourceUrl,
    updatedAt: new Date().toISOString(),
    nodes: [],
    edges: [],
  };
}

export function flowFilePath(flowDir: string, projectId: string, provider: DesignProviderId = "lanhu"): string {
  const prefix = provider === "lanhu" ? "" : `${provider}_`;
  const filename = /^[A-Za-z0-9_-]+$/.test(projectId) && projectId.length > 0
    ? `${prefix}${projectId}.json`
    : `${prefix}${createHash("sha256").update(`${provider}:${projectId}`).digest("hex").slice(0, 12)}.json`;
  return assertInsideDirectory(join(flowDir, filename), flowDir);
}

function parseFlow(value: unknown, projectId: string): FlowDocument {
  if (!value || typeof value !== "object") throw new McpError("FLOW_INVALID", "本地流程文件不是有效 JSON 对象。", "修复或移走该流程文件后重试。");
  const record = value as Record<string, unknown>;
  const project = record.project;
  const nodes = record.nodes;
  const edges = record.edges;
  if ((record.version !== 1 && record.version !== 2) || !project || typeof project !== "object" || !Array.isArray(nodes) || !Array.isArray(edges) || typeof record.sourceUrl !== "string" || typeof record.updatedAt !== "string") {
    throw new McpError("FLOW_INVALID", "本地流程文件版本或字段无效。", "修复或移走该流程文件后重试。");
  }
  const projectRecord = project as Record<string, unknown>;
  if (record.description !== undefined && typeof record.description !== "string") throw new McpError("FLOW_INVALID", "模块开发说明必须是文字。", "检查本地流程文件。");
  if (projectRecord.id !== projectId || typeof projectRecord.id !== "string") {
    throw new McpError("FLOW_INVALID", "本地流程文件项目 ID 不匹配。", "修复或移走该流程文件后重试。");
  }
  const provider: DesignProviderId = projectRecord.provider === "figma" || projectRecord.provider === "mockplus" ? projectRecord.provider : "lanhu";
  for (const node of nodes) {
    if (!node || typeof node !== "object") throw new McpError("FLOW_INVALID", "本地流程节点无效。", "修复或移走该流程文件后重试。");
    const item = node as Record<string, unknown>;
    if (typeof item.pageId !== "string" || typeof item.name !== "string" || !validPageUrl(item.pageUrl) || !Array.isArray(item.groupPath) || item.groupPath.some((part) => typeof part !== "string")) {
      throw new McpError("FLOW_INVALID", "本地流程节点字段无效。", "修复或移走该流程文件后重试。");
    }
    if (item.description !== undefined && typeof item.description !== "string") throw new McpError("FLOW_INVALID", "页面说明必须是文字。", "检查流程文件。");
    if (item.position !== undefined) {
      const position = item.position as Record<string, unknown>;
      if (!position || typeof position.x !== "number" || !Number.isFinite(position.x) || typeof position.y !== "number" || !Number.isFinite(position.y)) throw new McpError("FLOW_INVALID", "页面位置无效。", "检查流程文件。");
    }
  }
  for (const edge of edges) {
    if (!edge || typeof edge !== "object") throw new McpError("FLOW_INVALID", "本地流程连线无效。", "修复或移走该流程文件后重试。");
    const item = edge as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.fromPageId !== "string" || typeof item.toPageId !== "string") {
      throw new McpError("FLOW_INVALID", "本地流程连线字段无效。", "修复或移走该流程文件后重试。");
    }
  }
  const migrated = JSON.parse(JSON.stringify(value)) as FlowDocument & { version: 1 | 2 };
  migrated.version = 2;
  migrated.project = { ...migrated.project, provider };
  migrated.nodes = migrated.nodes.map((node) => ({ ...node, provider: node.provider || provider, projectId: node.projectId || projectId }));
  migrated.edges = migrated.edges.map((edge) => ({
    ...edge,
    fromProvider: edge.fromProvider || provider,
    fromProjectId: edge.fromProjectId || projectId,
    toProvider: edge.toProvider || provider,
    toProjectId: edge.toProjectId || projectId,
  }));
  return migrated;
}

export async function readFlow(flowDir: string, projectId: string, provider: DesignProviderId = "lanhu"): Promise<FlowDocument> {
  const path = flowFilePath(flowDir, projectId, provider);
  try {
    const text = await readFile(path, "utf8");
    try {
      return parseFlow(JSON.parse(text), projectId);
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError("FLOW_INVALID", "本地流程文件无法解析。", "修复或移走该流程文件后重试。", error instanceof Error ? error.message : undefined);
    }
  } catch (error) {
    if (error instanceof McpError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return createEmptyFlow({ id: projectId, provider }, "");
    throw new McpError("FLOW_INVALID", "读取本地流程文件失败。", "检查流程目录权限后重试。", error instanceof Error ? error.message : undefined);
  }
}

export async function readFlowSnapshot(flowDir: string, projectId: string, provider: DesignProviderId = "lanhu"): Promise<{ flow: FlowDocument; revision: string | null }> {
  try {
    const bytes = await readFile(flowFilePath(flowDir, projectId, provider));
    let value: unknown;
    try { value = JSON.parse(bytes.toString("utf8")); }
    catch { throw new McpError("FLOW_INVALID", "本地流程文件无法解析。", "修复该文件后重试。"); }
    return { flow: parseFlow(value, projectId), revision: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { flow: createEmptyFlow({ id: projectId, provider }, ""), revision: null };
    throw error;
  }
}

export async function writeFlowSnapshot(flowDir: string, flow: FlowDocument, expectedRevision?: string | null): Promise<{ path: string; flow: FlowDocument; revision: string }> {
  const path = flowFilePath(flowDir, flow.project.id, flow.project.provider || "lanhu");
  const stem = basename(path, ".json");
  const temporaryPath = assertInsideDirectory(join(flowDir, `.${stem}.${randomUUID()}.tmp`), flowDir);
  const document: FlowDocument = { ...flow, updatedAt: new Date().toISOString() };
  const bytes = `${JSON.stringify(document, null, 2)}\n`;
  let lock: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await mkdir(flowDir, { recursive: true });
    try { lock = await open(`${path}.lock`, "wx"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new McpError("FLOW_CONFLICT", "另一个操作正在保存此流程。", "稍后重新加载流程再保存。");
      throw error;
    }
    if (expectedRevision !== undefined && (await readFlowSnapshot(flowDir, flow.project.id, flow.project.provider || "lanhu")).revision !== expectedRevision) {
      throw new McpError("FLOW_CONFLICT", "流程已被其他窗口或工具修改，未覆盖已有文件。", "重新加载流程后再保存。");
    }
    await writeFile(temporaryPath, bytes, { encoding: "utf8", flag: "wx" });
    await rename(temporaryPath, path);
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError("FLOW_WRITE_FAILED", "本地流程文件写入失败。", "检查流程目录权限和磁盘空间后重试。", error instanceof Error ? error.message : undefined);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
    if (lock) {
      await lock.close();
      await unlink(`${path}.lock`);
    }
  }
  return { path, flow: document, revision: createHash("sha256").update(bytes).digest("hex") };
}

export async function writeFlow(flowDir: string, flow: FlowDocument, expectedRevision?: string | null): Promise<string> {
  return (await writeFlowSnapshot(flowDir, flow, expectedRevision)).path;
}

function pageIdentity(page: SidebarPage | DesignPage, flow: FlowDocument): { provider: DesignProviderId; projectId: string } {
  const candidate = page as Partial<DesignPage>;
  return { provider: candidate.provider || flow.project.provider || "lanhu", projectId: candidate.projectId || flow.project.id };
}

function nodeFromPage(page: SidebarPage | DesignPage, identity: { provider: DesignProviderId; projectId: string }): FlowNode {
  return {
    provider: identity.provider,
    projectId: identity.projectId,
    pageId: page.id,
    name: page.name,
    pageUrl: page.pageUrl,
    ...(page.thumbnailUrl ? { thumbnailUrl: page.thumbnailUrl } : {}),
    groupPath: [...page.groupPath],
  };
}

function edgeId(from: { provider: DesignProviderId; projectId: string; id: string }, to: { provider: DesignProviderId; projectId: string; id: string }, label?: string): string {
  return `e_${createHash("sha256").update(JSON.stringify([from.provider, from.projectId, from.id, to.provider, to.projectId, to.id, label || ""])).digest("hex").slice(0, 16)}`;
}

export function upsertFlowConnection(flow: FlowDocument, fromPage: SidebarPage | DesignPage, toPage: SidebarPage | DesignPage, options: FlowEdgeOptions = {}): FlowDocument {
  const nodes = [...flow.nodes];
  for (const page of [fromPage, toPage]) {
    const identity = pageIdentity(page, flow);
    const index = nodes.findIndex((node) => node.pageId === page.id && node.provider === identity.provider && node.projectId === identity.projectId);
    const node = nodeFromPage(page, identity);
    if (index < 0) nodes.push(node);
    else nodes[index] = { ...nodes[index], ...node };
  }
  const label = optionalText(options.label);
  const description = optionalText(options.description);
  const condition = optionalText(options.condition);
  const from = { ...pageIdentity(fromPage, flow), id: fromPage.id };
  const to = { ...pageIdentity(toPage, flow), id: toPage.id };
  const id = edgeId(from, to, label);
  const edge: FlowEdge = {
    id,
    fromPageId: fromPage.id,
    toPageId: toPage.id,
    fromProvider: from.provider,
    fromProjectId: from.projectId,
    toProvider: to.provider,
    toProjectId: to.projectId,
    ...(label ? { label } : {}),
    ...(description ? { description } : {}),
    ...(condition ? { condition } : {}),
  };
  const existingIndex = flow.edges.findIndex((item) => item.fromPageId === fromPage.id && item.toPageId === toPage.id && (item.fromProvider || flow.project.provider || "lanhu") === from.provider && (item.fromProjectId || flow.project.id) === from.projectId && (item.toProvider || flow.project.provider || "lanhu") === to.provider && (item.toProjectId || flow.project.id) === to.projectId && (item.label || "") === (label || ""));
  const edges = [...flow.edges];
  if (existingIndex >= 0) {
    if (options.replace === true) edges[existingIndex] = edge;
  } else edges.push(edge);
  return { ...flow, nodes, edges };
}
