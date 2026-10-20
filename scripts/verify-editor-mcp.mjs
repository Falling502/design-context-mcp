import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const runtimePath = process.argv[2];
assert(runtimePath, "Pass the runtime JSON of the isolated live editor used for the UI acceptance.");
const runtime = JSON.parse(await readFile(runtimePath, "utf8"));
const root = resolve(import.meta.dirname, "..");
const projectUrl = "https://lanhuapp.com/web/#/item/project/stage?pid=a37875cd-4283-4aaf-831a-a9b7f9fce158&tid=d35a1a1e-29e9-4214-9d35-ca097ef69f9c&see=all";
const client = new Client({ name: "editor-context-acceptance", version: "1.0.0" });
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(root, "dist/index.js")], cwd: root,
  env: { ...process.env, LANHU_PROJECT_ROOT: root, LANHU_FLOW_DIR: runtime.flowDir } });
let editorUrl;
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert(tools.some((tool) => tool.name === "lanhu_open_flow_editor"));
  const result = await client.callTool({ name: "lanhu_get_flow_context", arguments: { projectUrl, includeSidebar: false } });
  assert(!result.isError, result.content[0].text);
  const context = JSON.parse(result.content[0].text);
  assert.equal(context.pages.length, 3);
  assert.equal(context.edges.length, 2);
  for (const expected of ["交互验证示例", "页面自身的开发范围", "用户选择政策分类", "触发动作与数据传递", "点击一条政策"]) assert(context.developmentContext.includes(expected), expected);
  for (const thumbnail of context.thumbnails) {
    const original = await fetch(new URL(`api/image/${encodeURIComponent(thumbnail.pageId)}`, runtime.url));
    assert(original.ok);
    const body = Buffer.from(await original.arrayBuffer());
    assert.equal(createHash("sha256").update(body).digest("hex"), thumbnail.sha256);
    assert.equal(result.content[thumbnail.contentIndex].data, body.toString("base64"));
  }
  const first = await client.callTool({ name: "lanhu_open_flow_editor", arguments: { projectUrl } });
  assert(!first.isError, first.content[0].text);
  editorUrl = JSON.parse(first.content[0].text).url;
  const second = await client.callTool({ name: "lanhu_open_flow_editor", arguments: {} });
  assert(!second.isError, second.content[0].text);
  const reused = JSON.parse(second.content[0].text).url;
  assert.equal(new URL(editorUrl).origin + new URL(editorUrl).pathname, reused);
  assert((await (await fetch(editorUrl)).text()).includes('id="module-note"'));
  const screenshots = JSON.parse(await readFile(resolve(runtime.output, "runtime-check.json"), "utf8"));
  assert.equal(screenshots.screenshotCalls, 0);
  const report = { checkedAt: new Date().toISOString(), provider: "lanhu", mcpTools: tools.length, savedNodes: context.pages.length, savedEdges: context.edges.length,
    moduleNotes: true, pageNotes: true, edgeLabelsAndConditions: true, originalImageBytesMatch: true, platformScreenshotCalls: screenshots.screenshotCalls,
    editorToolStartsAndReusesLocalServer: true, flowDir: runtime.flowDir, uiScreenshot: resolve(root, "output/playwright/lanhu-flow-editor.png") };
  await writeFile(resolve(runtime.output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await client.close(); }
// The editor's lifetime belongs to the MCP process, so closing it must release HTTP.
await assert.rejects(fetch(editorUrl, { signal: AbortSignal.timeout(2_000) }));
