import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface AppConfig {
  projectRoot: string;
  storageStatePath: string;
  figmaStorageStatePath?: string;
  figmaStorageStateConfigured?: boolean;
  figmaAccessToken?: string;
  figmaAccessTokenFile?: string;
  figmaTransport?: "plugin" | "api";
  figmaTransportConfigured?: boolean;
  figmaBridgeConfigFile?: string;
  mockplusStorageStatePath?: string;
  mockplusStorageStateConfigured?: boolean;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiModel?: string;
  aiApiKey?: string;
  aiApiKeyFile?: string;
  aiSettingsFile?: string;
  aiTimeoutMs?: number;
  visualJudgeEnabled: boolean;
  visualJudgeApiStyle: "openai-compatible" | "ollama";
  visualJudgeBaseUrl?: string;
  visualJudgeModel?: string;
  visualJudgeApiKey?: string;
  visualJudgeApiKeyFile?: string;
  visualJudgeTimeoutMs: number;
  downloadDir: string;
  flowDir: string;
  browserExecutablePath?: string;
  headless: boolean;
  timeoutMs: number;
  maxDownloadBytes: number;
  viewport: { width: number; height: number };
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function parseNumber(value: string | undefined, fallback: number, minimum: number, maximum?: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.max(minimum, Math.floor(parsed));
  return maximum === undefined ? clamped : Math.min(maximum, clamped);
}

function resolveFromRoot(root: string, value: string | undefined, fallback: string): string {
  const candidate = value || fallback;
  return resolve(root, candidate.replace(/^~(?=$|[\\/])/, homedir()));
}

function readAiSettings(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

function settingString(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const projectRoot = resolve(env.LANHU_PROJECT_ROOT || process.cwd());
  const fileValues: Record<string, string> = {};
  if (env === process.env) {
    const envFile = resolve(projectRoot, ".env");
    if (existsSync(envFile)) {
      for (const rawLine of readFileSync(envFile, "utf8").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || !line.includes("=")) continue;
        const [key, ...rest] = line.split("=");
        const value = rest.join("=").trim().replace(/^['"]|['"]$/g, "");
        if (key.trim()) fileValues[key.trim()] = value;
      }
    }
  }
  const get = (key: string): string | undefined => env[key] ?? fileValues[key];
  const storageStatePath = resolveFromRoot(projectRoot, get("LANHU_STORAGE_STATE"), ".auth/storage-state.json");
  const figmaSpecificState = resolveFromRoot(projectRoot, get("FIGMA_STORAGE_STATE"), ".auth/figma-storage-state.json");
  const mockplusSpecificState = resolveFromRoot(projectRoot, get("MOCKPLUS_STORAGE_STATE"), ".auth/mockplus-storage-state.json");
  const aiSettingsFile = resolveFromRoot(projectRoot, get("LANHU_AI_SETTINGS_FILE"), ".auth/ai-settings.json");
  const persistedAi = readAiSettings(aiSettingsFile);
  const getAi = (envKey: string, fileKey: string): string | undefined => get(envKey) ?? settingString(persistedAi[fileKey]);
  return {
    projectRoot,
    storageStatePath,
    // Prefer an existing platform-specific session automatically. An
    // explicitly configured path remains authoritative even when missing so
    // a typo produces AUTH_REQUIRED instead of silently using another account.
    figmaStorageStatePath: get("FIGMA_STORAGE_STATE")
      ? figmaSpecificState
      : existsSync(figmaSpecificState) ? figmaSpecificState : storageStatePath,
    figmaStorageStateConfigured: Boolean(get("FIGMA_STORAGE_STATE")),
    figmaAccessToken: get("FIGMA_ACCESS_TOKEN") || undefined,
    figmaAccessTokenFile: resolveFromRoot(projectRoot, get("FIGMA_ACCESS_TOKEN_FILE"), ".auth/figma-api-token"),
    figmaTransport: get("FIGMA_TRANSPORT") === "api" ? "api" : "plugin",
    figmaTransportConfigured: Boolean(get("FIGMA_TRANSPORT")),
    figmaBridgeConfigFile: get("FIGMA_BRIDGE_CONFIG_FILE") ? resolveFromRoot(projectRoot, get("FIGMA_BRIDGE_CONFIG_FILE"), "") : undefined,
    mockplusStorageStatePath: get("MOCKPLUS_STORAGE_STATE")
      ? mockplusSpecificState
      : existsSync(mockplusSpecificState) ? mockplusSpecificState : storageStatePath,
    mockplusStorageStateConfigured: Boolean(get("MOCKPLUS_STORAGE_STATE")),
    aiProvider: getAi("LANHU_AI_PROVIDER", "provider") || undefined,
    aiBaseUrl: getAi("LANHU_AI_BASE_URL", "baseUrl") || undefined,
    aiModel: getAi("LANHU_AI_MODEL", "model") || undefined,
    aiApiKey: get("LANHU_AI_API_KEY") || undefined,
    aiApiKeyFile: resolveFromRoot(projectRoot, get("LANHU_AI_API_KEY_FILE"), ".auth/ai-api-key"),
    aiSettingsFile,
    aiTimeoutMs: parseNumber(getAi("LANHU_AI_TIMEOUT_MS", "timeoutMs"), 30_000, 1_000, 180_000),
    visualJudgeEnabled: parseBoolean(get("LANHU_VISUAL_JUDGE_ENABLED"), false),
    visualJudgeApiStyle: get("LANHU_VISUAL_JUDGE_API_STYLE") === "ollama" ? "ollama" : "openai-compatible",
    visualJudgeBaseUrl: get("LANHU_VISUAL_JUDGE_BASE_URL") || undefined,
    visualJudgeModel: get("LANHU_VISUAL_JUDGE_MODEL") || undefined,
    visualJudgeApiKey: get("LANHU_VISUAL_JUDGE_API_KEY") || undefined,
    visualJudgeApiKeyFile: resolveFromRoot(projectRoot, get("LANHU_VISUAL_JUDGE_API_KEY_FILE"), ".auth/visual-judge-api-key"),
    visualJudgeTimeoutMs: parseNumber(get("LANHU_VISUAL_JUDGE_TIMEOUT_MS"), 90_000, 1_000, 300_000),
    downloadDir: resolveFromRoot(projectRoot, get("LANHU_DOWNLOAD_DIR"), "downloads"),
    flowDir: resolveFromRoot(projectRoot, get("LANHU_FLOW_DIR"), ".lanhu/flows"),
    browserExecutablePath: get("LANHU_BROWSER_EXECUTABLE_PATH") || undefined,
    headless: parseBoolean(get("LANHU_HEADLESS"), true),
    timeoutMs: parseNumber(get("LANHU_TIMEOUT_MS"), 30_000, 1_000, 180_000),
    maxDownloadBytes: parseNumber(get("LANHU_MAX_DOWNLOAD_BYTES"), 50 * 1024 * 1024, 1, 500 * 1024 * 1024),
    viewport: {
      width: parseNumber(get("LANHU_DEFAULT_VIEWPORT_WIDTH"), 1_440, 320, 4_096),
      height: parseNumber(get("LANHU_DEFAULT_VIEWPORT_HEIGHT"), 900, 320, 4_096),
    },
  };
}
