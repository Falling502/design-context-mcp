import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import sharp from "sharp";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = process.cwd();
const project = await mkdtemp(join(tmpdir(), "lanhu-code-rules-smoke-"));
await mkdir(join(project, "src/pages"), { recursive: true });
await writeFile(join(project, "design-code-rules.json"), JSON.stringify({ structure: { maxPageLines: 100 } }, null, 2));
await writeFile(join(project, "src/pages/Home.tsx"), `export function Home(){return <article data-design-role="card"><h2 data-design-role="title" style={{position:'absolute'}}>Title</h2><img data-design-role="decoration" data-position-reason="card edge artwork" style={{position:'absolute'}} /></article>}`);

const client = new Client({ name: "lanhu-code-rules-smoke", version: "1" });
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(root, "dist/index.js")], env: { ...process.env, LANHU_PROJECT_ROOT: root, LANHU_HEADLESS: "true" }, stderr: "pipe" });
let stderr = "";
transport.stderr?.on("data", chunk => { stderr += chunk.toString(); });
try {
  await client.connect(transport);
  const rules = await client.callTool({ name: "design_get_code_rules", arguments: { projectPath: project, target: "web" } });
  const audit = await client.callTool({ name: "design_audit_code", arguments: { projectPath: project, target: "web" } });
  const auditText = audit.content.find(item => item.type === "text")?.text;
  const report = auditText ? JSON.parse(auditText) : undefined;
  if (!report || report.status !== "failed" || !report.issues.some(issue => issue.code === "CONTENT_ABSOLUTE")) throw new Error("规则检查没有识别卡片内容的绝对定位");
  const pixel = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#ace" } }).png().toBuffer();
  const imagePath = join(project, "image.png"); await writeFile(imagePath, pixel);
  const compare = await client.callTool({ name: "design_compare_implementation", arguments: { referencePath: imagePath, implementationPath: imagePath, sourceProjectPath: project, useVisionJudge: false } });
  const comparison = JSON.parse(compare.content.find(item => item.type === "text").text);
  if (comparison.metrics.similarity !== 100 || comparison.codeAudit.status !== "failed" || comparison.status !== "failed") throw new Error("相同输入图像没有独立保留源码违规失败状态");
  await writeFile(join(project, "src/pages/Home.tsx"), `export function Home(){return <article data-design-role="card" style={{display:'grid'}}><h2>Title</h2><img data-design-role="decoration" data-position-reason="card edge artwork" style={{position:'absolute'}} /></article>}`);
  const fixed = await client.callTool({ name: "design_audit_code", arguments: { projectPath: project, target: "web" } });
  const fixedReport = JSON.parse(fixed.content.find(item => item.type === "text").text);
  if (fixedReport.status !== "passed" || fixedReport.coverage.positions.unexplained !== 0) throw new Error("修正样例未通过静态规则检查");
  const output = join(root, ".lanhu", "acceptance", `code-rules-${new Date().toISOString().replaceAll(/[:.]/g, "-")}.json`);
  await mkdir(join(root, ".lanhu", "acceptance"), { recursive: true });
  await writeFile(output, JSON.stringify({ rules, audit: report, comparison, fixed: fixedReport, stderr }, null, 2));
  console.log(JSON.stringify({ status: "passed", report: output, bad: report.status, fixed: fixedReport.status, sameImageSimilarity: comparison.metrics.similarity, combinedStatus: comparison.status, visualReport: comparison.files.viewer, issueCodes: report.issues.map(issue => issue.code) }));
} finally {
  await client.close().catch(() => {});
  if (dirname(project) !== resolve(tmpdir()) || !basename(project).startsWith("lanhu-code-rules-smoke-")) throw new Error("临时项目路径校验失败，保留文件");
  await rm(project, { recursive: true, force: true });
}
