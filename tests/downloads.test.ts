import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadAsset } from "../src/downloads.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("downloadAsset", () => {
  it("writes an allowed response and returns sha256 metadata", async () => {
    const downloadDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-download-"));
    tempDirs.push(downloadDir);
    const result = await downloadAsset({
      manager: {
        requestAsset: async () => ({
          status: 200,
          contentType: "image/svg+xml",
          body: Buffer.from("<svg></svg>"),
        }),
      } as any,
      pageUrl: "https://lanhuapp.com/web/#/item/demo/page-42",
      assetUrl: "https://lhcdn.lanhuapp.com/icon.svg",
      config: { downloadDir, maxDownloadBytes: 1024 } as any,
    });
    expect(result.filename).toBe("icon.svg");
    expect(result.bytes).toBe(11);
    expect(result.sha256).toHaveLength(64);
    expect(await readFile(result.path, "utf8")).toBe("<svg></svg>");
  });

  it("rejects a response larger than the configured limit", async () => {
    const downloadDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-download-"));
    tempDirs.push(downloadDir);
    await expect(downloadAsset({
      manager: {
        requestAsset: async () => ({
          status: 200,
          contentType: "image/png",
          body: Buffer.alloc(11),
        }),
      } as any,
      pageUrl: "https://lanhuapp.com/web/#/item/demo/page-42",
      assetUrl: "https://lhcdn.lanhuapp.com/icon.png",
      config: { downloadDir, maxDownloadBytes: 10 } as any,
    })).rejects.toMatchObject({ code: "DOWNLOAD_TOO_LARGE" });
  });

  it("accepts a supported provider page as the asset referer", async () => {
    const downloadDir = await mkdtemp(join(tmpdir(), "design-mcp-download-"));
    tempDirs.push(downloadDir);
    const result = await downloadAsset({
      manager: { requestAsset: async () => ({ status: 200, contentType: "image/svg+xml", body: Buffer.from("<svg></svg>") }) } as any,
      pageUrl: "https://www.figma.com/design/file-123/Coffee",
      assetUrl: "https://figma-alpha-api.s3-us-west-2.amazonaws.com/export/icon.png",
      config: { downloadDir, maxDownloadBytes: 1024 } as any,
    });
    expect(result.filename).toBe("icon.png");
  });

  it.each([
    ["empty response", "image/png", Buffer.alloc(0)],
    ["HTML advertised as PNG", "image/png", Buffer.from("<html>Login</html>")],
    ["login HTML", "text/html", Buffer.from("<html>Login</html>")],
    ["JSON error", "application/json", Buffer.from('{"error":"expired"}')],
  ])("rejects %s without writing a replacement file", async (_name, contentType, body) => {
    const downloadDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-download-"));
    tempDirs.push(downloadDir);
    await expect(downloadAsset({
      manager: { requestAsset: async () => ({ status: 200, contentType, body }) },
      pageUrl: "https://lanhuapp.com/web/#/item/demo/page-42",
      assetUrl: "https://lhcdn.lanhuapp.com/icon.png",
      config: { downloadDir, maxDownloadBytes: 1024 },
    })).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
    expect(await readdir(downloadDir)).toEqual([]);
  });
});
