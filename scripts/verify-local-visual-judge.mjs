// Runs the production stdio MCP against a local, synthetic UI pair and Ollama.
// No design platform, remote API, or user project files are used.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = fileURLToPath(new URL("../", import.meta.url));
const model = process.env.LANHU_VISUAL_JUDGE_MODEL || "llava:7b";
const apiStyle = process.env.LANHU_VISUAL_JUDGE_API_STYLE || "ollama";
const baseUrl = process.env.LANHU_VISUAL_JUDGE_BASE_URL || (apiStyle === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:11434/v1");
const timeoutMs = Number(process.env.LANHU_VISUAL_JUDGE_TIMEOUT_MS || 180_000);
const folder = join(root, ".lanhu/acceptance", `local-visual-judge-${new Date().toISOString().replace(/[:.]/g, "-")}`);
await mkdir(folder, { recursive: true });
const svg = (image) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="320"><rect width="512" height="320" fill="#f5f7fb"/><text x="24" y="34" font-family="Arial" font-size="22" font-weight="700">Workspace benefits</text><rect x="24" y="64" width="464" height="190" rx="18" fill="${image ? "url(#g)" : "#e8ecff"}"/><text x="48" y="123" font-family="Arial" font-size="27" font-weight="700">Member access</text><text x="48" y="163" font-family="Arial" font-size="18">Continue to your workspace</text>${image ? '<circle cx="450" cy="88" r="74" fill="#7c92f0" opacity=".48"/><path d="M24 225 Q230 110 488 220" fill="none" stroke="white" stroke-width="13"/>' : ""}<text x="24" y="290" font-family="Arial" font-size="13" fill="#65718a">Local visual judge fixture</text>${image ? '<defs><linearGradient id="g"><stop stop-color="#dbeeff"/><stop offset="1" stop-color="#eee7ff"/></linearGradient></defs>' : ""}</svg>`;
const referencePath = join(folder, "reference.png");
await sharp(Buffer.from(svg(true))).png().toFile(referencePath);
const server = createServer((req, res) => {
  if (req.url === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:0;font:22px Arial,sans-serif;color:#101828;background:#f5f7fb}h1{margin:18px 24px;font-size:22px}.card{height:190px;margin:0 24px;border-radius:18px;background:#e8ecff;padding:34px 24px}.card strong{display:block;font-size:27px;margin-bottom:12px}.card p{margin:0;font-size:18px;color:#53617b}</style><h1>Workspace benefits</h1><article class="card"><strong>Member access</strong><p>Continue to your workspace</p></article><small style="display:block;margin:36px 24px;color:#65718a;font-size:13px">Local visual judge fixture</small></html>`);
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const implementationUrl = `http://127.0.0.1:${server.address().port}/`;
const client = new Client({ name: "local-visual-judge-acceptance", version: "1" });
const env = {
  ...process.env,
  LANHU_PROJECT_ROOT: root,
  LANHU_VISUAL_JUDGE_ENABLED: "true",
  LANHU_VISUAL_JUDGE_API_STYLE: apiStyle,
  LANHU_VISUAL_JUDGE_BASE_URL: baseUrl,
  LANHU_VISUAL_JUDGE_MODEL: model,
  LANHU_VISUAL_JUDGE_TIMEOUT_MS: String(timeoutMs),
};
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist/index.js")], env, stderr: "pipe" });
let stderr = ""; transport.stderr?.on("data", data => { stderr += data; });
let result;
try {
  await client.connect(transport);
  const response = await client.callTool({ name: "design_compare_implementation", arguments: { referencePath, implementationUrl, viewport: { width: 512, height: 320 }, useVisionJudge: true } }, undefined, { timeout: timeoutMs + 30_000 });
  result = JSON.parse(response.content.find(item => item.type === "text").text);
  const judgeResponded = ["completed", "invalid-response"].includes(result.visualJudge?.status);
  const accepted = judgeResponded && result.visualJudge?.model && result.visualPassed === false;
  const identicalResponse = await client.callTool({ name: "design_compare_implementation", arguments: { referencePath, implementationPath: referencePath, useVisionJudge: true } }, undefined, { timeout: timeoutMs + 30_000 });
  const identical = JSON.parse(identicalResponse.content.find(item => item.type === "text").text);
  const calibration = { identicalImages: {judgeStatus: identical.visualJudge?.status, findings: identical.visualJudge?.findings, similarity: identical.metrics?.similarity}, note: "两个样例只用于暴露模型误判，不证明对真实项目的准确率。" };
  const report = { accepted, scope: "plumbing-only; model correctness is not certified", source: "local-synthetic-design-and-browser-ui; no external images", modelRequested: model, apiStyle, baseUrl, responseIsError: Boolean(response.isError), result, calibration, identical };
  const reportPath = join(folder, "report.json"); await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ accepted, scope: "plumbing-only; model correctness is not certified", status: result.status, judgeStatus: result.visualJudge?.status, model: result.visualJudge?.model, summary: result.visualJudge?.summary, findings: result.visualJudge?.findings, visualSimilarity: result.metrics?.similarity, calibration, reportPath }, null, 2));
  if (!accepted) process.exitCode = 1;
} catch (error) {
  const report = { accepted: false, scope: "plumbing-only; model correctness is not certified", modelRequested: model, apiStyle, baseUrl, error: error instanceof Error ? error.message : String(error), stderr };
  await writeFile(join(folder, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  await new Promise(resolve => server.close(resolve));
  await writeFile(join(folder, "runtime.log"), stderr);
}
