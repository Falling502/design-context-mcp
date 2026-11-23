import { watchFile, unwatchFile } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

type Manifest = { revision: string; workerPath: string };
type Backend = { client: Client; revision: string; closing: boolean };

export async function startRuntimeHost(): Promise<void> {
  const manifestPath = process.env.LANHU_RUNTIME_MANIFEST || fileURLToPath(new URL("../.lanhu/runtime.json", import.meta.url));
  const host = new Server({ name: "lanhu-mcp", version: "0.1.0" }, { capabilities: { tools: { listChanged: true } } });
  let active: Backend;
  let stopping = false;
  let connected = false;
  let inFlight = 0;
  let releaseDrain: (() => void) | undefined;
  let switching: Promise<void> | undefined;
  let preparing: Promise<void> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let queuedChange = false;
  const crashes: number[] = [];
  const log = (message: string) => process.stderr.write(`[lanhu-runtime] ${message}\n`);
  const manifest = async (): Promise<Manifest> => {
    const data: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    return z.object({ revision: z.string().min(1), workerPath: z.string().min(1) }).parse(data);
  };
  const dispose = async (backend: Backend) => {
    backend.closing = true;
    try { await backend.client.request({ method: "lanhu/shutdown" }, z.object({}), { timeout: 5000 }); } catch { /* Dead/older workers can close through stdio. */ }
    await backend.client.close().catch(() => undefined);
  };
  const spawn = async (next: Manifest): Promise<Backend> => {
    const client = new Client({ name: "lanhu-runtime-host", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath, args: [...process.execArgv, next.workerPath], cwd: process.cwd(), env: process.env as Record<string, string>, stderr: "pipe" });
    const backend: Backend = { client, revision: next.revision, closing: false };
    // Worker logs may include sensitive details. Keep stderr local to the
    // process and emit only fixed lifecycle messages from this launcher.
    transport.stderr?.on("data", () => undefined);
    try {
      await client.connect(transport, { timeout: 15_000 });
      await client.listTools(undefined, { timeout: 15_000 });
    } catch (error) { await client.close().catch(() => undefined); throw error; }
    client.onclose = () => {
      if (stopping || backend.closing || backend !== active) return;
      const now = Date.now();
      while (crashes.length && crashes[0] < now - 60_000) crashes.shift();
      crashes.push(now);
      if (crashes.length > 3) { log("worker repeatedly exited; automatic recovery stopped"); return; }
      log("worker exited; recovering without replaying unfinished tools");
      retryTimer = setTimeout(() => void reload(true), 100);
    };
    return backend;
  };
  const use = async <T>(action: (client: Client) => Promise<T>): Promise<T> => {
    if (switching) await switching;
    if (stopping) throw new Error("MCP launcher is closing");
    inFlight++;
    const current = active;
    try { return await action(current.client); }
    finally { inFlight--; if (!inFlight) releaseDrain?.(); }
  };
  const reload = async (force = false): Promise<void> => {
    if (stopping) return;
    if (preparing) { queuedChange = true; return; }
    preparing = (async () => {
      let candidate: Backend | undefined;
      try {
        const next = await manifest();
        if (!force && next.revision === active.revision) return;
        candidate = await spawn(next);
        log(`prepared ${next.revision}; waiting for active requests`);
        let releaseSwitch!: () => void;
        switching = new Promise<void>((resolve) => { releaseSwitch = resolve; });
        try {
          if (inFlight) await new Promise<void>((resolve) => { releaseDrain = resolve; });
          if (stopping) { await dispose(candidate); candidate = undefined; return; }
          const previous = active;
          active = candidate;
          candidate = undefined;
          log(`active ${active.revision}`);
          if (connected) await host.notification({ method: "notifications/tools/list_changed" }).catch(() => undefined);
          // Cleanup is initiated before accepting further calls, and it never
          // replays a tool (notably local flow writes) on the new worker.
          await dispose(previous);
        } finally { releaseDrain = undefined; switching = undefined; releaseSwitch(); }
      } catch {
        if (candidate) await dispose(candidate);
        log("new worker failed initialization; keeping previous worker");
      }
    })();
    await preparing;
    preparing = undefined;
    if (queuedChange) { queuedChange = false; void reload(); }
  };
  active = await spawn(await manifest());
  host.setRequestHandler(ListToolsRequestSchema, async () => use(client => client.listTools()));
  host.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      return await use(client => client.callTool(request.params, undefined, { timeout: 300_000, signal: extra.signal }));
    } catch {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code: "RUNTIME_UNAVAILABLE", message: "MCP 工作进程不可用，未自动重放本次操作。", recovery: "进程恢复后可重新读取；保存操作请先核对本地流程文件。" }) }] };
    }
  });
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    unwatchFile(manifestPath);
    if (retryTimer) clearTimeout(retryTimer);
    releaseDrain?.();
    if (preparing) await preparing;
    await dispose(active);
    await host.close().catch(() => undefined);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  process.stdin.once("end", () => void stop());
  watchFile(manifestPath, { interval: 250, persistent: false }, () => void reload());
  await host.connect(new StdioServerTransport());
  connected = true;
  log(`active ${active.revision}`);
}
