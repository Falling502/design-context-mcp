// Real production stdio verification. No fixture, REST or screenshot fallback.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = process.argv[2];
if (!url || new URL(url).hostname !== 'www.figma.com') throw new Error('Provide the exact target Figma frame URL.');
const folder = join(root, '.lanhu/acceptance', 'figma-visibility-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(folder, { recursive: true });
const report = { source: 'live-figma-plugin-production-stdio', startedAt: new Date().toISOString(), url, accepted: false, fullFileImageAcceptance: false, calls: [], assets: [], failures: [] };
const client = new Client({ name: 'figma-visibility-live-check', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js')], env: { ...process.env, LANHU_PROJECT_ROOT: root, FIGMA_TRANSPORT: 'plugin' }, stderr: 'pipe' });
let stderr = '';
transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
const call = async (name, args, allowError = false) => {
  const start = Date.now();
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  const data = JSON.parse(response.content.find(item => item.type === 'text').text);
  report.calls.push({ name, elapsedMs: Date.now() - start, isError: Boolean(response.isError) });
  if (response.isError && !allowError) throw new Error(JSON.stringify(data));
  return { data, isError: Boolean(response.isError) };
};
const check = (value, message) => { if (!value) throw new Error(message); };
const fullNode = async context => context.fullNodeFile ? JSON.parse(await readFile(context.fullNodeFile.path, 'utf8')) : context.selectedNode;
try {
  await client.connect(transport);
  report.bridgeBefore = (await call('design_figma_bridge_status', {})).data;
  const fileKey = new URL(url).pathname.split('/')[2];
  const beforeFile = report.bridgeBefore.files.find(file => file.fileKey === fileKey);
  check(beforeFile, 'Target file plugin is not connected; no REST/browser fallback was attempted.');
  const context = (await call('design_read_page', { url, provider: 'figma', includeAssets: true })).data;
  await writeFile(join(folder, 'context.json'), JSON.stringify(context, null, 2));
  check(context.designContext?.source === 'figma-local-plugin', 'Wrong design source');
  const node = await fullNode(context.designContext);
  const ids = [];
  const walk = n => { ids.push(n.id); for (const child of n.children || []) walk(child); };
  walk(node);
  const visibility = context.designContext.layerVisibility;
  check(visibility.length === ids.length && visibility.every(layer => ids.includes(layer.nodeId)), 'Incomplete layer visibility');
  check(context.assets.every(asset => asset.usage === 'current-page' && !asset.hiddenReasons.length), 'Hidden reserve appeared in current assets');
  check(context.hiddenAssets.every(asset => asset.usage === 'hidden-reserve' && asset.hiddenReasons.length), 'Hidden reasons missing');
  report.layerCount = ids.length;
  report.hiddenLayerCount = visibility.filter(layer => !layer.effectiveVisible).length;
  report.assetCounts = context.assetCounts;
  report.hiddenAssets = context.hiddenAssets;
  check(context.assetCounts.currentPage === context.assets.length && context.assetCounts.hiddenReserve === context.hiddenAssets.length && context.assetCounts.total === context.assets.length + context.hiddenAssets.length, 'Asset counts differ from classified lists');
  const listed = (await call('design_list_assets', { url, provider: 'figma' })).data;
  check(JSON.stringify(listed.assets) === JSON.stringify(context.assets) && JSON.stringify(listed.hiddenAssets) === JSON.stringify(context.hiddenAssets), 'Read/list classifications differ');
  for (const asset of context.assets) {
    const saved = (await call('design_download_asset', { pageUrl: url, provider: 'figma', assetUrl: asset.url })).data;
    const bytes = await readFile(saved.path);
    check(bytes.length > 0 && createHash('sha256').update(bytes).digest('hex') === saved.sha256, 'Current asset download/hash mismatch');
    report.assets.push(saved);
  }
  const metadata = (await call('design_read_page', { url, provider: 'figma', includeAssets: false })).data;
  check(JSON.stringify(await fullNode(metadata.designContext)) === JSON.stringify(node), 'Original layer JSON changed or hidden nodes disappeared');
  check(metadata.assets.length === 0 && metadata.hiddenAssets.length === 0, 'Assets returned despite includeAssets=false');
  report.originalLayersUnchanged = true;
  const hiddenSvg = context.hiddenAssets.find(asset => asset.resourceRole === 'vector-export' && asset.hiddenReasons.some(reason => reason.code === 'ancestor-hidden') && !asset.hiddenReasons.some(reason => reason.code === 'self-hidden')) || context.hiddenAssets.find(asset => asset.resourceRole === 'vector-export');
  if (hiddenSvg) {
    const nested = new URL(url); nested.searchParams.set('node-id', hiddenSvg.nodeId.replaceAll(':', '-'));
    const hidden = (await call('design_read_page', { url: nested.toString(), provider: 'figma', includeAssets: true })).data;
    check(hidden.designContext.selectedVisibility.usage === 'hidden-reserve' && hidden.assets.length === 0 && !hidden.imageChecks, 'Hidden node metadata unexpectedly exported');
    check(JSON.stringify(hidden.designContext.selectedVisibility.hiddenReasons) === JSON.stringify(hiddenSvg.hiddenReasons), 'Direct node read lost the hiding ancestor');
    const failure = await call('design_download_asset', { pageUrl: url, provider: 'figma', assetUrl: hiddenSvg.url }, true);
    check(failure.isError && JSON.parse(failure.data.details).exportAttempted === false, 'Hidden export failure was not classified before export');
    report.hiddenNodeRead = { nodeId: hiddenSvg.nodeId, visibility: hidden.designContext.selectedVisibility, exportFailure: failure.data };
  }
  const directory = (await call('design_list_pages', { url, provider: 'figma', includeThumbnails: false })).data;
  report.directory = directory.pages.map(page => ({ id: page.id, name: page.name, visible: page.visible }));
  const hiddenPage = directory.pages.find(page => page.visible === false);
  if (hiddenPage) {
    const hidden = (await call('design_read_page', { url: hiddenPage.pageUrl, provider: 'figma', includeAssets: false })).data;
    check(hidden.designContext.selectedVisibility.usage === 'hidden-reserve' && !hidden.imageChecks, 'Hidden page metadata could not be read');
    report.hiddenPageRead = { id: hiddenPage.id, name: hiddenPage.name, visibility: hidden.designContext.selectedVisibility };
  }
  report.bridgeAfter = (await call('design_figma_bridge_status', {})).data;
  check(beforeFile.session === report.bridgeAfter.files.find(file => file.fileKey === fileKey)?.session, 'Session changed during classification check');
  report.accepted = true;
} catch (error) { report.failures.push(error.message); }
finally {
  await client.close().catch(() => {});
  report.finishedAt = new Date().toISOString();
  await writeFile(join(folder, 'runtime.log'), stderr);
  await writeFile(join(folder, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: join(folder, 'report.json'), accepted: report.accepted, layerCount: report.layerCount, assetCounts: report.assetCounts, downloadedCurrentAssets: report.assets.length, originalLayersUnchanged: report.originalLayersUnchanged, failures: report.failures }, null, 2));
  if (!report.accepted) process.exitCode = 1;
}
