// Real local browser and production MCP comparison. The reference is a
// declared test UI, not a platform export or a claimed business restoration.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createImplementationBrowser } from '../dist/implementation-browser.js';
import { loadConfig } from '../dist/config.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const folder = join(root, '.lanhu/acceptance', 'card-background-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(folder, { recursive: true });
const background = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="340" height="140"><defs><linearGradient id="g"><stop stop-color="#e7efff"/><stop offset="1" stop-color="#f5ecff"/></linearGradient></defs><rect width="340" height="140" rx="16" fill="url(#g)"/><circle cx="310" cy="18" r="90" fill="#bacbfa" opacity=".6"/><path d="M0 120Q150 35 340 125" stroke="#fff" stroke-width="12" fill="none"/></svg>');
const other = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="340" height="140"><rect width="340" height="140" fill="#edf0ff"/></svg>');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const http = createServer((req, res) => {
  if (req.url === '/background.svg' || req.url === '/other.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml' }); res.end(req.url === '/background.svg' ? background : other); return; }
  const source = req.url === '/solid' ? 'none' : req.url === '/wrong' ? 'url(/other.svg)' : 'url(/background.svg)';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><style>body{margin:0;background:#f6f8fb;font-family:Arial,sans-serif;padding:20px;box-sizing:border-box}h1{font-size:20px;margin:0 0 18px}.card{padding:24px;border-radius:16px;background-color:#edf0ff;background-image:${source};background-size:cover;box-sizing:border-box;width:340px;height:140px}.card h2{font-size:24px;margin:0 0 12px}.card p{font-size:14px;color:#53617b;margin:0}small{display:block;margin-top:18px;color:#748099}</style><h1>Card background fixture</h1><article id="card" class="card"><h2>Member benefits</h2><p>Original image and content layout</p></article><small>Browser fixture; not a production design.</small></html>`);
});
http.listen(0, '127.0.0.1'); await once(http, 'listening');
const url = `http://127.0.0.1:${http.address().port}`;
const browser = createImplementationBrowser(loadConfig({ LANHU_PROJECT_ROOT: root }));
const client = new Client({ name: 'card-background-acceptance', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js')], env: { ...process.env, LANHU_PROJECT_ROOT: root }, stderr: 'pipe' });
let logs = ''; transport.stderr?.on('data', bytes => { logs += bytes; });
const report = { source: 'real-browser-production-stdio-test-fixture', accepted: false, reports: {} };
try {
  const original = await browser.capture({ url: url + '/original', width: 380, height: 260 });
  const path = join(folder, 'reference.png'); await writeFile(path, original.screenshot); await browser.close();
  await client.connect(transport);
  for (const mode of ['solid', 'wrong', 'original']) {
    const response = await client.callTool({ name: 'design_compare_implementation', arguments: { referencePath: path, implementationUrl: url + '/' + mode, viewport: { width: 380, height: 260 }, expectedElements: [{ selector: '#card', backgroundImages: [{ nodeId: 'fixture:card', fillIndex: 0, sourceUrl: url + '/background.svg', sha256: hash(background), scaleMode: 'FILL', origin: 'node-fill' }] }] } }, undefined, { timeout: 120000 });
    const result = JSON.parse(response.content[0].text);
    if (response.isError) throw new Error(JSON.stringify(result));
    report.reports[mode] = result;
  }
  if (!report.reports.solid.styleAudit.issues.some(issue => issue.code === 'BACKGROUND_IMAGE_MISSING')) throw new Error('Solid replacement was not caught');
  if (!report.reports.wrong.styleAudit.issues.some(issue => issue.code === 'BACKGROUND_IMAGE_MISMATCH')) throw new Error('Wrong image was not caught');
  if (report.reports.original.status !== 'passed' || report.reports.original.metrics.similarity !== 100) throw new Error('Original background did not pass');
  if (!(await readFile(report.reports.original.files.reference)).equals(original.screenshot)) throw new Error('Reference changed');
  report.accepted = true;
} catch (error) { report.error = error.message; }
finally {
  await client.close().catch(() => {}); await browser.close(); await new Promise(resolve => http.close(resolve));
  await writeFile(join(folder, 'report.json'), JSON.stringify(report, null, 2)); await writeFile(join(folder, 'runtime.log'), logs);
  console.log(JSON.stringify({ accepted: report.accepted, path: join(folder, 'report.json'), cases: Object.fromEntries(Object.entries(report.reports).map(([mode, item]) => [mode, { status: item.status, similarity: item.metrics.similarity, issues: item.styleAudit.issues.map(issue => issue.code), viewer: item.files.viewer }])), error: report.error }, null, 2));
  if (!report.accepted) process.exitCode = 1;
}
