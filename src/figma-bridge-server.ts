// WebSocket request envelope, FILE_INFO registration and socket-bound response
// correlation adapted from southleft/figma-console-mcp, MIT, pinned in
// THIRD_PARTY_NOTICES.md. This subset deliberately exposes read/export only.
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { BRIDGE_METHODS, BRIDGE_PROTOCOL, type BridgeFile, type BridgeMethod } from "./figma-bridge-protocol.js";

export interface BridgeServerOptions { token: string; port: number; timeoutMs?: number; maxPayload?: number; heartbeatMs?: number }
export async function startFigmaBridge(options: BridgeServerOptions) {
  const clients = new Map<string, { ws: WebSocket; info: BridgeFile; busy?: string }>();
  const alive = new WeakSet<WebSocket>();
  const heartbeats = new WeakMap<WebSocket, { controlPongs: number; applicationPongs: number }>();
  const missedHeartbeat = new WeakSet<WebSocket>();
  const recentDisconnects: Array<{ at: string; fileKey?: string; code: number; missedHeartbeat: boolean; controlPongs: number; applicationPongs: number }> = [];
  const pending = new Map<string, { ws: WebSocket; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  const sameToken = (value: string | undefined): boolean => {
    const actual = Buffer.from(value || "");
    const expected = Buffer.from(options.token);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
  const sendCommand = (fileKey: string, method: BridgeMethod, params: Record<string, unknown> = {}): Promise<unknown> => new Promise((resolve, reject) => {
    const client = clients.get(fileKey);
    if (!client || client.ws.readyState !== WebSocket.OPEN) return reject(new Error("目标 Figma 文件没有连接插件；请在该文件运行本地桥接插件。"));
    if (params.session !== undefined && params.session !== client.info.session) return reject(new Error("插件会话已改变，请重新读取页面。"));
    if (params.revision !== undefined && params.revision !== client.info.revision) return reject(new Error("设计文件已修改，请重新读取页面。"));
    if (client.busy) return reject(new Error("插件仍在处理上一次请求；完成后重试，不会排队重放。"));
    const id = randomUUID();
    client.busy = id;
    const timer = setTimeout(() => {
      pending.delete(id);
      // Keep busy until the actual reply/disconnection: an export cannot be
      // cancelled in Figma. Never enqueue calls behind an abandoned request.
      reject(new Error("Figma 插件请求超时；等待当前操作完成或重新运行插件。"));
    }, options.timeoutMs ?? 120_000);
    pending.set(id, { ws: client.ws, resolve, reject, timer });
    client.ws.send(JSON.stringify({ id, method, params: { ...params, fileKey, revision: params.revision ?? client.info.revision } }), error => {
      if (!error) return;
      clearTimeout(timer); pending.delete(id); client.busy = undefined; reject(error);
    });
  });
  const authorized = (req: IncomingMessage) => sameToken(req.headers.authorization?.replace(/^Bearer /, ""));
  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    // No CORS or unauthenticated browser control endpoint.
    if (!authorized(req)) { res.writeHead(401).end('{"error":"Unauthorized"}'); return; }
    try {
      if (req.method === "GET" && req.url === "/status") {
        res.end(JSON.stringify({ protocol: BRIDGE_PROTOCOL, pid: process.pid, files: [...clients.values()].map(c => ({ ...c.info, busy: Boolean(c.busy), heartbeats: heartbeats.get(c.ws) })), recentDisconnects })); return;
      }
      if (req.method !== "POST" || req.url !== "/command") { res.writeHead(404).end("{}"); return; }
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new Error("请求过大"); chunks.push(Buffer.from(chunk)); }
      const { fileKey, method, params } = JSON.parse(Buffer.concat(chunks).toString());
      if (!/^[A-Za-z0-9_-]+$/.test(fileKey) || !BRIDGE_METHODS.includes(method) || (params != null && (typeof params !== "object" || Array.isArray(params)))) throw new Error("不支持的只读请求");
      const result = await sendCommand(fileKey, method, params || {});
      res.end(JSON.stringify({ result }));
    } catch (error) { res.writeHead(409).end(JSON.stringify({ error: error instanceof Error ? error.message : "桥接失败" })); }
  };
  const server = createServer(handleRequest);
  const ipv6Server = createServer(handleRequest);
  const wss = new WebSocketServer({ noServer: true, maxPayload: options.maxPayload ?? 96 * 1024 * 1024 });
  for (const loopbackServer of [server, ipv6Server]) loopbackServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== "/plugin" || !sameToken(url.searchParams.get("token") || undefined)) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws));
  });
  wss.on("connection", ws => {
    alive.add(ws);
    const heartbeatCounts = { controlPongs: 0, applicationPongs: 0 };
    heartbeats.set(ws, heartbeatCounts);
    ws.on("pong", () => { heartbeatCounts.controlPongs++; alive.add(ws); });
    let identified: string | undefined;
    const handshakeTimer = setTimeout(() => { if (!identified) ws.close(1008, "FILE_INFO required"); }, 10_000);
    ws.send(JSON.stringify({ type: "SERVER_HELLO", protocol: BRIDGE_PROTOCOL }));
    ws.on("message", raw => {
      try {
        // Valid traffic is also evidence of liveness. Some native relays do
        // not forward WebSocket control frames; use an application ping too.
        const message = JSON.parse(raw.toString());
        alive.add(ws);
        if (message.type === "PONG") { heartbeatCounts.applicationPongs++; return; }
        if (message.type === "FILE_INFO") {
          const data = message.data;
          if (!data || !/^[A-Za-z0-9_-]+$/.test(data.fileKey) || typeof data.fileName !== "string" || !Number.isSafeInteger(data.revision) || data.revision < 0 || !["plugin", "user-confirmed"].includes(data.identitySource)) throw new Error("Invalid file identity");
          if (identified && identified !== data.fileKey) throw new Error("File changed; reconnect required");
          const existing = clients.get(data.fileKey);
          if (existing && existing.ws !== ws) { ws.close(1008, "File already connected"); return; }
          identified = data.fileKey;
          clearTimeout(handshakeTimer);
          const info: BridgeFile = { fileKey: data.fileKey, fileName: data.fileName, identitySource: data.identitySource, revision: data.revision, session: existing?.info.session || randomUUID() };
          clients.set(data.fileKey, { ws, info, busy: existing?.busy });
          ws.send(JSON.stringify({ type: "CONNECTED", data: info }));
          return;
        }
        const client = identified ? clients.get(identified) : undefined;
        if (client?.ws !== ws) return;
        if (message.type === "DOCUMENT_CHANGE" && Number.isSafeInteger(message.revision) && message.revision >= client.info.revision) client.info.revision = message.revision;
        if (client.busy === message.id) client.busy = undefined;
        const request = pending.get(message.id);
        // A matching ID from another file/socket must never resolve a call.
        if (!request || request.ws !== ws) return;
        clearTimeout(request.timer); pending.delete(message.id);
        if (message.error) request.reject(new Error(String(message.error)));
        else if (message.result?.fileKey !== identified) request.reject(new Error("Figma 返回的文件标识不匹配"));
        else request.resolve({ ...message.result, session: client.info.session });
      } catch { ws.close(1008, "Invalid bridge message"); }
    });
    ws.on("error", () => undefined);
    ws.on("close", code => {
      clearTimeout(handshakeTimer);
      recentDisconnects.push({ at: new Date().toISOString(), ...(identified ? { fileKey: identified } : {}), code, missedHeartbeat: missedHeartbeat.has(ws), ...heartbeatCounts });
      if (recentDisconnects.length > 5) recentDisconnects.shift();
      if (identified && clients.get(identified)?.ws === ws) clients.delete(identified);
      for (const [id, request] of pending) if (request.ws === ws) { clearTimeout(request.timer); pending.delete(id); request.reject(new Error("Figma 插件连接已断开；未自动重放请求。")); }
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
  const port = (server.address() as { port: number }).port;
  try {
    // localhost can resolve to ::1 first on Windows. Listen on both loopback
    // addresses; never use an all-interface address to solve name resolution.
    await new Promise<void>((resolve, reject) => { ipv6Server.once("error", reject); ipv6Server.listen({ host: "::1", port, ipv6Only: true }, () => { ipv6Server.off("error", reject); resolve(); }); });
  } catch (error) {
    if (!["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"].includes((error as NodeJS.ErrnoException).code || "")) {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await new Promise<void>(resolve => wss.close(() => resolve()));
      throw error;
    }
  }
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) { missedHeartbeat.add(ws); ws.terminate(); continue; }
      alive.delete(ws);
      if (ws.readyState === WebSocket.OPEN) { ws.ping(); ws.send(JSON.stringify({ type: "PING" })); }
    }
  }, options.heartbeatMs ?? 25_000);
  heartbeat.unref();
  return {
    port,
    close: async () => {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await Promise.all([server, ipv6Server].filter(item => item.listening).map(item => new Promise<void>(resolve => item.close(() => resolve()))));
      await new Promise<void>(resolve => wss.close(() => resolve()));
    },
  };
}
