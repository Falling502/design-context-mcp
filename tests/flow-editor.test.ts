import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { startFlowEditor, type FlowEditor } from "../src/flow-editor.js";
import { buildFlowContext } from "../src/flow-context.js";
import { readFlow } from "../src/flow-store.js";
import { loadConfig } from "../src/config.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq1sAAAAASUVORK5CYII=", "base64");
const projectUrl = "https://lanhuapp.com/web/#/item/project/stage?pid=project-1";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "lanhu-editor-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const config = { ...loadConfig({ LANHU_PROJECT_ROOT: root }), flowDir: join(root, "flows") };
  const screenshot = vi.fn(() => { throw new Error("Screenshots are forbidden"); });
  const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
  const manager = {
    openPage: vi.fn(async () => ({ url: projectUrl, apiResponses: [
      { url: "https://lanhuapp.com/api/project/images", status: 200, json: { data: { images: [
        { id: "a", name: "首页", url: "https://alipic.lanhuapp.com/a.png" },
        { id: "b", name: "审核", url: "https://alipic.lanhuapp.com/b.png" },
      ] } } },
      { url: "https://lanhuapp.com/api/project/multi_info", status: 200, json: { result: { id: "project-1", name: "Demo" } } },
    ], close: async () => undefined, screenshot })),
    requestAsset,
  };
  const editor = await startFlowEditor({ manager: manager as any, config });
  cleanups.push(() => editor.close());
  const api = async (route: string, body: unknown, origin = new URL(editor.url).origin) => {
    const response = await fetch(new URL(`api/${route}`, editor.url), { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  return { root, config, editor, api, requestAsset, screenshot, manager };
}
const draft = (revision: string | null = null) => ({
  projectId: "project-1", revision, description: "企业申报模块：校验完成后提交审核。",
  nodes: [{ pageId: "a", description: "展示申报入口和提交按钮。", position: { x: 123, y: 87 } }, { pageId: "b", description: "展示审核进度。", position: { x: 555, y: 200 } }],
  edges: [{ id: "edge-1", fromPageId: "a", toPageId: "b", label: "提交", condition: "资料完整", description: "校验成功后跳转审核页。" }],
});

describe("local interactive flow editor", () => {
  it("serves only verified original image bytes and persists notes, edges and node positions for AI", async () => {
    const { editor, api, config, screenshot } = await fixture();
    const html = await fetch(editor.url);
    expect(await html.text()).toContain("需求与业务逻辑");
    expect(await (await fetch(editor.url)).text()).toContain("AI 优化");
    expect(await (await fetch(editor.url)).text()).toContain("optimize-description");
    expect(await (await fetch(editor.url)).text()).toContain("AI 设置");
    expect(html.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    const loaded = await api("load", { projectUrl });
    expect(loaded.status).toBe(200);
    expect(loaded.data.sidebar.pages).toHaveLength(2);
    expect(loaded.data.thumbnailChecks).toHaveLength(2);
    const bytes = Buffer.from(await (await fetch(new URL("api/image/a", editor.url))).arrayBuffer());
    expect(bytes).toEqual(png);
    expect(loaded.data.thumbnailChecks.find((item: any) => item.pageId === "a").sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const saved = await api("save", draft());
    expect(saved.status).toBe(200);
    const flow = await readFlow(config.flowDir, "project-1");
    expect(flow.nodes[0]).toMatchObject({ description: "展示申报入口和提交按钮。", position: { x: 123, y: 87 } });
    expect(flow.edges).toHaveLength(1);
    const context = buildFlowContext(flow);
    expect(context.developmentContext).toContain("企业申报模块");
    expect(context.developmentContext).toContain("展示申报入口");
    expect(context.developmentContext).toContain("资料完整");
    expect(context.developmentContext).toContain("校验成功后跳转");
    const reopened = await api("load", { projectUrl });
    expect(reopened.data.flow.nodes[0].position).toEqual({ x: 123, y: 87 });
    expect(reopened.data.revision).toBe(saved.data.revision);
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("rejects stale saves and failed originals without changing the existing flow", async () => {
    const { api, requestAsset } = await fixture();
    await api("load", { projectUrl });
    const saved = await api("save", draft());
    const before = await readFile(saved.data.path, "utf8");
    expect((await api("save", draft())).status).toBe(409);
    expect(await readFile(saved.data.path, "utf8")).toBe(before);
    requestAsset.mockResolvedValue({ status: 403, contentType: "text/html", body: Buffer.from("forbidden") });
    const failed = await api("save", { ...draft(saved.data.revision), description: "must not overwrite" });
    expect(failed.status).toBe(400);
    expect(failed.data.code).toBe("THUMBNAIL_UNAVAILABLE");
    expect(await readFile(saved.data.path, "utf8")).toBe(before);
  });

  it("rejects missing images during extraction and blocks unknown nodes and cross-origin writes", async () => {
    const { api, requestAsset, editor, config } = await fixture();
    expect((await api("load", { projectUrl }, "https://example.com")).status).toBe(403);
    requestAsset.mockResolvedValueOnce({ status: 200, contentType: "image/png", body: Buffer.from("invalid") });
    const failed = await api("load", { projectUrl });
    expect(failed.status).toBe(400);
    expect(failed.data.sidebar).toBeUndefined();
    expect(failed.data.code).toBe("THUMBNAIL_UNAVAILABLE");
    expect((await fetch(new URL("api/image/a", editor.url))).status).toBe(404);
    await api("load", { projectUrl });
    const invalid = draft(); invalid.nodes[0].pageId = "unknown";
    expect((await api("save", invalid)).status).toBe(400);
    expect((await readFlow(config.flowDir, "project-1")).nodes).toHaveLength(0);
  });

  it("supports a text-only requirement saved before selecting any pages", async () => {
    const { api } = await fixture();
    await api("load", { projectUrl });
    const result = await api("save", { ...draft(), nodes: [], edges: [], description: "先实现登录，再开发企业申报模块。" });
    expect(result.status).toBe(200);
    expect(result.data.context.developmentContext).toContain("先实现登录");
    expect(result.data.flow.nodes).toHaveLength(0);
  });

  it("optimizes a description without saving the flow", async () => {
    const upstream = await import("node:http").then(({ createServer }) => new Promise<{ server: import("node:http").Server; url: string }>((resolve) => {
      const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
          expect(request.url).toBe("/v1/chat/completions");
          expect(JSON.parse(body).messages[1].content).toContain("原始描述");
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ choices: [{ message: { content: "优化后的模块需求。" } }] }));
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve({ server, url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1` });
      });
    }));
    cleanups.push(() => new Promise<void>((resolve, reject) => upstream.server.close((error) => error ? reject(error) : resolve())));
    const root = await mkdtemp(join(tmpdir(), "lanhu-editor-ai-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const config = { ...loadConfig({ LANHU_PROJECT_ROOT: root }), flowDir: join(root, "flows"), aiBaseUrl: upstream.url, aiModel: "test-model", aiApiKey: "test-key" };
    const screenshot = vi.fn(() => { throw new Error("Screenshots are forbidden"); });
    const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
    const manager = { openPage: vi.fn(async () => ({ url: projectUrl, apiResponses: [
      { url: "https://lanhuapp.com/api/project/images", status: 200, json: { data: { images: [{ id: "a", name: "首页", url: "https://alipic.lanhuapp.com/a.png" }] } } },
      { url: "https://lanhuapp.com/api/project/multi_info", status: 200, json: { result: { id: "project-1", name: "Demo" } } },
    ], close: async () => undefined, screenshot })), requestAsset };
    const editor = await startFlowEditor({ manager: manager as any, config });
    cleanups.push(() => editor.close());
    const api = async (route: string, body: unknown) => {
      const response = await fetch(new URL(`api/${route}`, editor.url), { method: "POST", headers: { origin: new URL(editor.url).origin, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    await api("load", { projectUrl });
    const result = await api("optimize-description", { scope: "module", text: "原始描述" });
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ text: "优化后的模块需求。", model: "test-model" });
    expect((await api("context", { ...draft(), nodes: [], edges: [], description: "原始描述" })).data.developmentContext).toContain("原始描述");
  });

  it("lets a user save AI provider settings without returning the API key", async () => {
    const { editor, config } = await fixture();
    const origin = new URL(editor.url).origin;
    const get = await fetch(new URL("api/ai-settings", editor.url), { headers: { origin } });
    expect(get.status).toBe(200);
    expect(await get.json()).toMatchObject({ provider: "custom", baseUrl: "", model: "", apiKeyConfigured: false });
    const save = await fetch(new URL("api/ai-settings", editor.url), {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ provider: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", timeoutMs: 45000, apiKey: "local-secret" }),
    });
    expect(save.status).toBe(200);
    const result = await save.json();
    expect(result).toMatchObject({ provider: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", timeoutMs: 45000, apiKeyConfigured: true });
    expect(result.apiKey).toBeUndefined();
    expect(config.aiApiKey).toBeUndefined();
    expect(config.aiBaseUrl).toBe("https://api.deepseek.com/v1");
    expect(await readFile(config.aiSettingsFile!, "utf8")).not.toContain("local-secret");
    expect(await readFile(config.aiApiKeyFile!, "utf8")).toBe("local-secret\n");
  });
});
