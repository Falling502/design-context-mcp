import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { loadConfig } from "../src/config.js";
import { judgeVisualPair } from "../src/visual-judge.js";

const reference = await sharp({create:{width:24,height:16,channels:4,background:"#f00"}}).png().toBuffer();
const implementation = await sharp({create:{width:24,height:16,channels:4,background:"#00f"}}).png().toBuffer();
const config = () => loadConfig({
  LANHU_PROJECT_ROOT: "D:/visual-judge-test",
  LANHU_VISUAL_JUDGE_BASE_URL: "http://127.0.0.1:11434/v1",
  LANHU_VISUAL_JUDGE_MODEL: "llava:7b",
});

describe("independent visual judge", () => {
  it("is opt-in and never calls a configured service by default", async () => {
    const fetchImpl = vi.fn();
    const result = await judgeVisualPair({ enabled: false, config: config(), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" }, fetchImpl: fetchImpl as any });
    expect(result.status).toBe("disabled");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not ask a model to invent differences for byte-identical input files", async () => {
    const fetchImpl = vi.fn();
    const result = await judgeVisualPair({ enabled: true, config: config(), reference: {bytes: reference, mimeType: "image/png"}, implementation: {bytes: reference, mimeType: "image/png"}, fetchImpl: fetchImpl as any });
    expect(result.status).toBe("not-needed");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.summary).toContain("只证明输入相同");
  });

  it("sends both original byte streams to one fixed vision model and parses structured findings", async () => {
    let requestUrl = "";
    let requestBody: any;
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      requestUrl = String(url);
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ model: "llava:7b", choices: [{ message: { content: JSON.stringify({ summary: "卡片背景不同。", findings: [{ category: "imagery", severity: "high", region: "卡片右上", description: "实现图缺少原图中的装饰背景层。" }] }) } }] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const comparison = Buffer.from("labeled-side-by-side");
    const result = await judgeVisualPair({ enabled: true, config: config(), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/jpeg" }, comparison, changedRegions: [{ x: 12, y: 23, width: 45, height: 67, changedPixels: 10 }], fetchImpl: fetchImpl as any });
    expect(requestUrl).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(requestBody.model).toBe("llava:7b");
    expect(requestBody.temperature).toBe(0);
    expect(requestBody.response_format).toEqual({ type: "json_object" });
    expect(requestBody.messages[1].content.find((part: any) => part.type === "text").text).toContain('"x":12');
    expect(requestBody.messages[1].content.filter((part: any) => part.type === "image_url")).toEqual([
      { type: "image_url", image_url: { url: `data:image/png;base64,${comparison.toString("base64")}` } },
    ]);
    expect(result).toMatchObject({ status: "completed", model: "llava:7b", summary: "卡片背景不同。", findings: [{ category: "imagery", severity: "high" }] });
  });

  it("uses Ollama native JSON-schema mode for an explicitly selected local model", async () => {
    let requestUrl = "";
    let requestBody: any;
    const localConfig = loadConfig({ LANHU_PROJECT_ROOT: "D:/visual-judge-test", LANHU_VISUAL_JUDGE_API_STYLE: "ollama", LANHU_VISUAL_JUDGE_BASE_URL: "http://127.0.0.1:11434", LANHU_VISUAL_JUDGE_MODEL: "llava:7b" });
    const result = await judgeVisualPair({ enabled: true, config: localConfig, reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" }, comparison: Buffer.from("comparison-fixture"), changedRegions: [{ x: 1, y: 2, width: 3, height: 4, changedPixels: 10 }], fetchImpl: vi.fn(async (url: any, init: any) => {
      requestUrl = String(url); requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ model: "llava:7b", message: { content: JSON.stringify({ summary: "右侧背景缺少装饰。", findings: [{ category: "imagery", severity: "medium", region: "卡片右侧", description: "左侧存在装饰波纹，右侧为纯色。" }] }) } }), { status: 200 });
    }) as any });
    expect(requestUrl).toBe("http://127.0.0.1:11434/api/chat");
    expect(requestBody.stream).toBe(false);
    expect(requestBody.format.properties.findings.maxItems).toBe(6);
    expect(requestBody.options.temperature).toBe(0);
    expect(requestBody.messages[1].images).toHaveLength(1);
    expect(requestBody.messages[1].content).toContain("变化区域");
    expect(result).toMatchObject({ status: "completed", model: "llava:7b", findings: [{ category: "imagery", severity: "medium" }] });
  });

  it("keeps model and configuration failures as review metadata instead of a false pass", async () => {
    const missing = await judgeVisualPair({ enabled: true, config: loadConfig({ LANHU_PROJECT_ROOT: "D:/empty" }), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" } });
    expect(missing.status).toBe("not-configured");
    const invalidMime = await judgeVisualPair({ enabled: true, config: config(), reference: { bytes: reference, mimeType: "image/avif" }, implementation: { bytes: implementation, mimeType: "image/png" } });
    expect(invalidMime.status).toBe("unavailable");
    const invalid = await judgeVisualPair({ enabled: true, config: config(), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" }, fetchImpl: vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "not JSON" } }] }), { status: 200 })) as any });
    expect(invalid.status).toBe("invalid-response");
    const rejected = await judgeVisualPair({ enabled: true, config: config(), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" }, fetchImpl: vi.fn(async () => new Response("", { status: 503 })) as any });
    expect(rejected.status).toBe("unavailable");
  });

  it("rejects vague or repeated model findings instead of presenting them as useful UI judgments", async () => {
    const vague = await judgeVisualPair({ enabled: true, config: config(), reference: { bytes: reference, mimeType: "image/png" }, implementation: { bytes: implementation, mimeType: "image/png" }, fetchImpl: vi.fn(async () => new Response(JSON.stringify({ model: "llava:7b", choices: [{ message: { content: JSON.stringify({ summary: "There are differences.", findings: [{ category: "layout", severity: "low", description: "The layout is different." }, { category: "imagery", severity: "low", description: "The images are different." }] }) } }] }), { status: 200 })) as any });
    expect(vague.status).toBe("invalid-response");
    expect(vague.detail).toContain("笼统");
  });
});
