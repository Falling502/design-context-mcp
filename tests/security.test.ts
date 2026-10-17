import { describe, expect, it } from "vitest";
import {
  assertInsideDirectory,
  assertTrustedAssetUrl,
  assertTrustedDesignPageUrl,
  assertTrustedPageUrl,
  safeFilename,
} from "../src/security.js";

describe("Lanhu URL security", () => {
  it("accepts Figma and Mockplus design URLs for unified tools", () => {
    expect(assertTrustedDesignPageUrl("https://www.figma.com/design/file/name").hostname).toBe("www.figma.com");
    expect(assertTrustedDesignPageUrl("https://app.mockplus.cn/app/app/design").hostname).toBe("app.mockplus.cn");
  });
  it("accepts a Lanhu share URL", () => {
    expect(assertTrustedPageUrl("https://lanhuapp.com/web/#/item/project/page").hostname)
      .toBe("lanhuapp.com");
  });

  it.each(["file:///C:/secret", "http://127.0.0.1:8000", "https://example.com/x"])(
    "rejects %s",
    (value) => {
      try {
        assertTrustedPageUrl(value);
        throw new Error("expected INVALID_URL");
      } catch (error) {
        expect(error).toMatchObject({ code: "INVALID_URL" });
      }
    },
  );

  it("rejects an unrelated object storage URL", () => {
    try {
      assertTrustedAssetUrl("https://evil.oss-cn-beijing.aliyuncs.com/a.png");
      throw new Error("expected ASSET_NOT_ALLOWED");
    } catch (error) {
      expect(error).toMatchObject({ code: "ASSET_NOT_ALLOWED" });
    }
  });
});

describe("download path safety", () => {
  it("removes path traversal from a download name", () => {
    expect(safeFilename("..\\..\\icon?.svg", "asset.bin")).toBe("icon_.svg");
  });

  it("rejects a path outside the configured directory", () => {
    try {
      assertInsideDirectory("D:/other/icon.svg", "D:/downloads");
      throw new Error("expected INVALID_PATH");
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_PATH" });
    }
  });
});
