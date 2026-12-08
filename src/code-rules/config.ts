import { lstat, readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { McpError } from "../errors.js";

export type CodeTarget = "web" | "wechat-miniprogram" | "uniapp";
const limit = (value: number, max: number) => z.number().int().min(1).max(max).default(value);
export const codeRulesSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  scan: z.object({
    roots: z.array(z.string().min(1)).min(1).max(20).default(["."]),
    excludeDirectories: z.array(z.string().regex(/^[\w-]+$/)).max(50).default(["vendor", "coverage", "build", "output"]),
    maxFiles: limit(1500, 10000), maxFileBytes: limit(1024 * 1024, 5 * 1024 * 1024),
  }).strict().default({}),
  layout: z.object({
    allowedPositionRoles: z.array(z.string().regex(/^[a-z][a-z-]*$/)).max(30).default(["overlay", "badge", "decoration", "floating", "background", "fixed-bar"]),
    contentPositionRoles: z.array(z.string().regex(/^[a-z][a-z-]*$/)).max(30).default(["card", "card-content", "title", "heading", "body", "text", "button", "list", "list-item", "content"]),
    requirePositionReason: z.boolean().default(true),
    maxUnexplainedAbsoluteRatio: z.number().min(0).max(1).default(0.15),
    maxTemplateDepth: limit(8, 50),
  }).strict().default({}),
  structure: z.object({
    maxJsFilesPerFolder: limit(8, 200), maxPageLines: limit(220, 3000),
    repeatedMarkupThreshold: z.number().int().min(2).max(20).default(2),
    requireFeatureFolders: z.boolean().default(true),
  }).strict().default({}),
  styles: z.object({
    requireDesignNodeComment: z.boolean().default(true), requireDesignTokens: z.boolean().default(true),
    maxSelectorDepth: limit(4, 20), maxOverrideBlocks: z.number().int().min(2).max(20).default(3),
  }).strict().default({}),
  loading: z.object({ requireRouteSplitting: z.boolean().default(true), requireSubpackages: z.boolean().default(true) }).strict().default({}),
}).strict().superRefine((rules, ctx) => {
  if (rules.layout.allowedPositionRoles.some(role => rules.layout.contentPositionRoles.includes(role))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["layout"], message: "allowedPositionRoles 与 contentPositionRoles 不可重叠" });
});
export type CodeRules = z.infer<typeof codeRulesSchema>;
export const DEFAULT_CODE_RULES: CodeRules = codeRulesSchema.parse({});
export const rulesHash = (rules: CodeRules) => createHash("sha256").update(JSON.stringify(codeRulesSchema.parse(rules))).digest("hex");

export function assertWithin(root: string, path: string) {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new McpError("CODE_RULES_INVALID", "源码路径必须在指定项目内。", "只传项目内的相对扫描目录，不使用 .. 或外部链接。");
}
export async function projectDirectory(path: string) {
  if (!isAbsolute(path)) throw new McpError("CODE_RULES_INVALID", "源码项目路径必须为绝对路径。", "传入实际实现项目的绝对路径。");
  const root = await realpath(path);
  if (!(await lstat(root)).isDirectory()) throw new McpError("CODE_RULES_INVALID", "源码项目路径不是目录。", "传入项目根目录。");
  return root;
}
export async function loadCodeRules(projectPath: string) {
  const project = await projectDirectory(projectPath), path = resolve(project, "design-code-rules.json");
  let body: string | undefined;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw new Error("规则文件必须是项目内普通文件且小于128KB");
    body = await readFile(path, "utf8");
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw new McpError("CODE_RULES_INVALID", "无法读取代码规则。", "检查 design-code-rules.json 文件。", error.message);
  }
  try {
    const rules = codeRulesSchema.parse(body === undefined ? {} : JSON.parse(body));
    for (const directory of rules.scan.roots) {
      if (isAbsolute(directory)) throw new Error("scan.roots 只接受项目内相对目录");
      assertWithin(project, resolve(project, directory));
    }
    return { rules, sha256: rulesHash(rules), source: body === undefined ? "defaults" as const : "project-file" as const, path: body === undefined ? undefined : path };
  } catch (error) { throw new McpError("CODE_RULES_INVALID", "代码规则配置无效，未静默退回默认值。", "修正 design-code-rules.json 的字段、类型和扫描目录。", String(error)); }
}

export function codeRulesPrompt(rules: CodeRules, target: CodeTarget): string[] {
  return [
    "先提交组件树、目录结构和各模块布局依据，再实现；复用项目已有框架和组件，不逐层复制设计容器。",
    "卡片标题、正文、按钮、列表内容使用正常文档流/Flex/Grid；背景原图优先使用 CSS/WXSS 背景或独立装饰层。",
    `absolute/fixed 仅作有依据的叠层。允许角色：${rules.layout.allowedPositionRoles.join(", ")}。禁止定位的内容角色：${rules.layout.contentPositionRoles.join(", ")}。用 data-design-role 和 data-position-reason，或 CSS 备注 /* design-node: <id>; role: decoration; reason: <为何需要叠层> */ 说明；备注不代表视觉验证通过。`,
    `页面超过 ${rules.structure.maxPageLines} 行或目录超过 ${rules.structure.maxJsFilesPerFolder} 个脚本需审查拆分；相同复杂结构重复 ${rules.structure.repeatedMarkupThreshold} 次时优先组件/数据驱动，不机械拆分每个标签。`,
    ...(rules.structure.requireFeatureFolders ? ["按业务功能组织页面、组件、服务和工具；遵守现有目录约定，不把所有业务脚本堆入同一目录。"] : []),
    ...(rules.styles.requireDesignNodeComment ? ["关键元素用 data-design-node-id 映射；对应 CSS 块写 design-node、role 和 layout 备注，说明节点与样式的关系。"] : []),
    ...(rules.styles.requireDesignTokens ? ["复用已有颜色、间距、圆角和字体变量；重复设计值集中为 token，避免多层选择器与重复覆盖。"] : []),
    ...(target === "web" && rules.loading.requireRouteSplitting ? ["多路由页面按需加载，使用项目框架的路由懒加载；单页和框架自动拆包保留真实说明。"] : []),
    ...(target !== "web" && rules.loading.requireSubpackages ? ["多页面小程序/uni-app 检查 app.json/pages.json 分包，按实际包大小与入口设计；配置存在不等于构建产物已验证。"] : []),
    "实现后调用 design_audit_code 并修复确认的问题，再运行 design_compare_implementation；代码结构和视觉还原分别验收。静态分析不能证明业务边界合理或构建已分包。",
  ];
}
