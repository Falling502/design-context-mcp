import { describe, expect, it } from "vitest";
import { readPageDom } from "../src/page-reader.js";

describe("page summary", () => {
  it("returns title, capped visible text, links, and page dimensions", () => {
    const summary = readPageDom({
      url: "https://lanhuapp.com/web/#/item/demo/page-42",
      title: "Dashboard",
      text: "A".repeat(20),
      links: [{ href: "https://lanhuapp.com/web/#/item/demo/page-42", text: "Open" }],
      viewport: { width: 1440, height: 900 },
      assets: [],
      maxTextLength: 10,
    });
    expect(summary.title).toBe("Dashboard");
    expect(summary.text).toHaveLength(10);
    expect(summary.pageId).toBe("page-42");
    expect(summary.links[0].text).toBe("Open");
  });
});
