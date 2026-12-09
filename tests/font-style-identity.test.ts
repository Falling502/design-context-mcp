import { describe, expect, it } from "vitest";
import { auditImplementation, buildImplementationGuide } from "../src/implementation-guide.js";
import type { BrowserElement } from "../src/implementation-browser.js";

const element = (family: string, options: { postScriptName?: string; weight?: number } = {}): BrowserElement => ({ selector: "#title", nodeId: "t", tag: "h2", text: "标题", childCount: 0, depth: 1, rect: { x: 0, y: 0, width: 100, height: 20 }, style: { position: "static", ...(options.weight === undefined ? {} : { fontWeight: String(options.weight) }) }, actualFonts: [{ familyName: family, ...(options.postScriptName ? { postScriptName: options.postScriptName } : {}), isCustomFont: true, glyphCount: 2 }] });
describe("platform font style identity", () => {
  it("accepts an exact style-specific legacy family recorded in the design", () => {
    const expected = [{ nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "70S" }];
    expect(auditImplementation([element("HYQiHei-70S")], expected).passed).toBe(true);
    expect(auditImplementation([element("HYQiHei 70S")], expected).passed).toBe(true);
    expect(auditImplementation([element("HYQiHei")], expected).passed).toBe(true);
  });
  it("rejects wrong styles, arbitrary suffixes and mixed fallback glyphs", () => {
    const expected = [{ nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "70S" }];
    for (const font of ["HYQiHei-45S", "HYQiHei-70S-Fallback", "FakeHYQiHei-70S", "Microsoft YaHei"]) expect(auditImplementation([element(font)], expected).passed).toBe(false);
    expect(auditImplementation([element("HYQiHei-70S")], [{ nodeId: "t", fontFamily: "HYQiHei" }]).passed).toBe(false);
    const mixed = element("HYQiHei-70S"); mixed.actualFonts!.push({ familyName: "Microsoft YaHei", isCustomFont: false, glyphCount: 1 });
    expect(auditImplementation([mixed], expected).passed).toBe(false);
  });
  it("retains both weights for review when a style-specific face renders with synthesis disabled", () => {
    const actual = element("HYQiHei-45S", { postScriptName: "HYQiHei-DES", weight: 200 });
    actual.style.fontSynthesis = "none";
    const result = auditImplementation(
      [actual],
      [{ nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "45S", fontWeight: 450, fontFaceAliases: [{ familyName: "HYQiHei-45S", postScriptName: "HYQiHei-DES", sourceStyle: "45S", sourceWeight: 200, sourceSha256: "a".repeat(64) }] }],
    );
    expect(result.passed).toBe(true);
    expect(result.fontChecks[0]).toMatchObject({
      expected: { family: "HYQiHei", style: "45S", platformFontWeight: 450 },
      actual: { cssFontWeight: "200", fontSynthesis: "none", renderedFaces: [{ postScriptName: "HYQiHei-DES" }] },
      identity: "source-postscript-and-weight",
    });
    expect(result.issues.filter(issue => issue.code === "FONT_WEIGHT_REVIEW")).toMatchObject([
      { code: "FONT_WEIGHT_REVIEW", severity: "warning", expected: { platformFontWeight: 450, fontStyleName: "45S" }, actual: { computedCssFontWeight: 200 } },
    ]);
    expect(result.issues.some(issue => issue.code === "STYLE_MISMATCH" && JSON.stringify(issue.expected).includes("fontWeight"))).toBe(false);
  });
  it("keeps a wrong PostScript face as a hard font-family and weight failure", () => {
    const result = auditImplementation(
      [element("InvestmentHY50S", { postScriptName: "InvestmentHY50S", weight: 300 })],
      [{ nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "45S", fontWeight: 450 }],
    );
    expect(result.passed).toBe(false);
    expect(result.issues.some(issue => issue.code === "STYLE_MISMATCH" && issue.severity === "error")).toBe(true);
    expect(result.issues.some(issue => issue.code === "FONT_WEIGHT_REVIEW")).toBe(false);
  });
  it("never treats an arbitrary alias, missing face or enabled synthesis as proven style identity", () => {
    const expected = [{ nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "45S", fontWeight: 450 }];
    for (const [name, postScriptName] of [["InvestmentHY45S", "WrongFontName"], ["FakeHYQiHei-45S", "FakeHYQiHei-45S"], ["HYQiHei", "InvestmentHY45S"]]) {
      const actual = element(name, { postScriptName, weight: 200 });
      actual.style.fontSynthesis = "none";
      expect(auditImplementation([actual], expected).passed).toBe(false);
    }
    const actual = element("HYQiHei-45S", { weight: 200 });
    expect(auditImplementation([actual], expected).passed).toBe(false);
    actual.style.fontSynthesis = "none"; actual.actualFonts = [];
    expect(auditImplementation([actual], expected).passed).toBe(false);
  });
  it("only uses an explicitly declared custom alias and keeps the mapping and weight visible for review", () => {
    const actual = element("InvestmentHY45S", { postScriptName: "InvestmentHY45S", weight: 200 });
    actual.style.fontSynthesis = "none";
    const desired = { nodeId: "t", fontFamily: "HYQiHei", fontStyleName: "45S", fontWeight: 450 };
    expect(auditImplementation([actual], [desired]).passed).toBe(false);
    const fontFaceAliases = [{ familyName: "InvestmentHY45S", postScriptName: "InvestmentHY45S", sourceStyle: "45S", sourceWeight: 200, sourceSha256: "a".repeat(64) }];
    const result = auditImplementation([actual], [{ ...desired, fontFaceAliases }]);
    expect(result.passed).toBe(true);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "FONT_FACE_SOURCE_MAPPING", severity: "warning" }));
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "FONT_WEIGHT_REVIEW", severity: "warning" }));
    actual.actualFonts![0].postScriptName = "OtherFont";
    expect(auditImplementation([actual], [{ ...desired, fontFaceAliases }]).passed).toBe(false);
    actual.actualFonts![0].postScriptName = "InvestmentHY45S";
    expect(auditImplementation([actual], [{ ...desired, fontFaceAliases: [{ ...fontFaceAliases[0], sourceSha256: "" }] }]).passed).toBe(false);
    expect(auditImplementation([actual], [{ ...desired, fontFaceAliases: [{ ...fontFaceAliases[0], sourceWeight: 450 }] }]).passed).toBe(false);
    expect(auditImplementation([actual], [{ ...desired, fontStyleName: "70S", fontFaceAliases }]).passed).toBe(false);
    actual.actualFonts!.push({ familyName: "Microsoft YaHei", glyphCount: 1, isCustomFont: false });
    expect(auditImplementation([actual], [{ ...desired, fontFaceAliases }]).passed).toBe(false);
  });
  it("preserves the platform style name without inventing one from numeric weight", () => {
    const guide = buildImplementationGuide({ id: "t", name: "Title", type: "TEXT", characters: "标题", fontName: { family: "HYQiHei", style: "70S" }, fontWeight: 600 });
    expect(guide.nodes[0].expected).toMatchObject({ fontFamily: "HYQiHei", fontStyleName: "70S", fontWeight: 600 });
    expect(buildImplementationGuide({ id: "t", type: "TEXT", fontFamily: "HYQiHei", fontWeight: 600 }).nodes[0].expected.fontStyleName).toBeUndefined();
  });
  it("converts actual percentage text measures and preserves indent/alignment without guessing AUTO", () => {
    const expected = buildImplementationGuide({ id: "t", type: "TEXT", fontSize: 13, lineHeight: { unit: "PERCENT", value: 150 }, letterSpacing: { unit: "PERCENT", value: -1 }, textAlignHorizontal: "JUSTIFIED", paragraphIndent: 24 }).nodes[0].expected;
    expect(expected).toMatchObject({ lineHeight: 19.5, letterSpacing: -0.13, textAlign: "justify", textIndent: 24 });
    const unknown = buildImplementationGuide({ id: "t", type: "TEXT", lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 3 } }).nodes[0].expected;
    expect(unknown.lineHeight).toBeUndefined(); expect(unknown.letterSpacing).toBeUndefined();
    const actual = element("Arial"); actual.style = { textAlign: "left", textIndent: "0px", letterSpacing: "0px" };
    const result = auditImplementation([actual], [{ nodeId: "t", textAlign: "justify", textIndent: 24, letterSpacing: -1 }]);
    expect(result.issues.filter(issue => issue.code === "STYLE_MISMATCH")).toHaveLength(3);
  });
  it("clips Figma node diagnostics to the exported page and skips fully off-canvas layer bounds", () => {
    const guide = buildImplementationGuide({ id: "root", type: "FRAME", width: 100, height: 80, absoluteBoundingBox: { x: 1000, y: 500, width: 100, height: 80 }, children: [
      { id: "inside", type: "TEXT", characters: "visible", fontName: { family: "Arial", style: "Regular" }, absoluteBoundingBox: { x: 1090, y: 570, width: 30, height: 20 } },
      { id: "outside", type: "TEXT", characters: "off canvas", fontName: { family: "Arial", style: "Regular" }, absoluteBoundingBox: { x: 700, y: -900, width: 20, height: 12 } },
    ] });
    expect(guide.nodes.find(node => node.nodeId === "inside")?.expected.referenceBounds).toEqual({ x: 90, y: 70, width: 10, height: 10 });
    expect(guide.nodes.find(node => node.nodeId === "outside")?.expected.referenceBounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});
