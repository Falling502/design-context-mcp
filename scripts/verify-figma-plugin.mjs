// Live acceptance runner: use the installed, running plugin. No fixtures,
// recorded API responses, REST requests or screenshot fallback.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = process.argv[2];
if (!url || new URL(url).hostname !== 'www.figma.com') throw new Error('Usage: node scripts/verify-figma-plugin.mjs <https://www.figma.com/design/...>');
const reportRoot = join(root, '.lanhu', 'acceptance', `figma-plugin-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await mkdir(reportRoot, { recursive: true });
const report = { source: 'live-local-figma-plugin', startedAt: new Date().toISOString(), url, fullFileAccepted: false, pages: [], failures: [], calls: [] };
const client = new Client({ name: 'figma-plugin-live-acceptance', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist', 'index.js')], env: { ...process.env, LANHU_PROJECT_ROOT: root, LANHU_RUNTIME_MANIFEST: join(root, '.lanhu', 'runtime.json'), FIGMA_TRANSPORT: 'plugin' }, stderr: 'pipe' });
let stderr = '';
transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
const call = async (name, args) => {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  const data = result.content?.find(item => item.type === 'text')?.text;
  const json = data ? JSON.parse(data) : {};
  report.calls.push({ name, elapsedMs: Date.now() - started, isError: Boolean(result.isError) });
  if (result.isError) throw new Error(JSON.stringify(json));
  return { json, result };
};
try {
  await client.connect(transport);
  const status = (await call('design_figma_bridge_status', {})).json;
  report.bridge = status;
  const fileKey = new URL(url).pathname.split('/')[2];
  if (!status.files.some(file => file.fileKey === fileKey)) throw new Error('Target file plugin is not connected; no REST/browser fallback was attempted.');
  const directory = (await call('design_list_pages', { url, provider: 'figma', includeThumbnails: false })).json;
  await writeFile(join(reportRoot, 'directory.json'), JSON.stringify(directory, null, 2));
  if (!directory.pages.length) throw new Error('Empty page list is not acceptance.');
  for (const page of directory.pages) {
    const item = { id: page.id, name: page.name, visible: page.visible, accepted: false };
    report.pages.push(item);
    try {
      const context = (await call('design_read_page', { url: page.pageUrl, provider: 'figma', includeAssets: true })).json;
      if (context.designContext?.source !== 'figma-local-plugin' || context.designContext.selectedNodeId !== page.id) throw new Error('Wrong source or selected node');
      const contextFile = join(reportRoot, `${page.id.replaceAll(':', '-')}-context.json`);
      await writeFile(contextFile, JSON.stringify(context, null, 2));
      item.context = contextFile;
      item.assetCounts = context.assetCounts;
      item.hiddenAssets = context.hiddenAssets || [];
      item.assetScope = 'current-page';
      item.reserveExportStatus = item.hiddenAssets.length ? 'not-requested' : 'none';
      const fullNode = context.designContext.fullNodeFile ? JSON.parse(await readFile(context.designContext.fullNodeFile.path, 'utf8')) : context.designContext.selectedNode;
      const propertyErrors = [];
      const inspect = node => { for (const error of node?.propertyErrors || []) propertyErrors.push({ nodeId: node.id, ...error }); for (const child of node?.children || []) inspect(child); };
      inspect(fullNode);
      item.propertyErrors = propertyErrors;
      item.assets = [];
      for (const asset of context.assets || []) {
        const downloaded = (await call('design_download_asset', { pageUrl: page.pageUrl, provider: 'figma', assetUrl: asset.url })).json;
        const originalBytes = await readFile(downloaded.path);
        const originalHash = createHash('sha256').update(originalBytes).digest('hex');
        if (!originalBytes.length || originalHash !== downloaded.sha256) throw new Error('Node asset download/hash mismatch');
        item.assets.push({ sourceUrl: asset.url, path: downloaded.path, sha256: originalHash, bytes: originalBytes.length, mimeType: downloaded.mimeType });
      }
      const { json: exported, result } = await call('design_export_page', { url: page.pageUrl, provider: 'figma' });
      const bytes = await readFile(exported.path);
      const hash = createHash('sha256').update(bytes).digest('hex');
      const image = result.content[exported.contentIndex];
      if (!bytes.length || hash !== exported.sha256 || image?.type !== 'image' || !Buffer.from(image.data, 'base64').equals(bytes) || exported.pageId !== page.id) throw new Error('Original bytes/hash/node mismatch');
      Object.assign(item, { accepted: true, path: exported.path, sha256: hash, bytes: bytes.length, mimeType: exported.mimeType });
      if (propertyErrors.length) { item.accepted = false; report.failures.push({ pageId: page.id, stage: 'node-properties', errors: propertyErrors }); }
    } catch (error) { item.error = error.message; report.failures.push({ pageId: page.id, error: error.message }); }
  }
  try {
    const all = (await call('design_list_pages', { url, provider: 'figma', includeThumbnails: true })).json;
    report.allImageChecks = all.thumbnailChecks;
    if (all.thumbnailChecks?.length !== directory.pages.length) throw new Error('Incomplete full-list download checks');
  } catch (error) { report.failures.push({ stage: 'all-images', error: error.message }); }
  const accepted = report.pages.filter(page => page.accepted);
  if (accepted.length >= 2) {
    const flow = (await call('design_connect_pages', { projectUrl: url, provider: 'figma', fromPageId: accepted[0].id, toPageId: accepted[1].id, label: '插件实时验收', description: '同一文件真实原图节点连线' })).json;
    report.flowPath = flow.path;
    report.flowContext = (await call('design_get_flow_context', { projectUrl: url, provider: 'figma', includeSidebar: true, pageIds: accepted.slice(0, 2).map(page => page.id) })).json;
  } else report.failures.push({ stage: 'flow', error: 'At least two accepted original-image nodes required' });
  report.currentPageImagesAccepted = report.pages.length > 0 && report.pages.every(page => page.accepted) && !report.failures.length;
  // Current-use downloads do not prove exports of retained hidden reserves.
  report.fullFileAccepted = report.currentPageImagesAccepted && report.pages.every(page => !page.hiddenAssets?.length);
} catch (error) { report.failures.push({ stage: 'setup-or-transport', error: error.message }); }
finally {
  report.finishedAt = new Date().toISOString();
  await client.close().catch(() => {});
  await writeFile(join(reportRoot, 'runtime.log'), stderr);
  await writeFile(join(reportRoot, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: join(reportRoot, 'report.json'), fullFileAccepted: report.fullFileAccepted, accepted: report.pages.filter(page => page.accepted).length, total: report.pages.length, failures: report.failures }, null, 2));
  if (!report.fullFileAccepted) process.exitCode = 1;
}
