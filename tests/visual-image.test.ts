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
