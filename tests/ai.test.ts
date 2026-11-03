import { describe, expect, it, vi } from "vitest";
import { McpError } from "../src/errors.js";
import { optimizeDescription } from "../src/ai.js";

const baseConfig = {
  aiBaseUrl: "https://api.example.test/v1",
  aiModel: "test-model",
  aiApiKey: "secret",
  aiTimeoutMs: 1_000,
};

describe("optimizeDescription", () => {
  it("rejects missing AI configuration without making a request", async () => {
    const request = vi.fn();
    await expect(optimizeDescription({ config: {}, scope: "module", text: "整理需求" }, request as any))
      .rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });
    expect(request).not.toHaveBeenCalled();
  });

  it("sends a fact-preserving prompt and parses an OpenAI-compatible response", async () => {
    const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.example.test/v1/chat/completions");
      expect(init?.headers).toMatchObject({ authorization: "Bearer secret", "content-type": "application/json" });
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("test-model");
      expect(body.messages[0].role).toBe("system");
      expect(body.messages[1].content).toContain("原始描述");
      return new Response(JSON.stringify({ choices: [{ message: { content: "整理后的开发需求。" } }] }), { status: 200 });
    });

    await expect(optimizeDescription({ config: baseConfig, scope: "module", text: "原始描述" }, request as any))
      .resolves.toEqual({ text: "整理后的开发需求。", model: "test-model" });
  });

  it("supports content parts and refuses empty model output", async () => {
    const parts = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "第一句" }, { type: "text", text: "第二句" }] } }] }), { status: 200 }));
    await expect(optimizeDescription({ config: baseConfig, scope: "page", text: "页面说明" }, parts as any))
      .resolves.toEqual({ text: "第一句第二句", model: "test-model" });

    const empty = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "  " } }] }), { status: 200 }));
    await expect(optimizeDescription({ config: baseConfig, scope: "edge", text: "跳转说明" }, empty as any))
      .rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });

  it("reports non-success responses without exposing the key", async () => {
    const request = vi.fn(async () => new Response("upstream failed", { status: 429, statusText: "Too Many Requests" }));
    const error = await optimizeDescription({ config: baseConfig, scope: "module", text: "需求" }, request as any).catch((value) => value);
    expect(error).toBeInstanceOf(McpError);
    expect(error.code).toBe("AI_UNAVAILABLE");
    expect(error.message).not.toContain("secret");
    expect(error.details).toContain("429");
  });
});
