import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { compareImages, inspectImage } from "../src/visual-image.js";

const image = (width: number, height: number, color: string) => sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
describe("OpenCV visual evidence", () => {
  it("accepts identical bytes and exposes real dimensions without resizing", async () => {
    const png = await image(120, 100, "#eee");
    const result = await compareImages(png, png);
    expect(result.metrics).toMatchObject({ similarity: 100, changedPixelRatio: 0, ssim: 1, dimensionsMatch: true });
    expect(result.passed).toBe(true);
    expect(result.regions).toEqual([]);
  });
  it("finds a small detail even when global similarity exceeds 95 percent", async () => {
    const original = await image(500, 500, "white");
    const actual = await sharp(original).composite([{ input: await image(20, 20, "black"), left: 120, top: 130 }]).png().toBuffer();
    const result = await compareImages(original, actual);
    expect(result.metrics.similarity).toBeGreaterThan(95);
    expect(result.passed).toBe(false);
    expect(result.regions.some(r => r.x <= 120 && r.y <= 130 && r.width >= 20 && r.height >= 20)).toBe(true);
    expect(result.metrics.maxLocalChangedRatio).toBeGreaterThan(0.15);
  });
  it("returns spatial hotspots and exact node-region scores without changing the full-page gate", async () => {
    const original = await image(128, 128, "white");
    const actual = await sharp(original).composite([{ input: await image(16, 16, "black"), left: 40, top: 40 }]).png().toBuffer();
    const result = await compareImages(original, actual, {}, [
      { nodeId: "card", name: "Form card", referenceBounds: { x: 40, y: 40, width: 16, height: 16 }, implementationBounds: { x: 40, y: 40, width: 16, height: 16 } },
      { nodeId: "body", name: "Page body", referenceBounds: { x: 0, y: 0, width: 16, height: 16 }, implementationBounds: { x: 0, y: 0, width: 16, height: 16 } },
      { nodeId: "moved", name: "Moved card", referenceBounds: { x: 40, y: 40, width: 16, height: 16 }, implementationBounds: { x: 60, y: 40, width: 16, height: 16 } },
    ]);
    expect(result.spatialHotspots[0]).toMatchObject({ x: 32, y: 32, width: 32, height: 32, changedPixels: 256, changedPixelRatio: 0.25 });
    expect(result.regionAudit.find(region => region.nodeId === "card")).toMatchObject({ status: "measured", changedPixels: 256, comparisonBounds: { x: 38, y: 38, width: 20, height: 20 }, changedPixelRatio: 0.64, similarity: 36, geometryDelta: { x: 0, y: 0, width: 0, height: 0 }, boundingBoxIoU: 1 });
    expect(result.regionAudit.find(region => region.nodeId === "body")).toMatchObject({ status: "measured", changedPixels: 0, similarity: 100 });
    expect(result.regionAudit.find(region => region.nodeId === "moved")).toMatchObject({ status: "measured", geometryDelta: { x: 20, y: 0, width: 0, height: 0 }, boundingBoxIoU: 0 });
    expect(result.metrics.similarity).toBe(100 * (1 - 256 / (128 * 128)));
    expect(result.passed).toBe(false);
  });
  it("measures a Figma vector at its fixed design location when the implementation has no node mapping", async () => {
    const original = await image(128, 128, "white");
    const actual = await sharp(original).composite([{ input: await image(12, 12, "black"), left: 80, top: 72 }]).png().toBuffer();
    const region = { nodeId: "icon:1", name: "Card top-right icon", referenceBounds: { x: 80, y: 72, width: 12, height: 12 }, implementationBounds: { x: 80, y: 72, width: 12, height: 12 }, implementationMapping: "reference-position-unmapped" as const };
    const result = await compareImages(original, actual, {}, [region]);
    expect(result.regionAudit).toContainEqual(expect.objectContaining({ nodeId: "icon:1", status: "measured", implementationMapping: "reference-position-unmapped", changedPixels: 144, similarity: 43.75 }));
    expect(result.regionAudit[0].geometryDelta).toBeUndefined();
    expect(result.regionAudit[0].boundingBoxIoU).toBeUndefined();
  });
  it("rejects mismatched dimensions and corrupt or oversized inputs", async () => {
    const result = await compareImages(await image(100, 80, "white"), await image(90, 80, "white"));
    expect(result.passed).toBe(false);
    expect(result.metrics.dimensionsMatch).toBe(false);
    await expect(inspectImage(Buffer.from("not an image"))).rejects.toThrow();
    await expect(inspectImage(await image(100, 100, "red"), 100)).rejects.toThrow(/像素/);
  });
  it("reports transparency and low-information as signals, not proven extraction failures", async () => {
    const health = await inspectImage(await image(20, 20, "#ffffff00"));
    expect(health.fullyTransparent).toBe(true);
    expect(health.warnings.length).toBeGreaterThan(0);
    const white = await inspectImage(await image(20, 20, "white"));
    expect(white.lowInformation).toBe(true);
    expect(white.decodable).toBe(true);
  });
});
