import { existsSync, readFileSync } from "node:fs";
import type { AppConfig } from "./config.js";
import { McpError } from "./errors.js";

export type DescriptionScope = "module" | "page" | "edge";

const MAX_INPUT = 10_000;
const MAX_OUTPUT = 10_000;

type AiConfig = Pick<AppConfig, "aiBaseUrl" | "aiModel" | "aiApiKey" | "aiApiKeyFile" | "aiTimeoutMs">;
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function configurationError(message: string, details?: string): McpError {
  return new McpError("AI_NOT_CONFIGURED", message, "在本机 .env 中设置 LANHU_AI_BASE_URL 和 LANHU_AI_MODEL；需要鉴权时再设置 LANHU_AI_API_KEY_FILE。", details);
}

function endpointFor(baseUrl: string): string {
  let base: URL;
  try { base = new URL(baseUrl); }
  catch { throw configurationError("AI 服务地址无效。", "LANHU_AI_BASE_URL 必须是完整的 HTTP(S) URL。"); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.hash) {
    throw configurationError("AI 服务地址无效。", "LANHU_AI_BASE_URL 只支持不带凭据的 HTTP(S) URL。");
  }
  const path = base.pathname.replace(/\/+$/, "");
  base.pathname = /\/chat\/completions$/i.test(path) ? path : `${path}/chat/completions`;
  base.search = "";
  return base.toString();
}

export function validateAiBaseUrl(value: string): string {
  const baseUrl = value.trim();
  if (!baseUrl) throw configurationError("AI 服务地址不能为空。", "填写 OpenAI 兼容服务的基础地址。");
  endpointFor(baseUrl);
  return baseUrl.replace(/\/+$/, "");
}

function readApiKey(config: AiConfig): string | undefined {
  const direct = config.aiApiKey?.trim();
  if (direct) return direct;
  if (!config.aiApiKeyFile || !existsSync(config.aiApiKeyFile)) return undefined;
  try {
    const value = readFileSync(config.aiApiKeyFile, "utf8").trim();
    if (!value) throw configurationError("AI API 密钥文件为空。", config.aiApiKeyFile);
    return value;
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw configurationError("AI API 密钥文件不可读。", config.aiApiKeyFile);
  }
}

export function hasAiApiKey(config: AiConfig): boolean {
  if (config.aiApiKey?.trim()) return true;
  if (!config.aiApiKeyFile || !existsSync(config.aiApiKeyFile)) return false;
  try { return Boolean(readFileSync(config.aiApiKeyFile, "utf8").trim()); }
  catch { return false; }
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => {
    if (typeof part === "string") return part;
    if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") return (part as { text: string }).text;
    return "";
  }).join("");
}

function upstreamError(message: string, details?: string): McpError {
  return new McpError("AI_UNAVAILABLE", message, "检查 AI 服务地址、网络和本机配置后重试；原始描述不会被覆盖。", details);
}

export async function optimizeDescription(
  options: { config: AiConfig; scope: DescriptionScope; text: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ text: string; model: string }> {
  const input = options.text.trim();
  if (!input) throw new McpError("FLOW_INVALID", "描述不能为空。", "先填写描述后再点击 AI 优化。");
  if (input.length > MAX_INPUT) throw new McpError("FLOW_INVALID", "描述过长，无法提交给 AI。", "缩短描述后重试。");
  if (!options.config.aiBaseUrl || !options.config.aiModel) throw configurationError("尚未配置 AI 描述优化服务。");
  const endpoint = endpointFor(options.config.aiBaseUrl);
  const apiKey = readApiKey(options.config);
  const scopeLabel = options.scope === "module" ? "整个模块的需求与业务逻辑" : options.scope === "page" ? "单个页面的开发说明" : "页面跳转的业务说明";
  const system = [
    "你是资深前端产品和交互需求编辑。",
    "把用户提供的口语描述整理成清晰、可执行的开发需求正文。",
    "必须保留原始事实、页面名称、条件、数字和约束，不得新增页面、交互、业务规则、接口或数据。",
    "可以按目标、流程、状态和边界条件组织，但只输出优化后的正文，不要 Markdown 代码块、标题前缀或解释。",
  ].join("\n");
  const user = `说明范围：${scopeLabel}\n原始描述：\n${input}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1_000, options.config.aiTimeoutMs || 30_000));
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model: options.config.aiModel, temperature: 0.2, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      signal: controller.signal,
    });
  } catch (error) {
    throw upstreamError(error instanceof Error && error.name === "AbortError" ? "AI 服务请求超时。" : "AI 服务请求失败。", error instanceof Error ? error.message : undefined);
  } finally { clearTimeout(timeout); }
  if (!response.ok) throw upstreamError(`AI 服务返回 HTTP ${response.status}。`, String(response.status));
  let payload: unknown;
  try { payload = await response.json(); }
  catch { throw upstreamError("AI 服务返回了无效 JSON。", "response body is not JSON"); }
  const record = payload && typeof payload === "object" ? payload as { choices?: unknown; model?: unknown } : {};
  const first = Array.isArray(record.choices) ? record.choices[0] : undefined;
  const message = first && typeof first === "object" ? (first as { message?: unknown; text?: unknown }) : undefined;
  const raw = message && typeof message === "object" && "message" in message
    ? (message.message && typeof message.message === "object" ? (message.message as { content?: unknown }).content : undefined)
    : message?.text;
  const text = contentText(raw).trim();
  if (!text) throw upstreamError("AI 服务没有返回可用的优化文本。", "empty completion");
  if (text.length > MAX_OUTPUT) throw upstreamError("AI 返回文本过长，未覆盖原始描述。", `超过 ${MAX_OUTPUT} 字符`);
  return { text, model: typeof record.model === "string" && record.model.trim() ? record.model : options.config.aiModel };
}
