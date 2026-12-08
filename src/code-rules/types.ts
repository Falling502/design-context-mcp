import type { CodeRules, CodeTarget } from "./config.js";

export interface CodeIssue {
  code: string; severity: "error" | "warning"; file: string; line: number; column: number;
  message: string; suggestion: string; evidence?: string;
}
export interface MarkupElement {
  tag: string; attrs: Record<string, string>; start: number; end: number;
  children: MarkupElement[];
}
export interface SourceContext {
  file: string; text: string; target: CodeTarget; rules: CodeRules; issues: CodeIssue[];
  positionCounts: { total: number; unexplained: number };
  add(code: string, severity: CodeIssue["severity"], offset: number, message: string, suggestion: string, evidence?: string): void;
}
export interface StyleChunk { text: string; offset: number; dialect: string }
export interface ScriptChunk { text: string; offset: number; tsx: boolean }
export function checkPosition(ctx: SourceContext, position: string, role: string, reason: string, offset: number, evidence: string) {
  if (!["absolute", "fixed"].includes(position.toLowerCase())) return;
  ctx.positionCounts.total++;
  const allowed = ctx.rules.layout.allowedPositionRoles.includes(role) && (!ctx.rules.layout.requirePositionReason || reason.trim().length > 0);
  if (allowed) return;
  ctx.positionCounts.unexplained++;
  const content = ctx.rules.layout.contentPositionRoles.includes(role);
  ctx.add(content ? "CONTENT_ABSOLUTE" : "POSITION_UNEXPLAINED", content ? "error" : "warning", offset,
    content ? `内容角色 ${role} 使用 ${position}，可能用坐标代替卡片布局。` : `${position} 缺少允许的角色或定位原因，需复核。`,
    content ? "主体内容改用文档流/Flex/Grid；真实角标/装饰拆为独立层并说明。" : "真实叠层注明 role 与 reason；其他内容使用正常布局。", evidence);
}
