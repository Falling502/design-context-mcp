import ts from "typescript";
import { parseDocument } from "htmlparser2";
import type { MarkupElement, ScriptChunk, SourceContext, StyleChunk } from "./types.js";
import { checkPosition } from "./types.js";

const jsx = (node: ts.Node): node is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
export function parseScript(ctx: SourceContext, chunk: ScriptChunk): MarkupElement[] {
  const source = ts.createSourceFile(ctx.file + (chunk.tsx ? ".tsx" : ".ts"), chunk.text, ts.ScriptTarget.Latest, true, chunk.tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const errors = (source as ts.SourceFile & { parseDiagnostics: ts.DiagnosticWithLocation[] }).parseDiagnostics;
  for (const error of errors.slice(0, 5)) ctx.add("SOURCE_PARSE_ERROR", "error", chunk.offset + (error.start || 0), ts.flattenDiagnosticMessageText(error.messageText, " "), "修正语法后重新检查；未解析内容不计通过。");
  const literal = (node: ts.Node | undefined): string | undefined => {
    if (node && (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))) return node.text;
    return undefined;
  };
  const attrValue = (node: ts.JsxAttribute) => node.initializer && ts.isJsxExpression(node.initializer) ? literal(node.initializer.expression) : literal(node.initializer);
  const convert = (node: ts.JsxElement | ts.JsxSelfClosingElement): MarkupElement => {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const attrs: Record<string, string> = {};
    for (const prop of opening.attributes.properties) if (ts.isJsxAttribute(prop)) {
      const value = attrValue(prop); if (value !== undefined) attrs[prop.name.getText(source)] = value;
    }
    const result: MarkupElement = { tag: opening.tagName.getText(source), attrs, start: chunk.offset + node.getStart(source), end: chunk.offset + node.end, children: [] };
    for (const prop of opening.attributes.properties) if (ts.isJsxAttribute(prop) && prop.name.getText(source) === "style" && prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression && ts.isObjectLiteralExpression(prop.initializer.expression)) {
      for (const style of prop.initializer.expression.properties) if (ts.isPropertyAssignment(style) && (literal(style.name) || style.name.getText(source)) === "position") {
        const position = literal(style.initializer);
        if (position) checkPosition(ctx, position, attrs["data-design-role"] || "", attrs["data-position-reason"] || "", chunk.offset + style.getStart(source), "JSX style.position");
      }
    }
    const children = (child: ts.Node) => {
      if (jsx(child)) { result.children.push(convert(child)); return; }
      ts.forEachChild(child, children);
    };
    if (ts.isJsxElement(node)) for (const child of node.children) children(child);
    return result;
  };
  const roots: MarkupElement[] = [], pageImports: Array<{ name: string; path: string; start: number }> = [];
  let routeCount = 0;
  const walk = (node: ts.Node) => {
    if (jsx(node)) { const element = convert(node); roots.push(element); return; }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && /(?:^|\/)(?:pages|views)\//.test(node.moduleSpecifier.text)) {
      const name = node.importClause?.name?.text;
      if (name) pageImports.push({ name, path: node.moduleSpecifier.text, start: chunk.offset + node.getStart(source) });
    }
    if (ts.isPropertyAssignment(node) && ["path", "route"].includes(node.name.getText(source).replace(/["']/g, ""))) routeCount++;
    ts.forEachChild(node, walk);
  };
  walk(source);
  const countRoutes = (node: MarkupElement) => { if (node.tag === "Route") routeCount++; node.children.forEach(countRoutes); };
  roots.forEach(countRoutes);
  if (ctx.target === "web" && ctx.rules.loading.requireRouteSplitting && routeCount >= 2 && pageImports.length >= 2) {
    for (const page of pageImports) ctx.add("ROUTE_EAGER_IMPORT", "warning", page.start, `多路由文件同步导入页面 ${page.name}。`, "检查路由级 import()/lazy/框架自动拆包；构建后核对实际 chunk，不仅检查 import 字样。", page.path);
  }
  return roots;
}

export function parseMarkup(ctx: SourceContext): { roots: MarkupElement[]; styles: StyleChunk[]; scripts: ScriptChunk[] } {
  const doc = parseDocument(ctx.text, { xmlMode: /\.wxml$/i.test(ctx.file), recognizeSelfClosing: true, lowerCaseTags: false, lowerCaseAttributeNames: false, withStartIndices: true, withEndIndices: true });
  const styles: StyleChunk[] = [], scripts: ScriptChunk[] = [];
  const convert = (node: any): MarkupElement[] => {
    if (!node.name) return (node.children || []).flatMap(convert);
    if (["script", "style"].includes(node.name)) {
      // SFC/HTML script and style contents retain their original source offsets.
      const offset = ctx.text.indexOf(">", node.startIndex) + 1;
      const end = ctx.text.lastIndexOf("</", node.endIndex);
      if (end >= offset) {
        const text = ctx.text.slice(offset, end);
        if (node.name === "style") styles.push({ text, offset, dialect: node.attribs?.lang || "css" });
        else if (!node.attribs?.type || ["module", "text/javascript", "application/javascript"].includes(node.attribs.type)) scripts.push({ text, offset, tsx: ["tsx", "jsx"].includes(node.attribs?.lang) });
      }
      return [];
    }
    const children = (node.children || []).flatMap(convert);
    if (["html", "head", "body", "template"].includes(node.name) && !node.attribs?.["v-for"]) return children;
    const attrs = node.attribs || {};
    if (attrs.style) {
      const match = /(?:^|;)\s*position\s*:\s*(absolute|fixed)\b/i.exec(attrs.style);
      if (match) checkPosition(ctx, match[1], attrs["data-design-role"] || "", attrs["data-position-reason"] || "", node.startIndex, "style attribute");
    }
    return [{ tag: node.name, attrs, start: node.startIndex, end: (node.endIndex ?? node.startIndex) + 1, children }];
  };
  return { roots: convert(doc), styles, scripts };
}

export function inspectMarkup(ctx: SourceContext, roots: MarkupElement[]) {
  const all: MarkupElement[] = [], repeated = new Map<string, MarkupElement[]>();
  const signature = (node: MarkupElement): string => `${node.tag}[${node.attrs.class || node.attrs.className || ""}](${node.children.map(signature).join(",")})`;
  const size = (node: MarkupElement): number => 1 + node.children.reduce((sum, child) => sum + size(child), 0);
  const visit = (node: MarkupElement, depth: number, parentDepthIssue: boolean) => {
    all.push(node);
    const tooDeep = depth > ctx.rules.layout.maxTemplateDepth;
    if (tooDeep && !parentDepthIssue) ctx.add("DEEP_TEMPLATE", "warning", node.start, `模板嵌套超过 ${ctx.rules.layout.maxTemplateDepth} 层。`, "检查是否照搬设计 GROUP；保留有布局或业务意义的容器。", node.tag);
    if (!/^[A-Z]/.test(node.tag) && size(node) >= 5) {
      const key = signature(node); repeated.set(key, [...(repeated.get(key) || []), node]);
    }
    node.children.forEach(child => visit(child, depth + 1, parentDepthIssue || tooDeep));
  };
  roots.forEach(node => visit(node, 1, false));
  let emitted = 0;
  for (const nodes of repeated.values()) if (nodes.length >= ctx.rules.structure.repeatedMarkupThreshold && emitted++ < 10) {
    ctx.add("REPEATED_MARKUP", "warning", nodes[1].start, `相同复杂模板结构出现 ${nodes.length} 次，可审查组件复用。`, "复用已有组件，或抽成组件/数据循环；相似结构不自动等于相同业务。", `首次位于字符偏移 ${nodes[0].start}`);
  }
  return all;
}
