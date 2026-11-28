import { describe, expect, it } from "vitest";
import { auditImplementation, buildImplementationGuide } from "../src/implementation-guide.js";
import type { BrowserElement } from "../src/implementation-browser.js";
import type { AssetSummary } from "../src/types.js";

const hash = "a".repeat(40);
const card = { id: "1:1", name: "Card", type: "FRAME", width: 300, height: 160, fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }, { type: "IMAGE", imageHash: hash, scaleMode: "FILL" }] };
const element = (backgroundImage: string): BrowserElement => ({ selector: "#card", nodeId: card.id, tag: "article", text: "", depth: 0, childCount: 0, rect: { x: 0, y: 0, width: 300, height: 160 }, style: { backgroundImage, backgroundColor: "rgb(255, 255, 255)" } });
describe("card image background priority", () => {
  it("keeps original image ahead of solid color, including fill scale and provenance", () => {
    const guide = buildImplementationGuide(card);
    const node = guide.nodes[0];
    expect(node.expected).toMatchObject({ backgroundImages: [{ nodeId: "1:1", imageHash: hash, scaleMode: "FILL", fillIndex: 1 }] });
    expect(node.suggestion).toContain("背景原图");
    expect(node.suggestion).toContain("纯色");
    expect(node.background).toMatchObject({ priority: "image", fallbackColor: "rgb(255, 255, 255)", replacementAllowed: false });
  });
  it("does not accept solid or gradient as a required image", () => {
    const required = buildImplementationGuide(card).nodes[0].expected;
    for (const css of ["none", "linear-gradient(red, blue)"]) {
      const result = auditImplementation([element(css)], [required]);
      expect(result.passed).toBe(false);
      expect(result.issues.some(issue => issue.code === "BACKGROUND_IMAGE_MISSING")).toBe(true);
    }
  });
  it("keeps disabled and hidden images out of current background requirements", () => {
    const guide = buildImplementationGuide({ ...card, fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }, { type: "IMAGE", imageHash: hash, visible: false }] });
    expect(guide.nodes[0].expected.backgroundImages).toBeUndefined();
    const hidden = buildImplementationGuide({ ...card, visible: false });
    expect(hidden.nodes[0].usage).toBe("hidden-reserve");
    expect(hidden.nodes[0].expected.backgroundImages).toBeUndefined();
  });
  it("recognizes a full-card backmost image but not an unrelated small image", () => {
    const image = { id: "1:2", name: "Any name", type: "RECTANGLE", x: 0, y: 0, width: 300, height: 160, fills: card.fills.slice(1) };
    const text = { id: "1:3", type: "TEXT", characters: "Card title" };
    const guide = buildImplementationGuide({ ...card, fills: [], children: [image, text] });
    expect(guide.nodes[0].expected.backgroundImages?.[0].nodeId).toBe("1:2");
    const small = buildImplementationGuide({ ...card, fills: [], children: [{ ...image, width: 20, height: 20 }, text] });
    expect(small.nodes[0].expected.backgroundImages).toBeUndefined();
    const reversed = buildImplementationGuide({ ...card, fills: [], itemReverseZIndex: true, children: [image, text] });
    expect(reversed.nodes[0].expected.backgroundImages).toBeUndefined();
  });
  it("retains fill order and binds the exact active fill hash, never a hidden sibling asset", () => {
    const sourceUrl = `figma-plugin://export/file/1%3A1.image?hash=${hash}`;
    const assets = [
      { nodeId: card.id, resourceRole: "image-fill", usage: "hidden-reserve", url: "hidden" },
      { nodeId: card.id, resourceRole: "image-fill", usage: "current-page", url: sourceUrl },
    ] as AssetSummary[];
    const multi = { ...card, fills: [...card.fills, { type: "IMAGE", imageHash: "b".repeat(40), scaleMode: "TILE" }, { type: "IMAGE", imageHash: "c".repeat(40), opacity: 0 }] };
    const images = buildImplementationGuide(multi, undefined, assets).nodes[0].background!.images;
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({ fillIndex: 1, sourceUrl, scaleMode: "FILL" });
    expect(images[1]).toMatchObject({ fillIndex: 2, scaleMode: "TILE" });
    expect(images[1].sourceUrl).toBeUndefined();
    const input = JSON.stringify(multi);
    buildImplementationGuide(multi);
    expect(JSON.stringify(multi)).toBe(input);
  });
});
