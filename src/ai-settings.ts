import { randomBytes } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AppConfig } from "./config.js";
import { hasAiApiKey, validateAiBaseUrl } from "./ai.js";
import { McpError } from "./errors.js";

export interface EditableAiSettings {
  provider: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  apiKeyConfigured: boolean;
}

export interface AiSettingsInput {
  provider: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  apiKey?: string;
}

function settingsFile(config: AppConfig): string {
  return config.aiSettingsFile || resolve(config.projectRoot, ".auth/ai-settings.json");
}

function apiKeyFile(config: AppConfig): string {
  return config.aiApiKeyFile || resolve(config.projectRoot, ".auth/ai-api-key");
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomBytes(8).toString("hex")}`;
  try {
    await writeFile(temporary, contents, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export function aiSettingsFromConfig(config: AppConfig): EditableAiSettings {
  return {
    provider: config.aiProvider || "custom",
    baseUrl: config.aiBaseUrl || "",
    model: config.aiModel || "",
    timeoutMs: config.aiTimeoutMs || 30_000,
    apiKeyConfigured: hasAiApiKey(config),
  };
}

export async function persistAiSettings(config: AppConfig, input: AiSettingsInput): Promise<EditableAiSettings> {
  const provider = input.provider.trim() || "custom";
  const baseUrl = input.baseUrl.trim() ? validateAiBaseUrl(input.baseUrl) : "";
  const model = input.model.trim();
  const timeoutMs = Number.isFinite(input.timeoutMs) ? Math.max(1_000, Math.min(180_000, Math.floor(input.timeoutMs))) : 30_000;
  const key = input.apiKey === undefined ? undefined : input.apiKey.trim();
  if (key !== undefined && /[\r\n]/.test(key)) throw new McpError("AI_NOT_CONFIGURED", "API 密钥格式无效。", "移除密钥中的换行后重试。");
  await atomicWrite(settingsFile(config), JSON.stringify({ provider, baseUrl, model, timeoutMs }, null, 2) + "\n");
  config.aiProvider = provider;
  config.aiBaseUrl = baseUrl || undefined;
  config.aiModel = model || undefined;
  config.aiTimeoutMs = timeoutMs;
  if (key !== undefined) {
    if (key) {
      await atomicWrite(apiKeyFile(config), `${key}\n`);
      // Keep the key in its dedicated local file; optimizeDescription reads it
      // on demand, so the shared AppConfig never needs to retain the secret.
      config.aiApiKey = undefined;
    } else {
      await unlink(apiKeyFile(config)).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
      config.aiApiKey = undefined;
    }
  }
  return aiSettingsFromConfig(config);
}

