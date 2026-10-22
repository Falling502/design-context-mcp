import { loadConfig } from "./config.js";
import { createBrowserManager } from "./browser.js";
import { startFlowEditor } from "./flow-editor.js";

const flag = process.argv.find((value) => value.startsWith("--url="));
const urlIndex = process.argv.indexOf("--url");
const projectUrl = flag?.slice(6) || (urlIndex >= 0 ? process.argv[urlIndex + 1] : undefined);
const config = loadConfig();
const manager = createBrowserManager(config);
const editor = await startFlowEditor({ config, manager, projectUrl });
console.log(`蓝湖交互式流程编辑器：${editor.url}`);
const close = async () => { await editor.close(); await manager.close(); };
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
