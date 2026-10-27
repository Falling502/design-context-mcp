import { describe, expect, it, vi } from "vitest";
import { flowThumbnailContent, verifyExtractedThumbnails } from "../src/flow-images.js";

const png = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex");
const page = (id: string, thumbnailUrl = "https://alipic.lanhuapp.com/shared.png") => ({ id, name: id, pageUrl: `https://lanhuapp.com/page/${id}`, thumbnailUrl });

describe("thumbnail download cache", () => {
  it("deduplicates concurrent requests for the same verified image", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const requestAsset = vi.fn(async () => {
      await gate;
      return { status: 200, contentType: "image/png", body: png };
    });
    const manager = { requestAsset } as any;
    const first = flowThumbnailContent(manager, [page("a")], "https://lanhuapp.com/page/a", 1024);
    const second = flowThumbnailContent(manager, [page("b")], "https://lanhuapp.com/page/b", 1024);
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    expect(requestAsset).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed response", async () => {
    const requestAsset = vi.fn()
      .mockResolvedValueOnce({ status: 503, contentType: "image/png", body: Buffer.from("down") })
      .mockResolvedValueOnce({ status: 200, contentType: "image/png", body: png });
    const manager = { requestAsset } as any;
    await expect(flowThumbnailContent(manager, [page("a")], "https://lanhuapp.com/page/a", 1024)).rejects.toMatchObject({ code: "THUMBNAIL_UNAVAILABLE" });
    await expect(flowThumbnailContent(manager, [page("a")], "https://lanhuapp.com/page/a", 1024)).resolves.toMatchObject({ thumbnails: [{ pageId: "a" }] });
    expect(requestAsset).toHaveBeenCalledTimes(2);
  });

  it("shares verified images between extraction checks", async () => {
    const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
    const manager = { requestAsset } as any;
    const result = await verifyExtractedThumbnails(manager, [page("a"), page("b")], "https://lanhuapp.com/page/a", 1024);
    expect(result).toHaveLength(2);
    expect(requestAsset).toHaveBeenCalledTimes(1);
  });

  it("downloads independent pages with bounded concurrency while preserving order", async () => {
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const requestAsset = vi.fn(async (url: string) => {
      active++;
      peak = Math.max(peak, active);
      await gate;
      active--;
      return { status: 200, contentType: "image/png", body: Buffer.concat([png, Buffer.from(url)]) };
    });
    const manager = { requestAsset } as any;
    const pages = ["a", "b", "c", "d", "e"].map((id) => page(id, `https://alipic.lanhuapp.com/${id}.png`));
    const resultPromise = flowThumbnailContent(manager, pages, "https://lanhuapp.com/page/a", 1024);
    await vi.waitFor(() => expect(peak).toBeGreaterThan(1));
    release();
    const result = await resultPromise;
    expect(result.thumbnails.map((item) => item.pageId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(peak).toBeLessThanOrEqual(4);
  });
});
