import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppConfig } from "../config.js";
import { auditCode } from "./audit.js";
import { codeRulesPrompt, DEFAULT_CODE_RULES, loadCodeRules, rulesHash, type CodeTarget } from "./config.js";
import { loadPagePackage } from "../page-package.js";
import { errorToJson, McpError } from "../errors.js";

export function registerCodeTools(server: McpServer, config: AppConfig) {
  const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value, null, 2) });
  const safe = <T extends { content: Array<ReturnType<typeof text>> }>(action: () => Promise<T>) => action().catch(error => ({ content: [text(errorToJson(error))], isError: true }));
  const target = z.enum(["web", "wechat-miniprogram", "uniapp"]);
  server.registerTool("design_get_code_rules", {
    title: "读取页面实现的代码写法规则",
    description: "读取项目 design-code-rules.json 或默认规则，返回卡片布局、组件目录、样式备注及分包规范和固定提示词。不修改项目。",
    inputSchema: { projectPath: z.string().optional(), target: target.default("web") },
  }, ({ projectPath, target }) => safe(async () => {
    const loaded = await loadCodeRules(projectPath || config.projectRoot);
    return { content: [text({ ...loaded, target, prompt: codeRulesPrompt(loaded.rules, target), configFile: "design-code-rules.json", defaults: DEFAULT_CODE_RULES })] };
  }));
  server.registerTool("design_audit_code", {
    title: "检查卡片布局、组件目录和样式写法",
    description: "本机静态解析 JS/TS/JSX/Vue/HTML/WXML 与 CSS/WXSS；返回文件、行列、依据和修复建议。明确卡片内容 absolute 报错，有理由的装饰定位放行；结构阈值仅提示。可复用已校验页面包内规则，不改写源码，不代替视觉或构建验收。",
    inputSchema: { projectPath: z.string(), target: target.optional(), pagePackagePath: z.string().optional() },
  }, input => safe(async () => {
    const reference = input.pagePackagePath ? await loadPagePackage(input.pagePackagePath, config) : undefined;
    const packageTarget = reference?.packageIdentity?.target as CodeTarget | undefined;
    if (input.target && packageTarget && input.target !== packageTarget) throw new McpError("CODE_RULES_INVALID", "检查目标与页面资料包不一致。", "使用资料包的 target 或重新准备对应目标包。");
    const report = await auditCode({ projectPath: input.projectPath, target: input.target || packageTarget, rulesSnapshot: reference?.codeRules });
    const folder = join(config.projectRoot, ".lanhu/code-reports", randomUUID()); await mkdir(folder, { recursive: true });
    const reportPath = join(folder, "report.json");
    const result = { ...report, pagePackage: reference?.packageIdentity, reportPath, ruleSetSha256: rulesHash(report.ruleSet.rules) };
    await writeFile(reportPath, JSON.stringify(result, null, 2));
    return { content: [text(result)] };
  }));
}
