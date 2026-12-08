import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { assertWithin, codeRulesSchema, loadCodeRules, projectDirectory, rulesHash, type CodeRules, type CodeTarget } from "./config.js";
import { inspectMarkup, parseMarkup, parseScript } from "./markup.js";
import { inspectStyle } from "./styles.js";
import type { CodeIssue, SourceContext } from "./types.js";

const ignored = new Set(["node_modules", "dist", "unpackage", "miniprogram_npm"]);
const extensions = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".html", ".wxml", ".css", ".wxss", ".scss", ".less", ".sass"]);
const scripts = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const skip = (name: string, rules: CodeRules) => name.startsWith(".") || ignored.has(name) || rules.scan.excludeDirectories.includes(name);
const isSource = (path: string) => extensions.has(extname(path).toLowerCase()) && !/\.d\.[cm]?ts$|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path);
const isPage = (path: string) => /(?:^|\/)(?:pages|views)\//.test(path) && !/(?:^|\/)(?:components|services|utils|hooks)\//.test(path)
  || /(?:^|\/)App\.(?:vue|[jt]sx)$/.test(path) || /(?:^|\/)app\/(?:.*\/)?(?:page|layout)\.[jt]sx$/.test(path);
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function auditCode(input: { projectPath: string; target?: CodeTarget; rulesSnapshot?: CodeRules }) {
  const started = Date.now(), target = input.target || "web", projectPath = await projectDirectory(input.projectPath);
  const loaded = await loadCodeRules(projectPath);
  const rules = input.rulesSnapshot ? codeRulesSchema.parse(input.rulesSnapshot) : loaded.rules;
  const sha256 = rulesHash(rules), issues: CodeIssue[] = [], skipped: Array<{ file: string; reason: string }> = [];
  const paths = new Set<string>(), visited = new Set<string>();
  let entries = 0, limited = false;
  const walk = async (path: string) => {
    assertWithin(projectPath, path);
    const rel = relative(projectPath, path);
    if (rel.split(sep).some(part => skip(part, rules) && part !== "")) return;
    const info = await lstat(path);
    if (info.isSymbolicLink()) { skipped.push({ file: rel, reason: "symbolic-link" }); return; }
    const actual = await realpath(path); assertWithin(projectPath, actual);
    if (visited.has(actual)) return; visited.add(actual);
    if (info.isDirectory()) {
      for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (++entries > 50000 || paths.size >= rules.scan.maxFiles) { limited = true; return; }
        if (skip(entry.name, rules)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink() || isSource(entry.name)) await walk(join(path, entry.name));
      }
    } else if (isSource(path)) {
      if (info.size > rules.scan.maxFileBytes) skipped.push({ file: rel, reason: "file-size-limit" }); else paths.add(path);
    }
  };
  for (const path of rules.scan.roots) await walk(resolve(projectPath, path));
  // Platform entry manifests must be checked even if source roots only contain src/.
  if (target !== "web") {
    const manifest = join(projectPath, target === "wechat-miniprogram" ? "app.json" : "pages.json");
    const nested = join(projectPath, "src", basename(manifest));
    for (const path of [manifest, nested]) try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile() || info.size > rules.scan.maxFileBytes) skipped.push({ file: relative(projectPath, path), reason: "manifest-not-readable" }); else paths.add(path);
    } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  }
  const folders = new Map<string, string[]>(), files: Array<{ file: string; sha256: string; bytes: number; lines: number }> = [];
  const positionCounts = { total: 0, unexplained: 0 };
  let manifestChecked = false;
  for (const path of [...paths].sort()) {
    if ((await lstat(path)).isSymbolicLink()) { skipped.push({ file: relative(projectPath, path), reason: "symbolic-link" }); continue; }
    assertWithin(projectPath, await realpath(path));
    const bytes = await readFile(path), file = relative(projectPath, path).split(sep).join("/"), text = bytes.toString("utf8");
    if (bytes.length > rules.scan.maxFileBytes) { skipped.push({ file, reason: "file-size-limit" }); continue; }
    const lines = text.split(/\r?\n/).length;
    files.push({ file, sha256: digest(bytes), bytes: bytes.length, lines });
    const ctx: SourceContext = {
      file, text, target, rules, issues, positionCounts,
      add(code, severity, offset, message, suggestion, evidence) {
        const before = text.slice(0, Math.min(text.length, Math.max(0, offset))), line = before.split("\n").length, column = before.length - before.lastIndexOf("\n");
        issues.push({ code, severity, file, line, column, message, suggestion, ...(evidence ? { evidence } : {}) });
      },
    };
    const ext = extname(file).toLowerCase();
    if (scripts.has(ext)) folders.set(dirname(file), [...(folders.get(dirname(file)) || []), file]);
    if (isPage(file) && ![".css", ".wxss", ".scss", ".sass", ".less", ".json"].includes(ext) && lines > rules.structure.maxPageLines) ctx.add("PAGE_TOO_LARGE", "warning", 0, `页面文件 ${lines} 行，超过 ${rules.structure.maxPageLines}。`, "审查组件、服务和工具的职责，按业务拆分；行数本身不是架构质量结论。");
    if (ext === ".json") {
      manifestChecked = true;
      const parsed = ts.parseConfigFileTextToJson(file, text);
      if (parsed.error) ctx.add("MANIFEST_PARSE_ERROR", "error", 0, "页面/分包配置解析失败。", "修正入口 JSON/JSONC 后重新检查。");
      else if (rules.loading.requireSubpackages && Array.isArray(parsed.config?.pages) && parsed.config.pages.length >= 2 && ![parsed.config.subPackages, parsed.config.subpackages].some(value => Array.isArray(value) && value.some(pkg => typeof pkg?.root === "string" && Array.isArray(pkg.pages) && pkg.pages.length))) ctx.add("SUBPACKAGES_REVIEW", "warning", 0, "多页面入口未声明有效分包。", "按业务入口和包体积审查分包；小项目可说明不分包原因，构建后核对实际包大小。");
    } else if (scripts.has(ext)) {
      const roots = parseScript(ctx, { text, offset: 0, tsx: [".tsx", ".jsx", ".js"].includes(ext) });
      inspectMarkup(ctx, roots);
    } else if ([".vue", ".html", ".wxml"].includes(ext)) {
      const parsed = parseMarkup(ctx), scriptRoots = parsed.scripts.flatMap(chunk => parseScript(ctx, chunk));
      const all = inspectMarkup(ctx, [...parsed.roots, ...scriptRoots]);
      parsed.styles.forEach(chunk => inspectStyle(ctx, chunk, all));
    } else inspectStyle(ctx, { text, offset: 0, dialect: ext.slice(1) }, []);
  }
  for (const [folder, members] of folders) if (members.length > rules.structure.maxJsFilesPerFolder) issues.push({ code: "FLAT_SCRIPT_FOLDER", severity: "warning", file: members[0], line: 1, column: 1, message: `${folder} 包含 ${members.length} 个脚本，超过 ${rules.structure.maxJsFilesPerFolder}。`, suggestion: rules.structure.requireFeatureFolders ? "按页面/业务功能组织组件、服务和工具，优先沿用项目结构；不按文件数量机械分包。" : "审查文件职责和目录组织。", evidence: members.join(", ") });
  const ratio = positionCounts.total ? positionCounts.unexplained / positionCounts.total : 0;
  if (ratio > rules.layout.maxUnexplainedAbsoluteRatio) issues.push({ code: "POSITION_RATIO_REVIEW", severity: "warning", file: files[0]?.file || ".", line: 1, column: 1, message: `未说明定位占定位声明的 ${(ratio * 100).toFixed(1)}%，超过 ${(rules.layout.maxUnexplainedAbsoluteRatio * 100).toFixed(1)}%。`, suggestion: "查看各 POSITION_UNEXPLAINED/CONTENT_ABSOLUTE 的真实位置；有依据的装饰定位不计入未说明数量。" });
  if (input.rulesSnapshot && sha256 !== loaded.sha256) issues.push({ code: "RULES_DRIFT", severity: "warning", file: "design-code-rules.json", line: 1, column: 1, message: "当前项目规则与页面资料包不同；本次按包内规则检查。", suggestion: "各模型使用相同规则快照；如需变更标准，重新准备页面包。" });
  if (target !== "web" && !manifestChecked && rules.loading.requireSubpackages) skipped.push({ file: target === "uniapp" ? "pages.json" : "app.json", reason: "entry-manifest-not-found" });
  const incomplete = skipped.length > 0 || limited || issues.some(issue => ["STYLE_DIALECT_UNVERIFIED", "SELECTOR_UNVERIFIED"].includes(issue.code));
  return {
    schemaVersion: 1, scope: "static-source-only", target, projectPath, elapsedMs: Date.now() - started,
    status: issues.some(issue => issue.severity === "error") ? "failed" : !files.length ? "not-checked" : issues.length || incomplete ? "needs-review" : "passed",
    ruleSet: { rules, sha256, source: input.rulesSnapshot ? "page-package-snapshot" : loaded.source, path: loaded.path },
    files, issues, skipped, coverage: { complete: !incomplete && files.length > 0, limited, checkedFiles: files.length, positions: { ...positionCounts, unexplainedRatio: ratio } },
    unverified: ["静态检查不证明视觉还原、实际字体、业务组件边界或最终构建分包正确。", "动态 class/style、CSS-in-JS、运行时生成样式及模板编译转换不在静态规则覆盖内。", "跨文件 CSS 角色仅接受规则旁的明确备注；不按类名猜角色。重复结构、文件行数、目录数量仅作审查提示。", "未扫描依赖、构建产物、隐藏目录、测试/声明文件和配置排除目录；不修改源码。"],
  };
}
