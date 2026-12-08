import { describe, expect, it } from "vitest";
import { auditImplementation, buildImplementationGuide } from "../src/implementation-guide.js";
import type { BrowserElement } from "../src/implementation-browser.js";

const element = (family: string): BrowserElement => ({ selector: "#title", nodeId: "t", tag: "h2", text: "标题", childCount: 0, depth: 1, rect: { x: 0, y: 0, width: 100, height: 20 }, style: { position: "static" }, actualFonts: [{ familyName: family, isCustomFont: true, glyphCount: 2 }] });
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
  it("preserves the platform style name without inventing one from numeric weight", () => {
    const guide = buildImplementationGuide({ id: "t", name: "Title", type: "TEXT", characters: "标题", fontName: { family: "HYQiHei", style: "70S" }, fontWeight: 600 });
    expect(guide.nodes[0].expected).toMatchObject({ fontFamily: "HYQiHei", fontStyleName: "70S", fontWeight: 600 });
    expect(buildImplementationGuide({ id: "t", type: "TEXT", fontFamily: "HYQiHei", fontWeight: 600 }).nodes[0].expected.fontStyleName).toBeUndefined();
  });
});
