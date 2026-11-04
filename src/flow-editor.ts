import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import type { BrowserManager } from "./browser.js";
import { optimizeDescription } from "./ai.js";
import { aiSettingsFromConfig, persistAiSettings } from "./ai-settings.js";
import type { AppConfig } from "./config.js";
import { editorHtml } from "./editor-ui.js";
import { errorToJson, McpError } from "./errors.js";
import { buildFlowContext } from "./flow-context.js";
import { flowThumbnailContent, type ThumbnailInfo } from "./flow-images.js";
import { readFlowSnapshot, writeFlowSnapshot, type FlowDocument } from "./flow-store.js";
import { assertTrustedPageUrl } from "./security.js";
import { extractSidebar } from "./sidebar.js";
import type { SidebarPage, SidebarSummary } from "./types.js";

const text = z.string().max(5_000).default("");
const draftSchema = z.object({
  projectId: z.string().min(1),
  revision: z.string().nullable(),
  description: z.string().max(10_000).default(""),
  nodes: z.array(z.object({
    pageId: z.string().min(1), description: text,
    position: z.object({ x: z.number().finite().min(0).max(12_000), y: z.number().finite().min(0).max(12_000) }),
  })).max(500),
  edges: z.array(z.object({
    id: z.string().min(1).max(200), fromPageId: z.string().min(1), toPageId: z.string().min(1),
    label: z.string().max(200).default(""), condition: z.string().max(1_000).default(""), description: text,
  })).max(2_000),
});
const aiSettingsSchema = z.object({
  provider: z.string().trim().max(40).default("custom"),
  baseUrl: z.string().trim().max(500).default(""),
  model: z.string().trim().max(200).default(""),
  timeoutMs: z.number().int().min(1_000).max(180_000).default(30_000),
  apiKey: z.string().max(1_000).optional(),
});
type Draft = z.infer<typeof draftSchema>;
type VerifiedImage = { body: Buffer; mimeType: string; check: Omit<ThumbnailInfo, "contentIndex"> };

export interface FlowEditor {
  url: string;
  close(): Promise<void>;
}

async function sidebarFromProject(manager: BrowserManager, projectUrl: string): Promise<SidebarSummary> {
  assertTrustedPageUrl(projectUrl);
  const page = await manager.openPage(projectUrl);
  try {
    const sidebar = extractSidebar({ pageUrl: page.url, responses: page.apiResponses });
    if (!sidebar.project.id || !page.apiResponses.some((response) => response.status >= 200 && response.status < 300 && response.url.includes("/api/project/"))) {
      throw new McpError("SIDEBAR_UNAVAILABLE", "没有读取到蓝湖项目的真实页面目录。", "检查链接、项目权限和已保存的登录态。");
    }
    if (!sidebar.pages.length) throw new McpError("SIDEBAR_UNAVAILABLE", "项目未返回可选择的页面。", "确认项目包含设计页面后重试。");
    return sidebar;
  } finally { await page.close(); }
}

async function loadImages(manager: BrowserManager, pages: SidebarPage[], sourceUrl: string, maxBytes: number): Promise<Map<string, VerifiedImage>> {
  const images = new Map<string, VerifiedImage>();
  let next = 0;
  let failed = false;
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, pages.length) }, async () => {
    while (!failed) {
      const index = next++;
      if (index >= pages.length) return;
      try {
        const result = await flowThumbnailContent(manager, [pages[index]], sourceUrl, maxBytes);
        const { contentIndex, ...check } = result.thumbnails[0];
        const image = result.content[0];
        images.set(pages[index].id, { body: Buffer.from(image.data, "base64"), mimeType: image.mimeType, check });
      } catch (error) { failed = true; throw error; }
    }
  }));
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return images;
}

function flowFromDraft(draft: Draft, sidebar: SidebarSummary): FlowDocument {
  const pages = new Map(sidebar.pages.map((page) => [page.id, page]));
  const nodeIds = new Set(draft.nodes.map((node) => node.pageId));
  const edgeIds = new Set(draft.edges.map((edge) => edge.id));
  if (nodeIds.size !== draft.nodes.length || edgeIds.size !== draft.edges.length) throw new McpError("FLOW_INVALID", "页面或连线 ID 重复。", "删除重复项后重试。");
  if (draft.projectId !== sidebar.project.id) throw new McpError("FLOW_INVALID", "当前草稿与已加载项目不一致。", "重新加载正确的项目。");
  for (const edge of draft.edges) {
    if (!nodeIds.has(edge.fromPageId) || !nodeIds.has(edge.toPageId)) throw new McpError("FLOW_INVALID", "连线引用了未选中的页面。", "先将两端页面加入画布。");
  }
  return {
    version: 2, project: { ...sidebar.project, provider: "lanhu" }, sourceUrl: sidebar.sourceUrl, updatedAt: new Date().toISOString(),
    description: draft.description.trim(),
    nodes: draft.nodes.map((node) => {
      const page = pages.get(node.pageId);
      if (!page) throw new McpError("PAGE_NOT_FOUND", `页面 ${node.pageId} 已不在当前蓝湖项目中。`, "重新加载项目并检查开发范围。");
      return { provider: "lanhu", projectId: sidebar.project.id, pageId: page.id, name: page.name, pageUrl: page.pageUrl, thumbnailUrl: page.thumbnailUrl,
        groupPath: [...page.groupPath], position: node.position, description: node.description.trim() };
    }),
    edges: draft.edges.map((edge) => ({ ...edge, label: edge.label.trim(), condition: edge.condition.trim(), description: edge.description.trim() })),
  };
}

async function bodyJson(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";", 1)[0] !== "application/json") throw new McpError("FLOW_INVALID", "请求必须使用 JSON。", "从本地流程编辑器重试。");
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 2 * 1024 * 1024) throw new McpError("FLOW_INVALID", "流程内容超过 2 MB。", "缩短文字说明后重试。");
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new McpError("FLOW_INVALID", "请求 JSON 无效。", "检查输入后重试。"); }
}

export async function startFlowEditor(options: { manager: BrowserManager; config: AppConfig; projectUrl?: string; port?: number }): Promise<FlowEditor> {
  if (options.projectUrl) assertTrustedPageUrl(options.projectUrl);
  const { manager, config } = options;
  const prefix = `/editor/${randomBytes(24).toString("base64url")}/`;
  let origin = "";
  let catalog: SidebarSummary | undefined;
  let images = new Map<string, VerifiedImage>();
  let queue = Promise.resolve();
  const serial = async <T>(work: () => Promise<T>): Promise<T> => {
    const previous = queue;
    let release!: () => void;
    queue = new Promise((resolve) => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  };
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(value));
  };
  const server = createServer((request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    void (async () => {
      if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin)) {
        json(response, 403, { message: "仅允许本机编辑器访问。" }); return;
      }
      const path = new URL(request.url || "/", origin).pathname;
      if (!path.startsWith(prefix)) { json(response, 404, { message: "编辑器地址无效。" }); return; }
      const route = path.slice(prefix.length);
      if (request.method === "GET" && !route) {
        const nonce = randomBytes(18).toString("base64url");
        response.setHeader("content-security-policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`);
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(editorHtml.replace("__SCRIPT_NONCE__", nonce)); return;
      }
      if (request.method === "GET" && route.startsWith("api/image/")) {
        const image = images.get(decodeURIComponent(route.slice("api/image/".length)));
        if (!image) { json(response, 404, { message: "没有已验证的页面原图，请重新加载项目。" }); return; }
        response.writeHead(200, { "content-type": image.mimeType, "content-length": image.body.length });
        response.end(image.body); return;
      }
      if (request.method === "GET" && route === "api/ai-settings") {
        json(response, 200, aiSettingsFromConfig(config)); return;
      }
      if (request.method !== "POST" || request.headers.origin !== origin) { json(response, 403, { message: "只接受编辑器发起的操作。" }); return; }
      const body = await bodyJson(request);
      await serial(async () => {
        if (route === "api/ai-settings") {
          const input = aiSettingsSchema.safeParse(body);
          if (!input.success) throw new McpError("AI_NOT_CONFIGURED", "AI 配置字段无效。", "检查接口地址、模型和超时时间后重试。", input.error.issues.map((issue) => issue.path.join(".")).join(", "));
          json(response, 200, await persistAiSettings(config, input.data));
          return;
        }
        if (route === "api/optimize-description") {
          const input = z.object({ scope: z.enum(["module", "page", "edge"]), text: z.string().trim().min(1).max(10_000) }).safeParse(body);
          if (!input.success) throw new McpError("FLOW_INVALID", "描述字段无效。", "填写描述后重试。", input.error.issues.map((issue) => issue.path.join(".")).join(", "));
          json(response, 200, await optimizeDescription({ config, scope: input.data.scope, text: input.data.text }));
          return;
        }
        if (route === "api/load") {
          const input = z.object({ projectUrl: z.string().url() }).safeParse(body);
          if (!input.success) throw new McpError("INVALID_URL", "请输入完整蓝湖项目链接。", "粘贴蓝湖分享或页面 URL。");
          const sidebar = await sidebarFromProject(manager, input.data.projectUrl);
          const verified = await loadImages(manager, sidebar.pages, sidebar.sourceUrl, config.maxDownloadBytes);
          const snapshot = await readFlowSnapshot(config.flowDir, sidebar.project.id);
          for (const node of snapshot.flow.nodes) {
            if (!verified.has(node.pageId)) throw new McpError("PAGE_NOT_FOUND", `已保存流程中的页面 ${node.pageId} 不在当前目录中。`, "检查项目链接，已有流程未修改。");
          }
          const pageMap = new Map(sidebar.pages.map((page) => [page.id, page]));
          const flow = { ...snapshot.flow, project: sidebar.project, sourceUrl: sidebar.sourceUrl, nodes: snapshot.flow.nodes.map((node) => {
            const page = pageMap.get(node.pageId)!;
            return { ...node, name: page.name, pageUrl: page.pageUrl, thumbnailUrl: page.thumbnailUrl, groupPath: page.groupPath };
          }) };
          catalog = sidebar;
          images = verified;
          json(response, 200, { sidebar, flow, revision: snapshot.revision, thumbnailChecks: [...verified.values()].map((image) => image.check) });
          return;
        }
        if (route === "api/save" || route === "api/context") {
          if (!catalog) throw new McpError("FLOW_INVALID", "请先加载蓝湖项目。", "粘贴项目链接并点击加载。");
          const parsed = draftSchema.safeParse(body);
          if (!parsed.success) throw new McpError("FLOW_INVALID", "流程字段或文字长度无效。", "检查页面、连线和说明后重试。", parsed.error.issues.map((issue) => issue.path.join(".")).join(", "));
          // Refresh platform metadata and download every selected node before any write.
          const sidebar = await sidebarFromProject(manager, catalog.sourceUrl);
          const flow = flowFromDraft(parsed.data, sidebar);
          const selected = sidebar.pages.filter((page) => flow.nodes.some((node) => node.pageId === page.id));
          const verified = await loadImages(manager, selected, sidebar.sourceUrl, config.maxDownloadBytes);
          const context = buildFlowContext(flow);
          if (route === "api/context") { json(response, 200, context); return; }
          const saved = await writeFlowSnapshot(config.flowDir, flow, parsed.data.revision);
          for (const [id, image] of verified) images.set(id, image);
          json(response, 200, { ...saved, context });
          return;
        }
        json(response, 404, { message: "接口不存在。" });
      });
    })().catch((error: unknown) => {
      const payload = errorToJson(error);
      json(response, error instanceof McpError && error.code === "FLOW_CONFLICT" ? 409 : 400, payload);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port || 0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local editor did not receive a TCP port");
  origin = `http://127.0.0.1:${address.port}`;
  let closed = false;
  return {
    url: `${origin}${prefix}${options.projectUrl ? `?projectUrl=${encodeURIComponent(options.projectUrl)}` : ""}`,
    async close() {
      if (closed) return;
      closed = true;
      await queue;
      await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
      images.clear();
    },
  };
}
