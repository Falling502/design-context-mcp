import { describe, expect, it } from "vitest";
import { extractAssets, extractJsonAssetUrls } from "../src/assets.js";

describe("page asset extraction", () => {
  it("deduplicates img, background, and network references", () => {
    const assets = extractAssets({
      html: `<img src="https://lhcdn.lanhuapp.com/icon.svg"><div style="background-image:url(https://lhcdn.lanhuapp.com/icon.svg)"></div>`,
      performanceUrls: ["https://lhcdn.lanhuapp.com/icon.svg", "https://lhcdn.lanhuapp.com/photo.png"],
      responses: [],
    });
    expect(assets.filter((item) => item.url.endsWith("icon.svg"))).toHaveLength(1);
    expect(assets.find((item) => item.url.endsWith("photo.png"))?.kind).toBe("image");
  });

  it("marks inline SVG as non-downloadable", () => {
    const assets = extractAssets({
      html: `<svg width="24" height="24"><path d="M0 0" /></svg>`,
      performanceUrls: [],
      responses: [],
    });
    expect(assets).toHaveLength(1);
    expect(assets[0].kind).toBe("svg");
    expect(assets[0].downloadable).toBe(false);
  });

  it("finds icon URLs nested in provider JSON without returning arbitrary strings", () => {
    const urls = extractJsonAssetUrls({ image: "https://cdn.example.com/export/icon.svg", title: "页面标题", nested: [{ thumbnail: "https://cdn.example.com/thumb.png" }] });
    expect(urls).toEqual(["https://cdn.example.com/export/icon.svg", "https://cdn.example.com/thumb.png"]);
    expect(urls).not.toContain("页面标题");
  });
});
