import { describe, expect, it } from "vitest";
import { extractFigmaSidebar } from "../src/providers/figma.js";

function page(apiResponses: any[] = []): any {
  return {
    url: "https://www.figma.com/design/file-123/Coffee?node-id=12-34",
    apiResponses,
  };
}

describe("Figma provider", () => {
  it("maps document canvases and keeps the selected node", () => {
    const result = extractFigmaSidebar({ page: page([{ url: "https://www.figma.com/api/file/file-123", status: 200, json: { document: { children: [
      { id: "0:0", name: "首页", type: "CANVAS" },
      { id: "12:34", name: "咖啡卷", type: "CANVAS", absoluteBoundingBox: { width: 390, height: 844 } },
    ] } } }]) });
    expect(result.project.id).toBe("file-123");
    expect(result.pages).toHaveLength(2);
    expect(result.pages[1]).toMatchObject({ id: "12:34", name: "咖啡卷", selected: true, width: 390, height: 844 });
    expect(result.pages[1].pageUrl).toContain("node-id=12-34");
  });

  it("returns a usable fallback and warning when Figma structure is unavailable", () => {
    const result = extractFigmaSidebar({ page: page([{ url: "https://www.figma.com/api/files/file-123", status: 200, json: { meta: { name: "咖啡卷", thumbnail_url: "https://s3-alpha.figma.com/thumbnails/file.png" } } }]) });
    expect(result.pages[0].id).toBe("12-34");
    expect(result.pages[0].name).toBe("咖啡卷");
    expect(result.pages[0].thumbnailUrl).toBe("https://s3-alpha.figma.com/thumbnails/file.png");
    expect(result.project.name).toBe("咖啡卷");
    expect(result.warnings.join(" ")).toContain("结构化");
  });
});
