import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConfig } from "../src/config.js";
import { preparePagePackage, loadPagePackage } from "../src/page-package.js";
import { registerVisualTools, type VisualReference } from "../src/visual-tools.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(provider: VisualReference["provider"] = "figma") {
  const root = await mkdtemp(join(tmpdir(), "page-package-")); roots.push(root);
  const png = await sharp({ create: { width: 80, height: 40, channels: 4, background: "#357" } }).png().toBuffer();
  const sourceUrl = "https://alipic.lanhuapp.com/original.png", assetUrl = "https://alipic.lanhuapp.com/card.png";
  const node = { id: "page", name: "Page", type: "FRAME", width: 80, height: 40, children: [{ id: "hidden", type: "TEXT", name: "reserve", characters: "keep", visible: false }] };
  const reference: VisualReference = { provider, body: png, mimeType: "image/png", pageUrl: "https://lanhuapp.com/web/#/item/test/page", pageId: "page", sourceUrl, node, assets: [{ id: "original", url: sourceUrl, kind: "image", source: "network", downloadable: true }, { id: "card", nodeId: "card", url: assetUrl, kind: "image", source: "network", downloadable: true }], hiddenAssets: [{ id: "reserve", url: "https://alipic.lanhuapp.com/hidden.png", kind: "image", source: "network", downloadable: false, usage: "hidden-reserve" }] };
  const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
  return { root, png, reference, config: loadConfig({ LANHU_PROJECT_ROOT: root }), manager: { requestAsset } as any, requestAsset, assetUrl };
}

describe("shared page inputs for different coding models", () => {
  it("freezes project code rules in the package identity and rejects rule tampering", async () => {
    const f = await fixture();
    await writeFile(join(f.root, "design-code-rules.json"), JSON.stringify({ structure: { maxPageLines: 180 } }));
    const first = await preparePagePackage({ ...f, target: "web" });
    expect(first.manifest.codeRules.rules.structure.maxPageLines).toBe(180);
    expect((await loadPagePackage(first.manifestPath, f.config)).codeRules?.structure.maxPageLines).toBe(180);
    expect(await readFile(first.instructionsPath, "utf8")).toContain("页面超过 180 行");
    await writeFile(join(f.root, "design-code-rules.json"), JSON.stringify({ structure: { maxPageLines: 200 } }));
    const next = await preparePagePackage({ ...f, target: "web" });
    expect(next.packageId).not.toBe(first.packageId);
    expect((await loadPagePackage(first.manifestPath, f.config)).codeRules?.structure.maxPageLines).toBe(180);
    const tampered = JSON.parse(await readFile(first.manifestPath, "utf8")); tampered.codeRules.rules.layout.requirePositionReason = false;
    await writeFile(first.manifestPath, JSON.stringify(tampered));
    await expect(loadPagePackage(first.manifestPath, f.config)).rejects.toThrow("合同发生变化");
  });
  it("preserves the exact original, complete hidden tree and stable package identity", async () => {
    const f = await fixture(); const before = JSON.stringify(f.reference.node);
    const first = await preparePagePackage({ ...f, target: "wechat-miniprogram" });
    const second = await preparePagePackage({ ...f, target: "wechat-miniprogram" });
    expect(first.packageId).toBe(second.packageId);
    expect(await readFile(first.originalPath)).toEqual(f.png);
    expect(await readFile(first.nodePath!, "utf8")).toBe(before);
    expect(JSON.stringify(f.reference.node)).toBe(before);
    expect(first.manifest.original.sha256).toBe(createHash("sha256").update(f.png).digest("hex"));
    expect(first.manifest.assets).toHaveLength(2);
    expect(first.manifest.hiddenAssets).toEqual(f.reference.hiddenAssets);
    expect(first.manifest.targetRules.join(" ")).toContain("WXML/WXSS");
    expect(first.manifest.unknown.join(" ")).toContain("尚未");
    expect(f.requestAsset).toHaveBeenCalledTimes(2); // source bytes are reused; one asset per preparation.
    expect(f.requestAsset.mock.calls.every((args: any[]) => args[0] === f.assetUrl)).toBe(true);
  });

  it("never publishes a partial package after a current image download fails", async () => {
    const f = await fixture(); f.requestAsset.mockResolvedValue({ status: 404, contentType: "image/png", body: f.png });
    await expect(preparePagePackage({ ...f, target: "web" })).rejects.toThrow("未发布部分成功");
    await expect(readdir(join(f.root, ".lanhu/page-packages"))).rejects.toThrow();
  });

  it("reuses the verified snapshot and rejects changed originals, nodes, and asset contracts", async () => {
    const f = await fixture();
    const prepared = await preparePagePackage({ ...f, target: "web" });
    const loaded = await loadPagePackage(prepared.manifestPath, f.config);
    expect(loaded.body).toEqual(f.png);
    expect(loaded.packageIdentity?.packageId).toBe(prepared.packageId);
    expect(loaded.localAssets).toHaveLength(2);
    const rawManifest = await readFile(prepared.manifestPath, "utf8");
    await writeFile(prepared.originalPath, Buffer.from("replaced"));
    await expect(loadPagePackage(prepared.manifestPath, f.config)).rejects.toThrow("原图");
    await writeFile(prepared.originalPath, f.png);
    const nodeText = await readFile(prepared.nodePath!, "utf8");
    await writeFile(prepared.nodePath!, "{}");
    await expect(loadPagePackage(prepared.manifestPath, f.config)).rejects.toThrow("完整节点");
    await writeFile(prepared.nodePath!, nodeText);
    const manifest = JSON.parse(rawManifest); manifest.assetIdentity[1].sourceUrl = "https://alipic.lanhuapp.com/wrong.png";
    await writeFile(prepared.manifestPath, JSON.stringify(manifest));
    await expect(loadPagePackage(prepared.manifestPath, f.config)).rejects.toThrow("合同发生变化");
    await writeFile(prepared.manifestPath, rawManifest);
    await writeFile(prepared.manifest.assets[1].path!, Buffer.from("changed-asset"));
    await expect(loadPagePackage(prepared.manifestPath, f.config)).rejects.toThrow("素材文件");
  });

  it("carries exact provider identity and leaves unsupported styles unknown across platforms", async () => {
    for (const provider of ["lanhu", "figma", "mockplus"] as const) {
      const f = await fixture(provider);
      f.reference.node = undefined;
      const prepared = await preparePagePackage({ ...f, target: "web" });
      expect(prepared.manifest.source.provider).toBe(provider);
      expect(prepared.manifest.guide.styleSource).toBe("not-available");
      expect(prepared.manifest.unknown.join(" ")).toContain("平台没有提供结构化");
    }
  });

  it("provides the same original through the registered MCP tool and changes package ID for another target", async () => {
    const f = await fixture();
    const server = new McpServer({ name: "page-package-test", version: "1" });
    const visual = registerVisualTools(server, { config: f.config, manager: f.manager, loadReference: async () => f.reference });
    try {
      const response = await (server as any)._registeredTools.design_prepare_page.handler({ url: f.reference.pageUrl, target: "web" }, {});
      expect(response.isError).not.toBe(true);
      const data = JSON.parse(response.content[0].text);
      expect(data.manifest.source.pageId).toBe("page");
      expect(Buffer.from(response.content[1].data, "base64")).toEqual(f.png);
      const other = await preparePagePackage({ ...f, target: "uniapp" });
      expect(other.packageId).not.toBe(data.packageId);
      const comparison = await (server as any)._registeredTools.design_compare_implementation.handler({ pagePackagePath: data.manifestPath, implementationPath: data.originalPath }, {});
      expect(comparison.isError).not.toBe(true);
      const report = JSON.parse(comparison.content[0].text);
      expect(report.pagePackage.packageId).toBe(data.packageId);
      expect(report.hashes.reference).toBe(data.manifest.original.sha256);
      expect(report.status).toBe("needs-review"); // Image-only comparison never proves DOM/font accuracy.
    } finally { await visual.close(); await server.close(); }
  });
});
