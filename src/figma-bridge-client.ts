import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppConfig } from "./config.js";
import type { AssetRequestResult } from "./browser.js";
import { McpError } from "./errors.js";
import { imageMatchesMime } from "./image-content.js";
import { BRIDGE_PROTOCOL, parseBridgeAsset, type BridgeFile, type BridgeMethod } from "./figma-bridge-protocol.js";

interface Credentials { port: number; token: string }
async function writeGeneratedFile(path: string, text: string): Promise<void> {
  try { if (await readFile(path, "utf8") === text) return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  // Figma watches installed development files. A status check must not
  // reload a running plugin by touching unchanged code or UI files.
  await writeFile(path, text, { mode: 0o600 });
}
export interface BridgeStatus {
  protocol: string;
  pid: number;
  files: Array<BridgeFile & { busy: boolean; heartbeats?: { controlPongs: number; applicationPongs: number } }>;
  recentDisconnects?: Array<{ at: string; fileKey?: string; code: number; missedHeartbeat: boolean; controlPongs: number; applicationPongs: number }>;
}
export function createFigmaBridgeClient(config: AppConfig) {
  const credentialsPath = config.figmaBridgeConfigFile || join(homedir(), ".design-context-mcp", "figma-bridge.json");
  let credentialsPromise: Promise<Credentials> | undefined;
  const credentials = () => credentialsPromise ||= (async () => {
    await mkdir(dirname(credentialsPath), { recursive: true });
    try { await writeFile(credentialsPath, JSON.stringify({ port: 19431, token: randomBytes(32).toString("hex") }), { flag: "wx", mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const value = JSON.parse(await readFile(credentialsPath, "utf8"));
    if (!Number.isInteger(value.port) || value.port < 1024 || value.port > 65535 || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error("本机 Figma 桥接配置无效");
    return value as Credentials;
  })();
  const request = async (path: string, body?: unknown, timeout = 2_000): Promise<any> => {
    const value = await credentials();
    const response = await fetch(`http://127.0.0.1:${value.port}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${value.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeout), redirect: "error" });
    const result = await response.json() as any;
    if (!response.ok) throw new McpError("PROVIDER_UNAVAILABLE", typeof result.error === "string" ? result.error : "Figma 本机桥接请求失败。", "运行目标文件的 Design Context Bridge 插件，查看 design_figma_bridge_status；不会改走 403 网页或 REST 通道。");
    return result;
  };
  let starting: Promise<BridgeStatus> | undefined;
  const ensure = (): Promise<BridgeStatus> => starting ||= (async () => {
    try { return await request("/status"); } catch (error) { if (error instanceof McpError) throw error; }
    await credentials();
    const sibling = fileURLToPath(new URL("./figma-bridge-daemon.js", import.meta.url));
    const daemon = existsSync(sibling) ? sibling : join(config.projectRoot, "dist", "figma-bridge-daemon.js");
    const child = spawn(process.execPath, [daemon, credentialsPath], { detached: true, stdio: "ignore", windowsHide: true });
    let spawnError: Error | undefined;
    child.once("error", error => { spawnError = error; }); child.unref();
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (spawnError) break;
      try { return await request("/status"); } catch (error) { if (error instanceof McpError) throw error; }
    }
    throw new McpError("PROVIDER_UNAVAILABLE", "Figma 本机桥接服务未启动。", "先运行 npm run build，再调用 design_figma_bridge_status。", spawnError?.message);
  })().then(value => { starting = undefined; if (value.protocol !== BRIDGE_PROTOCOL) throw new Error("Figma 桥接协议版本不兼容"); return value; }, error => { starting = undefined; throw error; });
  let queue = Promise.resolve();
  const command = async (fileKey: string, method: BridgeMethod, params: Record<string, unknown> = {}): Promise<any> => {
    const previous = queue; let release!: () => void;
    queue = new Promise(resolve => { release = resolve; }); await previous;
    try {
      const status = await ensure();
      if (!status.files.some(file => file.fileKey === fileKey)) throw new McpError("PROVIDER_UNAVAILABLE", `Figma 文件 ${fileKey} 未连接本地插件。`, "调用 design_figma_bridge_status 准备插件；在目标文件导入并运行 manifest.json。不会等待 REST 配额，也不会重试 403 网页。");
      const value = (await request("/command", { fileKey, method, params }, 125_000)).result;
      if (value?.fileKey !== fileKey || !Number.isSafeInteger(value.revision) || typeof value.session !== "string") throw new McpError("PROVIDER_MISMATCH", "Figma 插件返回的文件身份无效。", "在目标文件重新运行插件。");
      if (params.revision !== undefined && value.revision !== params.revision) throw new McpError("FLOW_CONFLICT", "读取期间 Figma 文件已修改。", "重新读取页面后再保存或下载。");
      return value;
    } finally { release(); }
  };
  const preparePlugin = async (targetUrl?: string) => {
    const value = await credentials();
    const source = join(config.projectRoot, "figma-plugin", "design-context");
    const folder = join(config.projectRoot, ".lanhu", "figma-plugin");
    await mkdir(folder, { recursive: true });
    for (const filename of ["manifest.json", "code.js", "ui.html"]) {
      let text = await readFile(join(source, filename), "utf8");
      if (filename === "ui.html") text = text.replace("__BRIDGE_CONFIG__", JSON.stringify({ port: value.port, token: value.token, protocol: BRIDGE_PROTOCOL }));
      if (filename === "manifest.json") {
        const manifest = JSON.parse(text);
        manifest.networkAccess = { ...manifest.networkAccess, allowedDomains: ["none"], devAllowedDomains: [`ws://localhost:${value.port}`] };
        text = JSON.stringify(manifest, null, 2) + "\n";
      }
      await writeGeneratedFile(join(folder, filename), text);
    }
    const runtime = (await readFile(join(source, "code.js"), "utf8")).split("// DESKTOP_ENTRY:")[0];
    const webWorker = await readFile(join(source, "scripter-worker.js"), "utf8");
    const scriptPath = join(folder, "web-scripter.js");
    const webConfig = JSON.stringify({ port: value.port, token: value.token, protocol: BRIDGE_PROTOCOL, url: targetUrl });
    const script = `// Design Context read-only bridge for Figma web via Scripter.\n// Contains local pairing; do not publish or share this generated file.\n${runtime}\n${webWorker}\nconst bridgeWindow = createWindow({title:"Design Context Bridge",width:390,height:330}, designContextWebWorker);\nconst bridgeRuntime = createDesignContextBridge(figma, message => bridgeWindow.send(message));\nbridgeWindow.onmessage = event => bridgeRuntime.receive(event.data);\nbridgeWindow.send(${webConfig});\ntry { await bridgeWindow; } finally { bridgeRuntime.close(); }\n`;
    await writeGeneratedFile(scriptPath, script);
    const setupPath = join(folder, "web-setup.html");
    const escapedScript = script.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const setupHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Figma 网页桥接设置</title><style>body{max-width:850px;margin:40px auto;padding:0 24px;font:15px/1.7 system-ui;color:#202330}button,a{margin-right:16px}button{padding:10px 18px;cursor:pointer}textarea{display:block;width:100%;height:300px;margin-top:20px}#result{min-height:1.7em}</style><h1>Figma 网页桥接</h1><p>在目标 Figma 网页文件中运行社区 <a href="https://www.figma.com/community/plugin/757836922707087381/scripter" target="_blank" rel="noreferrer">Scripter</a>，新建脚本，粘贴以下内容并运行。桥接窗口中确认当前文件链接，保持脚本运行；如浏览器询问本地网络访问则允许。</p><button id="copy">复制完整桥接脚本</button><span id="result"></span><p>脚本只读取节点和官方导出原图。文件中含本机配对信息，请勿公开或分享。当前仍需真实 Figma 网页实测，不能把本地模拟当作已通过。</p><textarea id="script" readonly spellcheck="false">${escapedScript}</textarea><script>document.getElementById('copy').onclick=async()=>{const area=document.getElementById('script');try{await navigator.clipboard.writeText(area.value);document.getElementById('result').textContent='已复制，请粘贴到 Scripter';}catch{area.focus();area.select();document.getElementById('result').textContent='已全选，请按 Ctrl+C';}};</script></html>`;
    await writeGeneratedFile(setupPath, setupHtml);
    const status = await ensure();
    return { ...status, transport: "local-plugin", web: { scriptPath, setupPath, communityPlugin: "https://www.figma.com/community/plugin/757836922707087381/scripter", instructions: "打开 setupPath 一键复制脚本。在 Figma 网页版目标文件运行社区 Scripter，新建脚本，粘贴并运行；在弹出的桥接窗口确认当前文件链接。保持脚本运行；若浏览器询问本地网络访问则允许。无需桌面版或本地 manifest。此通道仍需真实浏览器实测，连接失败明确报错，不回退 REST 或 403 网页。" }, manifestPath: join(folder, "manifest.json"), instructions: "网页版使用 web.setupPath 与社区 Scripter；桌面版可导入 manifestPath 后运行 Design Context Bridge。文件标识无法自动获得时需在桥接窗口确认当前文件链接。" };
  };
  const requestAsset = async (raw: string, referer: string): Promise<AssetRequestResult> => {
    const asset = parseBridgeAsset(raw, referer);
    let value;
    try { value = await command(asset.fileKey, asset.format === "IMAGE" ? "GET_IMAGE" : "EXPORT_NODE", { nodeId: asset.nodeId, session: asset.session, revision: asset.revision, format: asset.format, imageHash: asset.imageHash, maxBytes: config.maxDownloadBytes }); }
    catch (error) {
      if (asset.format !== "IMAGE" && error instanceof Error && error.message.includes("目标节点或父级已隐藏")) {
        throw new McpError("ASSET_NOT_ALLOWED", error.message, "该项属于隐藏备用内容；读取 hiddenAssets.hiddenReasons 查看具体层级。当前状态未调用官方导出，不会自动修改图层可见性或替换图片。", JSON.stringify({ nodeId: asset.nodeId, usage: "hidden-reserve", stage: "before-export", exportAttempted: false }));
      }
      throw error;
    }
    const image = value.image;
    if (image?.node?.id !== asset.nodeId || image.format !== asset.format || (asset.format !== "IMAGE" && image.scale !== 1) || (asset.format === "IMAGE" && image.imageHash !== asset.imageHash)) throw new McpError("PROVIDER_MISMATCH", "Figma 导出结果不是所选节点的原图。", "不会用其他节点或缩图替代，请重新读取目标节点。");
    if (typeof image.base64 !== "string" || !image.base64.length || image.base64.length > Math.ceil(config.maxDownloadBytes / 3) * 4) throw new McpError("DOWNLOAD_TOO_LARGE", "Figma 导出图片为空或超过大小限制。", "不会自动缩小图片；检查节点或调整 LANHU_MAX_DOWNLOAD_BYTES。");
    const body = Buffer.from(image.base64, "base64");
    if (body.toString("base64") !== image.base64 || body.length !== image.byteLength || body.length > config.maxDownloadBytes || !body.length || !imageMatchesMime(body, image.mimeType)) throw new McpError("THUMBNAIL_UNAVAILABLE", "Figma 导出字节、大小或图片格式校验失败。", "检查平台原图；不会生成或替换图片。");
    if ((asset.format === "PNG" && image.mimeType !== "image/png") || (asset.format === "SVG" && image.mimeType !== "image/svg+xml")) throw new McpError("THUMBNAIL_UNAVAILABLE", "Figma 导出格式与请求不一致。", "重新导出目标节点。");
    return { status: 200, body, contentType: image.mimeType, contentLength: body.length };
  };
  return { ensure, command, preparePlugin, requestAsset };
}
export type FigmaBridgeClient = ReturnType<typeof createFigmaBridgeClient>;
