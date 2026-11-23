import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LoadedPage } from "./browser.js";

// Large Figma Canvases exceed common clients' 10 MiB stdio message limit.
// Preserve every original field in a local file and expose exact child links
// instead of silently trimming the tree or breaking the MCP connection.
export async function deliverDesignContext(page: LoadedPage, projectRoot: string) {
  const context = page.designContext;
  if (!context) return undefined;
  const json = JSON.stringify(context.selectedNode);
  if (!json || Buffer.byteLength(json) <= 1024 * 1024) return { ...context, contentComplete: true };
  const folder = join(projectRoot, ".lanhu", "design-context");
  await mkdir(folder, { recursive: true });
  const bytes = Buffer.from(json);
  const path = join(folder, `${randomUUID()}.json`);
  await writeFile(path, bytes, { flag: "wx" });
  const node = context.selectedNode as { id?: string; name?: string; type?: string; children?: Array<{ id?: string; name?: string; type?: string }> };
  const children = (node.children || []).map((child) => {
    const url = new URL(page.url);
    if (child.id) url.searchParams.set("node-id", child.id.replace(/:/g, "-"));
    return { id: child.id, name: child.name, type: child.type, url: url.toString() };
  });
  return {
    ...context,
    selectedNode: { id: node.id, name: node.name, type: node.type, children },
    contentComplete: false,
    fullNodeFile: { path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), format: "figma-node-json" },
    retrieval: "完整原始图层已保存到 fullNodeFile（无截断）；读取该本地 JSON，或用 children 中的准确 URL 调用 design_read_page 按画板读取。",
  };
}
