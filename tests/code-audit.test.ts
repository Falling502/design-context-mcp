import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { auditCode } from "../src/code-rules/audit.js";
import { DEFAULT_CODE_RULES, loadCodeRules } from "../src/code-rules/config.js";
import { registerCodeTools } from "../src/code-rules/tools.js";
import { loadConfig } from "../src/config.js";
import { auditImplementation } from "../src/implementation-guide.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function project(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "design-code-")); roots.push(root);
  for (const [file, text] of Object.entries(files)) { const path = join(root, file); await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); }
  return root;
}
const codes = (report: Awaited<ReturnType<typeof auditCode>>) => report.issues.map(issue => issue.code);
describe("deterministic code rules", () => {
  it("flags positioned card content at source lines but allows documented decoration; strings and comments are not code", async () => {
    const root = await project({ "src/pages/Home.tsx": `// style={{position:'absolute'}} is documentation
const example = "position: absolute";
export function Home() { return <article data-design-role="card">
  <h2 data-design-role="title" style={{position:'absolute', top:20}}>Title</h2>
  <img data-design-role="decoration" data-position-reason="overlays the card edge" style={{position:'absolute'}} />
</article>; }` });
    const report = await auditCode({ projectPath: root });
    expect(report.status).toBe("failed");
    expect(report.issues.find(issue => issue.code === "CONTENT_ABSOLUTE")).toMatchObject({ file: "src/pages/Home.tsx", line: 4 });
    expect(report.coverage.positions).toMatchObject({ total: 2, unexplained: 1 });
    expect(codes(report)).not.toContain("SOURCE_PARSE_ERROR");
  });

  it("checks Vue CSS with real offsets and design mapping; media queries and documented layers are accepted", async () => {
    const root = await project({ "src/Card.vue": `<template><article class="card" data-design-node-id="1:2" data-design-role="card"><img class="badge" /></article></template>
<script setup lang="ts">const text: string = 'position:absolute';</script>
<style>
/* design-node: 1:2; role: card; layout: grid */
.card { display:grid; padding:16px; }
/* role: badge; reason: card corner overlay */
.badge { position:absolute; right:0; }
@media(max-width:400px){.card {padding:8px}}
@media(min-width:800px){.card {padding:24px}}
</style>` });
    const report = await auditCode({ projectPath: root });
    expect(report.coverage.positions).toMatchObject({ total: 1, unexplained: 0 });
    expect(codes(report)).not.toContain("CSS_OVERRIDE_CHAIN");
    expect(codes(report)).not.toContain("POSITION_UNEXPLAINED");
    expect(codes(report)).not.toContain("SOURCE_PARSE_ERROR");
    const file = join(root, "src/Card.vue");
    await writeFile(file, (await readFile(file, "utf8")).replace("display:grid", "position:absolute"));
    expect((await auditCode({ projectPath: root })).issues.find(issue => issue.code === "CONTENT_ABSOLUTE")).toMatchObject({ file: "src/Card.vue", line: 5 });
  });

  it("retains WXML self-closing siblings and checks valid subpackages instead of demanding HTML or React", async () => {
    const root = await project({
      "pages/home/index.wxml": `<view><image src="/a.png"/><image src="/b.png"/><text>Title</text></view>`,
      "pages/home/index.wxss": `/* role: background; reason: original artwork beneath content */\n.art {position:absolute;inset:0;}`,
      "app.json": JSON.stringify({ pages: ["pages/home/index", "pages/account/index"], subPackages: [{ root: "packageDetail", pages: ["index"] }] }),
      "design-code-rules.json": JSON.stringify({ layout: { maxTemplateDepth: 3 } }),
    });
    const report = await auditCode({ projectPath: root, target: "wechat-miniprogram" });
    expect(report.status).toBe("passed");
    expect(report.files).toHaveLength(3);
    await writeFile(join(root, "app.json"), JSON.stringify({ pages: ["a", "b"], subPackages: [] }));
    expect(codes(await auditCode({ projectPath: root, target: "wechat-miniprogram" }))).toContain("SUBPACKAGES_REVIEW");
  });

  it("finds source structural issues, duplicate selectors, deep selectors, repeated values and mapped styles without comments", async () => {
    const card = '<section class="metric"><header><h2>Title</h2></header><p><span>Body</span></p></section>';
    const root = await project({
      "pages/home/Home.vue": `<template><main>${card}${card}</main></template>\n<style>\n.a .b .c .d .e {color:red}\n.x {color:red}\n.y {color:red}\n.x {padding:8px}\n.x {margin:2px}\n</style>`,
      "src/Mapped.vue": `<template><p class="title" data-design-node-id="2:3">Title</p></template><style>.title{font-size:16px}</style>`,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`src/scripts/task${index}.ts`, "export const value = 1;"])),
      "design-code-rules.json": JSON.stringify({ structure: { maxPageLines: 3 } }),
    });
    const report = await auditCode({ projectPath: root });
    expect(codes(report)).toEqual(expect.arrayContaining(["PAGE_TOO_LARGE", "REPEATED_MARKUP", "DEEP_SELECTOR", "CSS_OVERRIDE_CHAIN", "REPEATED_STYLE_VALUE", "DESIGN_COMMENT_MISSING", "FLAT_SCRIPT_FOLDER"]));
    expect(report.issues.every(issue => issue.line > 0 && issue.column > 0 && issue.suggestion)).toBe(true);
  });

  it("flags eager multi-route imports without penalizing lazy routes or single-page applications", async () => {
    const root = await project({ "src/router.tsx": `import A from './pages/A'; import B from './pages/B'; export const routes = [{path:'/a', component:A}, {path:'/b', component:B}];` });
    expect(codes(await auditCode({ projectPath: root }))).toContain("ROUTE_EAGER_IMPORT");
    await writeFile(join(root, "src/router.tsx"), `export const routes = [{path:'/a', component:() => import('./pages/A')}, {path:'/b', component:() => import('./pages/B')}];`);
    expect(codes(await auditCode({ projectPath: root }))).not.toContain("ROUTE_EAGER_IMPORT");
  });

  it("checks App and app-router page size without treating a nested utility as a page", async () => {
    const body = "export {};\n".repeat(6);
    const root = await project({ "src/App.tsx": body, "src/app/home/page.tsx": body, "pages/home/utils/helpers.ts": body, "design-code-rules.json": JSON.stringify({ structure: { maxPageLines: 3 } }) });
    const report = await auditCode({ projectPath: root });
    expect(report.issues.filter(issue => issue.code === "PAGE_TOO_LARGE").map(issue => issue.file)).toEqual(["src/App.tsx", "src/app/home/page.tsx"]);
  });

  it("does not let a decoration comment override an explicit card-content role", async () => {
    const root = await project({ "src/Card.vue": '<template><p class="body" data-design-role="card-content">Content</p></template><style>/* role: decoration; reason: overlay */\n.body {position:absolute}</style>' });
    expect(codes(await auditCode({ projectPath: root }))).toEqual(expect.arrayContaining(["CONTENT_ABSOLUTE", "POSITION_ROLE_CONFLICT"]));
  });

  it("uses the closest role annotation when older design notes precede it", async () => {
    const root = await project({ "src/controls.css": "/* design-node: 1:2; role: 轮播按钮; layout: local overlay */\n/* role: overlay; reason: carousel control overlays content */\n.arrow {position:absolute}" });
    expect((await auditCode({ projectPath: root })).coverage.positions.unexplained).toBe(0);
  });

  it("rejects malformed or escaping config rather than silently disabling rules", async () => {
    const root = await project({ "src/Home.ts": "export {};", "design-code-rules.json": "{" });
    await expect(loadCodeRules(root)).rejects.toThrow("未静默");
    for (const invalid of [{ scan: { roots: ["../outside"] } }, { styles: { typo: false } }, { layout: { maxTemplateDepth: 0 } }, { layout: { allowedPositionRoles: ["card"] } }]) {
      await writeFile(join(root, "design-code-rules.json"), JSON.stringify(invalid));
      await expect(loadCodeRules(root)).rejects.toThrow("代码规则配置无效");
    }
  });

  it("marks parse errors, unsupported preprocessors, limits and empty scans honestly; never reads external junctions", async () => {
    const root = await project({ "src/bad.tsx": "const = <div>", "src/main.scss": "$color:red; .x {color:$color}", "node_modules/bad.ts": "const =" });
    const outside = await project({ "secret.ts": "const =" });
    await symlink(outside, join(root, "linked"), "junction");
    const report = await auditCode({ projectPath: root });
    expect(report.status).toBe("failed");
    expect(codes(report)).toEqual(expect.arrayContaining(["SOURCE_PARSE_ERROR", "STYLE_DIALECT_UNVERIFIED"]));
    expect(report.files.map(file => file.file)).toEqual(["src/bad.tsx", "src/main.scss"]);
    expect(report.skipped).toContainEqual({ file: "linked", reason: "symbolic-link" });
    await writeFile(join(root, "design-code-rules.json"), JSON.stringify({ scan: { maxFiles: 1 } }));
    expect((await auditCode({ projectPath: root })).coverage.limited).toBe(true);
    expect((await auditCode({ projectPath: await project({}) })).status).toBe("not-checked");
  });

  it("uses frozen rules, reports drift and exposes a read-only registered MCP tool with persistent evidence", async () => {
    const root = await project({ "src/Card.tsx": `export const Card = () => <article data-design-role="card" style={{position:'absolute'}}>Body</article>;`, "design-code-rules.json": JSON.stringify({ structure: { maxPageLines: 50 } }) });
    const drift = await auditCode({ projectPath: root, rulesSnapshot: DEFAULT_CODE_RULES });
    expect(codes(drift)).toContain("RULES_DRIFT");
    const evidenceRoot = await project({});
    const before = await readdir(root), textBefore = await readFile(join(root, "src/Card.tsx"), "utf8");
    const server = new McpServer({ name: "code-rules-test", version: "1" });
    registerCodeTools(server, loadConfig({ LANHU_PROJECT_ROOT: evidenceRoot }));
    try {
      const tools = (server as any)._registeredTools;
      const rules = JSON.parse((await tools.design_get_code_rules.handler({ projectPath: root, target: "web" }, {})).content[0].text);
      expect(rules.rules.structure.maxPageLines).toBe(50);
      expect(rules.prompt.join(" ")).toContain("先提交组件树");
      const response = await tools.design_audit_code.handler({ projectPath: root, target: "web" }, {});
      const report = JSON.parse(response.content[0].text);
      expect(report.status).toBe("failed");
      expect(JSON.parse(await readFile(report.reportPath, "utf8")).files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(await readdir(root)).toEqual(before);
      expect(await readFile(join(root, "src/Card.tsx"), "utf8")).toBe(textBefore);
    } finally { await server.close(); }
  });

  it("uses the same role distinction in rendered DOM audits", () => {
    const element: any = { selector: ".art", designRole: "decoration", positionReason: "covers the card edge", tag: "img", text: "", depth: 1, childCount: 0, rect: {}, style: { position: "absolute" } };
    expect(auditImplementation([element], []).issues.some(issue => issue.code === "POSITION_REVIEW")).toBe(false);
    element.designRole = "card";
    expect(auditImplementation([element], []).issues.some(issue => issue.code === "CONTENT_ABSOLUTE" && issue.severity === "error")).toBe(true);
  });
});
