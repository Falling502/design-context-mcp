import postcss from "postcss";
import selectorParser from "postcss-selector-parser";
import type { MarkupElement, SourceContext, StyleChunk } from "./types.js";
import { checkPosition } from "./types.js";

export function inspectStyle(ctx: SourceContext, chunk: StyleChunk, markup: MarkupElement[]) {
  if (!["css", "wxss"].includes(chunk.dialect)) {
    ctx.add("STYLE_DIALECT_UNVERIFIED", "warning", chunk.offset, `${chunk.dialect} 样式未使用对应预处理器解析。`, "检查编译后的 CSS 或使用当前支持的 CSS/WXSS；不以跳过冒充通过。"); return;
  }
  let root;
  try { root = postcss.parse(chunk.text, { from: ctx.file }); }
  catch (error: any) { ctx.add("STYLE_PARSE_ERROR", "error", chunk.offset + (error.input?.offset || 0), "样式语法解析失败。", "修复 CSS/WXSS 语法后重新检查。", error.reason); return; }
  const duplicates = new Map<string, number>(), tokens = new Map<string, { count: number; offset: number }>();
  root.walkRules(rule => {
    const offset = chunk.offset + (rule.source?.start?.offset || 0);
    let preceding = rule.prev(), comment = "";
    // The closest annotation describes this rule. Keep older design-node
    // comments for mapping, without letting an earlier prose role shadow it.
    while (preceding?.type === "comment") { comment += preceding.text + ";"; preceding = preceding.prev(); }
    const field = (key: string) => new RegExp(`(?:^|[;\\n])\\s*${key}:\\s*([^;\\n]+)`).exec(comment)?.[1]?.trim() || "";
    let role = field("role"), reason = field("reason");
    const matchedNodes = new Set<MarkupElement>();
    try {
      selectorParser(selectors => {
        selectors.each(selector => {
          const depth = 1 + selector.nodes.filter(node => node.type === "combinator").length;
          if (depth > ctx.rules.styles.maxSelectorDepth) ctx.add("DEEP_SELECTOR", "warning", offset, `选择器深度 ${depth}，超过 ${ctx.rules.styles.maxSelectorDepth}。`, "使用组件类名降低样式耦合；必要的上下文选择器需人工确认。", selector.toString());
          // Only a simple, unambiguous selector maps metadata. Complex selectors
          // remain unknown instead of inheriting a parent's card role.
          if (selector.nodes.length !== 1) return;
          const item: any = selector.nodes[0];
          for (const element of markup) {
            if (item.type === "class" && (element.attrs.class || element.attrs.className || "").split(/\s+/).includes(item.value)
              || item.type === "id" && element.attrs.id === item.value
              || item.type === "attribute" && item.operator === "=" && element.attrs[item.attribute] === item.value) matchedNodes.add(element);
          }
        });
      }).processSync(rule.selector);
    } catch { ctx.add("SELECTOR_UNVERIFIED", "warning", offset, "选择器无法解析，未推测角色。", "检查选择器及预处理器输出。", rule.selector); }
    const roles = new Set([...matchedNodes].map(node => node.attrs["data-design-role"]).filter(Boolean));
    const contentRole = [...roles].find(value => ctx.rules.layout.contentPositionRoles.includes(value));
    if (role && roles.size && !roles.has(role)) ctx.add("POSITION_ROLE_CONFLICT", "warning", offset, "样式备注与模板角色不一致。", "核对真实职责；模板中明确的内容角色不能用装饰备注覆盖。", rule.selector);
    if (contentRole) role = contentRole;
    else if (roles.size === 1) role = [...roles][0];
    const reasons = new Set([...matchedNodes].map(node => node.attrs["data-position-reason"]).filter(Boolean));
    if (!reason && reasons.size === 1) reason = [...reasons][0];
    const mappedIds = [...matchedNodes].map(node => node.attrs["data-design-node-id"]).filter(Boolean);
    if (ctx.rules.styles.requireDesignNodeComment && mappedIds.some(id => !new RegExp(`(?:^|[;\\n])\\s*design-node:\\s*${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[;\\s]|$)`).test(comment))) {
      ctx.add("DESIGN_COMMENT_MISSING", "warning", offset, "已映射设计节点的 CSS 块缺少匹配的 design-node 备注。", "在对应规则前注明节点 ID、role 与 layout。", mappedIds.join(", "));
    }
    let scope = "", parent = rule.parent;
    while (parent && parent.type !== "root") { if (parent.type === "atrule") scope = `@${parent.name} ${parent.params}/` + scope; parent = parent.parent; }
    const key = scope + rule.selector, count = (duplicates.get(key) || 0) + 1; duplicates.set(key, count);
    if (count === ctx.rules.styles.maxOverrideBlocks) ctx.add("CSS_OVERRIDE_CHAIN", "warning", offset, `同一条件内选择器重复定义 ${count} 次。`, "合并重复覆盖或拆为明确组件状态；不同媒体查询单独计算。", rule.selector);
    // Only declarations owned by this rule; nested CSS rules are visited separately.
    for (const decl of rule.nodes || []) if (decl.type === "decl") {
      const at = chunk.offset + (decl.source?.start?.offset || 0);
      if (decl.prop.toLowerCase() === "position") checkPosition(ctx, decl.value.replace(/\s*!important\s*$/i, "").trim(), role, reason, at, rule.selector);
      if (ctx.rules.styles.requireDesignTokens && !decl.prop.startsWith("--") && /^(?:color|background-color|border-color|gap|padding(?:-.+)?|margin(?:-.+)?|border-radius|font-size|font-family)$/.test(decl.prop) && !/var\(|^(?:0(?:px)?|auto|inherit|initial|unset|normal|transparent|currentColor)$/i.test(decl.value.trim())) {
        const value = decl.prop + ":" + decl.value, entry = tokens.get(value) || { count: 0, offset: at }; entry.count++; tokens.set(value, entry);
      }
    }
  });
  for (const [value, entry] of tokens) if (entry.count >= 3) ctx.add("REPEATED_STYLE_VALUE", "warning", entry.offset, `相同样式值重复 ${entry.count} 次，可审查 token 复用。`, "优先使用现有设计变量；不同业务含义的相同数值无需强行合并。", value);
}
