import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { deliverDesignContext } from "../src/design-context.js";

describe("large Figma context", () => {
  it("keeps all original fields on disk and returns small exact-node links", async () => {
    const root = await mkdtemp(join(tmpdir(), "figma-context-"));
    try {
      const selectedNode = { id: "0:1", type: "CANVAS", name: "Page", children: [{ id: "12:34", type: "FRAME", name: "Screen", children: [{ id: "12:35", characters: "中文  原始文本\n".repeat(120000), style: { fontFamily: "Inter", fontSize: 16 } }] }] };
      const context = await deliverDesignContext({ url: "https://www.figma.com/design/file/Test?node-id=0-1", designContext: { source: "figma-official-api", selectedNodeId: "0:1", selectedNode } } as any, root);
      expect(context?.contentComplete).toBe(false);
      const file = (context as any).fullNodeFile;
      const bytes = await readFile(file.path);
      expect(bytes.length).toBe(file.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
      expect(JSON.parse(bytes.toString())).toEqual(selectedNode);
      expect(JSON.stringify(context).length).toBeLessThan(10000);
      expect((context as any).selectedNode.children[0].url).toContain("node-id=12-34");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("retains hidden original layers and visibility reasons when the full node is stored on disk", async () => {
    const root = await mkdtemp(join(tmpdir(), "figma-hidden-context-"));
    try {
      const selectedNode = { id: "1:2", name: "Screen", type: "FRAME", children: [{ id: "1:3", name: "备用", visible: false, characters: "保留原文".repeat(300000) }] };
      const layerVisibility = [{ nodeId: "1:3", nodeName: "备用", nodeType: "TEXT", ownVisible: false, effectiveVisible: false, usage: "hidden-reserve", hiddenReasons: [{ code: "self-hidden", nodeId: "1:3", nodeName: "备用", nodeType: "TEXT" }] }];
      const context = await deliverDesignContext({ url: "https://www.figma.com/design/file/Test?node-id=1-2", designContext: { source: "figma-local-plugin", selectedNodeId: "1:2", selectedNode, layerVisibility } } as any, root);
      expect(context!.contentComplete).toBe(false);
      expect(context!.layerVisibility).toEqual(layerVisibility);
      expect(JSON.parse(await readFile((context as any).fullNodeFile.path, "utf8"))).toEqual(selectedNode);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
