import sharp from "sharp";
import { createRequire } from "node:module";
import { McpError } from "./errors.js";

export const MAX_VISUAL_PIXELS = 4_000_000;
let runtime: Promise<{ cv: any }> | undefined;
async function opencv(): Promise<{ cv: any }> {
  // WASM loads only for visual tools / image inspection, once per worker.
  return runtime ||= new Promise((resolve, reject) => {
    // Emscripten's legacy thenable resolves to itself. Wrap the runtime in
    // an object, as documented upstream, instead of recursively awaiting it.
    const cv: any = createRequire(import.meta.url)("@techstark/opencv-js");
    const ready = () => { if (cv.Mat) resolve({ cv }); else reject(new Error("OpenCV WASM 初始化失败")); };
    if (cv.Mat) ready(); else { cv.onRuntimeInitialized = ready; cv.onAbort = (reason: string) => reject(new Error(reason)); }
  });
}
async function decode(bytes: Buffer, maxPixels = MAX_VISUAL_PIXELS) {
  try {
    const source = sharp(bytes, { limitInputPixels: false, failOn: "error" });
    const metadata = await source.metadata();
    if (!metadata.width || !metadata.height || (metadata.pages || 1) > 1) throw new Error("图片尺寸不可读或包含多帧");
    if (metadata.width * metadata.height > maxPixels) throw new McpError("VISUAL_LIMIT", "图片像素超过视觉检查上限。", `最多 ${maxPixels} 像素，请按模块检查；原始图片不缩放、不替换。`);
    const { data, info } = await source.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, format: metadata.format };
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError("VISUAL_INVALID", "图片无法解码或超过像素限制。", `提供单帧图片，最多 ${maxPixels} 像素；不会自动缩图。`, error instanceof Error ? error.message : undefined);
  }
}
export async function inspectImage(bytes: Buffer, maxPixels = MAX_VISUAL_PIXELS) {
  const decoded = await decode(bytes, maxPixels);
  const { cv } = await opencv();
  const mat = cv.matFromImageData(decoded);
  const mean = new cv.Mat(), deviation = new cv.Mat();
  try {
    cv.meanStdDev(mat, mean, deviation);
    const channelMean = Array.from(mean.data64F) as number[];
    const channelDeviation = Array.from(deviation.data64F) as number[];
    let nontransparent = 0;
    for (let i = 3; i < decoded.data.length; i += 4) if (decoded.data[i] !== 0) nontransparent++;
    const fullyTransparent = nontransparent === 0;
    const lowInformation = channelDeviation.slice(0, 3).every(value => value < 0.5);
    return { engine: "opencv-4.12-wasm", decodable: true, format: decoded.format, width: decoded.width, height: decoded.height, fullyTransparent, lowInformation,
      transparentPixelRatio: 1 - nontransparent / (decoded.width * decoded.height), channelMean, channelDeviation,
      warnings: [...(fullyTransparent ? ["图片完全透明，需对照设计确认；不能仅凭此认定提取失败。"] : []), ...(lowInformation ? ["图片接近纯色，需确认是否为预期背景；不自动用其他图片替换。"] : [])] };
  } finally { mat.delete(); mean.delete(); deviation.delete(); }
}

export interface VisualThresholds { minSimilarity: number; minSsim: number; pixelTolerance: number; maxLocalChangedRatio: number }
export const DEFAULT_VISUAL_THRESHOLDS: VisualThresholds = { minSimilarity: 95, minSsim: 0.95, pixelTolerance: 16, maxLocalChangedRatio: 0.15 };
export interface DifferenceRegion { x: number; y: number; width: number; height: number; changedPixels: number }

// Block SSIM is explicit in the report. It measures local luminance/contrast/
// structure; it is not an inferred probability of UI correctness.
function blockSsim(a: Uint8Array, b: Uint8Array, width: number, height: number) {
  let total = 0, weight = 0;
  for (let y = 0; y < height; y += 8) for (let x = 0; x < width; x += 8) {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let j = y; j < Math.min(height, y + 8); j++) for (let i = x; i < Math.min(width, x + 8); i++) {
      const p = j * width + i, va = a[p], vb = b[p];
      n++; sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
    }
    const ma = sa / n, mb = sb / n;
    const varianceA = Math.max(0, saa / n - ma * ma), varianceB = Math.max(0, sbb / n - mb * mb), covariance = sab / n - ma * mb;
    total += n * ((2 * ma * mb + 6.5025) * (2 * covariance + 58.5225)) / ((ma * ma + mb * mb + 6.5025) * (varianceA + varianceB + 58.5225));
    weight += n;
  }
  return Math.max(-1, Math.min(1, total / weight));
}

export async function compareImages(reference: Buffer, implementation: Buffer, options: Partial<VisualThresholds> = {}) {
  const thresholds = { ...DEFAULT_VISUAL_THRESHOLDS, ...options };
  const [a, b] = await Promise.all([decode(reference), decode(implementation)]);
  const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height);
  if (width * height > MAX_VISUAL_PIXELS) throw new McpError("VISUAL_INVALID", "比较画布超过像素上限。", "按模块分别检查，不自动缩图。");
  const dimensionsMatch = a.width === b.width && a.height === b.height;
  // Padding is solely a diagnostic canvas. Dimension mismatch always fails;
  // no input is resized, registered, cropped or warped to improve its score.
  const pad = async (bytes: Buffer, w: number, h: number) => sharp(bytes).flatten({ background: "white" }).extend({ top: 0, left: 0, right: width - w, bottom: height - h, background: "white" }).ensureAlpha().raw().toBuffer();
  const [rgbaA, rgbaB] = await Promise.all([pad(reference, a.width, a.height), pad(implementation, b.width, b.height)]);
  const { cv } = await opencv(), allocated: any[] = [];
  const own = (value: any) => { allocated.push(value); return value; };
  try {
    const ma = own(cv.matFromImageData({ data: rgbaA, width, height })), mb = own(cv.matFromImageData({ data: rgbaB, width, height }));
    const ga = own(new cv.Mat()), gb = own(new cv.Mat()), diff = own(new cv.Mat());
    cv.cvtColor(ma, ga, cv.COLOR_RGBA2GRAY); cv.cvtColor(mb, gb, cv.COLOR_RGBA2GRAY); cv.absdiff(ma, mb, diff);
    const mask = own(cv.Mat.zeros(height, width, cv.CV_8UC1));
    const heat = Buffer.alloc(width * height * 4);
    let changed = 0, absoluteError = 0, maxLocalChangedRatio = 0;
    for (let i = 0; i < width * height; i++) {
      const o = i * 4;
      const alphaA = i % width < a.width && Math.floor(i / width) < a.height ? a.data[(Math.floor(i / width) * a.width + i % width) * 4 + 3] : 0;
      const alphaB = i % width < b.width && Math.floor(i / width) < b.height ? b.data[(Math.floor(i / width) * b.width + i % width) * 4 + 3] : 0;
      const max = Math.max(diff.data[o], diff.data[o + 1], diff.data[o + 2], Math.abs(alphaA - alphaB));
      absoluteError += (diff.data[o] + diff.data[o + 1] + diff.data[o + 2]) / 3;
      if (max > thresholds.pixelTolerance) { mask.data[i] = 255; changed++; }
      heat[o] = max > thresholds.pixelTolerance ? 255 : rgbaA[o] * 0.35;
      heat[o + 1] = max > thresholds.pixelTolerance ? 30 : rgbaA[o + 1] * 0.35;
      heat[o + 2] = max > thresholds.pixelTolerance ? 50 : rgbaA[o + 2] * 0.35; heat[o + 3] = 255;
    }
    for (let y = 0; y < height; y += 32) for (let x = 0; x < width; x += 32) {
      let count = 0, pixels = 0;
      for (let j = y; j < Math.min(y + 32, height); j++) for (let i = x; i < Math.min(x + 32, width); i++) { pixels++; if (mask.data[j * width + i]) count++; }
      maxLocalChangedRatio = Math.max(maxLocalChangedRatio, count / pixels);
    }
    const merged = own(new cv.Mat()), kernel = own(cv.Mat.ones(3, 3, cv.CV_8U)), contours = own(new cv.MatVector()), hierarchy = own(new cv.Mat());
    cv.dilate(mask, merged, kernel); cv.findContours(merged, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const allRegions: DifferenceRegion[] = [];
    for (let index = 0; index < contours.size(); index++) {
      const contour = contours.get(index);
      try {
        const rect = cv.boundingRect(contour); let count = 0;
        for (let y = rect.y; y < rect.y + rect.height; y++) for (let x = rect.x; x < rect.x + rect.width; x++) if (mask.data[y * width + x]) count++;
        if (count) allRegions.push({ ...rect, changedPixels: count });
      } finally { contour.delete(); }
    }
    allRegions.sort((x, y) => y.changedPixels - x.changedPixels);
    const ea = own(new cv.Mat()), eb = own(new cv.Mat()), overlap = own(new cv.Mat());
    cv.Canny(ga, ea, 80, 160); cv.Canny(gb, eb, 80, 160); cv.bitwise_and(ea, eb, overlap);
    const edges = cv.countNonZero(ea) + cv.countNonZero(eb);
    const metrics = { similarity: 100 * (1 - changed / (width * height)), changedPixelRatio: changed / (width * height), meanAbsoluteError: absoluteError / (width * height), ssim: blockSsim(ga.data, gb.data, width, height), ssimMethod: "8x8-block-population-ssim", edgeDice: edges ? 2 * cv.countNonZero(overlap) / edges : 1, maxLocalChangedRatio, dimensionsMatch, reference: { width: a.width, height: a.height }, implementation: { width: b.width, height: b.height } };
    const heatmap = await sharp(heat, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const overlayData = Buffer.alloc(rgbaA.length);
    for (let i = 0; i < rgbaA.length; i++) overlayData[i] = i % 4 === 3 ? 255 : Math.round((rgbaA[i] + rgbaB[i]) / 2);
    const overlay = await sharp(overlayData, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const panelA = await sharp(rgbaA, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const panelB = await sharp(rgbaB, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const sideBySide = await sharp({ create: { width: width * 2, height, channels: 4, background: "white" } }).composite([{ input: panelA, left: 0, top: 0 }, { input: panelB, left: width, top: 0 }]).png().toBuffer();
    return { engine: "opencv-4.12-wasm", thresholds, metrics, passed: dimensionsMatch && metrics.similarity >= thresholds.minSimilarity && metrics.ssim >= thresholds.minSsim && maxLocalChangedRatio <= thresholds.maxLocalChangedRatio, regions: allRegions.slice(0, 200), totalRegions: allRegions.length, regionsTruncated: allRegions.length > 200, heatmap, overlay, sideBySide };
  } finally { for (const value of allocated.reverse()) value.delete(); }
}
