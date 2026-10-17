import { homedir } from "node:os";
import { resolve } from "node:path";

export interface AppConfig {
  projectRoot: string;
  storageStatePath: string;
  downloadDir: string;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const projectRoot = resolve(env.LANHU_PROJECT_ROOT || process.cwd());
  return {
    projectRoot,
    storageStatePath: resolveFromRoot(projectRoot, env.LANHU_STORAGE_STATE, ".auth/storage-state.json"),
    downloadDir: resolveFromRoot(projectRoot, env.LANHU_DOWNLOAD_DIR, "downloads"),
    headless: parseBoolean(env.LANHU_HEADLESS, true),
    timeoutMs: parseNumber(env.LANHU_TIMEOUT_MS, 30_000, 1_000, 180_000),
    maxDownloadBytes: parseNumber(env.LANHU_MAX_DOWNLOAD_BYTES, 50 * 1024 * 1024, 1, 500 * 1024 * 1024),
    viewport: {
      width: parseNumber(env.LANHU_DEFAULT_VIEWPORT_WIDTH, 1_440, 320, 4_096),
      height: parseNumber(env.LANHU_DEFAULT_VIEWPORT_HEIGHT, 900, 320, 4_096),
    },
  };
}
