import { describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, readFile, rename, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const moduleUrl = (name: string) => JSON.stringify(pathToFileURL(require.resolve(name)).href);

describe("stable stdio runtime", () => {
  it("reloads after draining, notifies tools, recovers without replay, and rejects a broken release", async () => {
    const folder = await mkdtemp(join(tmpdir(), "lanhu-reload-"));
    const marker = join(folder, "runtime.json");
    const gate = join(folder, "finish-slow");
    const started = join(folder, "slow-started");
    const sideEffects = join(folder, "crash-calls");
    const worker = (version: string) => `
      import {McpServer} from ${moduleUrl("@modelcontextprotocol/sdk/server/mcp.js")};
      import {StdioServerTransport} from ${moduleUrl("@modelcontextprotocol/sdk/server/stdio.js")};
      import {z} from ${moduleUrl("zod")};
      import {writeFile,appendFile,access} from 'node:fs/promises';
      import {setTimeout as delay} from 'node:timers/promises';
      const server = new McpServer({name:'reload-fixture',version:'1.0.0'});
      const result = () => ({content:[{type:'text',text:'${version}'}]});
      server.registerTool('version',{},async()=>result());
      server.registerTool('slow',{},async()=>{await writeFile(${JSON.stringify(started)},'started');while(true){try{await access(${JSON.stringify(gate)});break;}catch{await delay(25);}}return result();});
      server.registerTool('crash',{},async()=>{await appendFile(${JSON.stringify(sideEffects)},'called\\n');setTimeout(()=>process.exit(2),10);return new Promise(()=>{});});
      ${version === "v2" ? "server.registerTool('added_after_reload',{},async()=>result());" : ""}
      server.server.setRequestHandler(z.object({method:z.literal('lanhu/shutdown')}),async()=>({}));
      await server.connect(new StdioServerTransport());
    `;
    const v1 = join(folder, "v1.mjs");
    const v2 = join(folder, "v2.mjs");
    const broken = join(folder, "broken.mjs");
    await writeFile(v1, worker("v1"));
    await writeFile(v2, worker("v2"));
    await writeFile(broken, "throw new Error('broken release');");
    const publish = async (revision: string, workerPath: string) => {
      const temporary = `${marker}.tmp`;
      await writeFile(temporary, JSON.stringify({ revision, workerPath }));
      await rename(temporary, marker);
    };
    await publish("v1", v1);
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", pathToFileURL(require.resolve("tsx")).href, resolve(root, "src/index.ts")], cwd: root, env: { ...process.env, LANHU_RUNTIME_MANIFEST: marker } as Record<string, string>, stderr: "pipe" });
    let logs = "";
    transport.stderr?.on("data", (bytes) => { logs += bytes.toString(); });
    const client = new Client({ name: "reload-test", version: "1.0.0" });
    let changes = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes++; });
    try {
      await client.connect(transport);
      const parentPid = transport.pid;
      expect((await client.callTool({ name: "version" })).content).toEqual([{ type: "text", text: "v1" }]);
      const slow = client.callTool({ name: "slow" });
      await vi.waitFor(async () => { await access(started); }, { timeout: 5000 });
      await publish("v2", v2);
      await vi.waitFor(() => expect(logs).toContain("prepared v2"), { timeout: 10000 });
      expect(changes).toBe(0);
      await writeFile(gate, "finish");
      expect((await slow).content).toEqual([{ type: "text", text: "v1" }]);
      await vi.waitFor(() => expect(changes).toBe(1), { timeout: 10000 });
      expect((await client.callTool({ name: "version" })).content).toEqual([{ type: "text", text: "v2" }]);
      expect((await client.listTools()).tools.map(t => t.name)).toContain("added_after_reload");
      expect(transport.pid).toBe(parentPid);

      const crashed = await client.callTool({ name: "crash" });
      expect(crashed.isError).toBe(true);
      expect(JSON.stringify(crashed)).toContain("RUNTIME_UNAVAILABLE");
      await vi.waitFor(() => expect(changes).toBe(2), { timeout: 10000 });
      expect((await readFile(sideEffects, "utf8")).trim().split("\n")).toEqual(["called"]);
      expect((await client.callTool({ name: "version" })).content).toEqual([{ type: "text", text: "v2" }]);
      expect(transport.pid).toBe(parentPid);

      await publish("broken", broken);
      await vi.waitFor(() => expect(logs).toContain("keeping previous worker"), { timeout: 10000 });
      expect((await client.callTool({ name: "version" })).content).toEqual([{ type: "text", text: "v2" }]);
      expect(changes).toBe(2);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}\n${logs}`);
    } finally {
      await client.close();
      await rm(folder, { recursive: true, force: true });
    }
  }, 45000);
});
