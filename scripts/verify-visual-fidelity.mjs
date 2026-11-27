// Production stdio + real local Chromium/HTTP. This is a documented test UI,
// not a restoration of a user's design and not new external-platform evidence.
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
const folder = join(root, '.lanhu/acceptance', 'visual-fidelity-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(folder, { recursive: true });
const report = { source: 'real-local-http-chromium-production-stdio', baselineType: 'test-ui-browser-baseline-not-platform-design', accepted: false, calls: [], externalPlatformVerification: false };
const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="#2764e7"/><path d="M14 24l7 7 13-15" stroke="white" stroke-width="4" fill="none"/></svg>';
const server = createServer((req, res) => {
  if (req.url === '/icon.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(icon); return; }
  if (req.url?.includes('missing')) { res.writeHead(404); res.end('missing'); return; }
  const bad = req.url === '/broken';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Visual fidelity test fixture</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#17243c;font-family:Arial,sans-serif}.app{padding:24px;display:grid;gap:18px}
    /* design-node: demo:title; role: page heading; layout: normal document flow */
    #title{font-family:${bad ? 'Georgia,serif' : 'Arial,sans-serif'};font-size:${bad ? 32 : 24}px;font-weight:700;line-height:32px;margin:0}
    .intro{color:#65738a;margin:0;font-size:14px}.card{padding:20px;border-radius:16px;background:${bad ? '#dcd4ee' : '#fff'};display:flex;gap:16px;align-items:center;box-shadow:0 6px 20px #2138520d}.icon{width:48px;height:48px;flex-shrink:0;background:url(/icon.svg) center/contain}.detail{display:grid;gap:5px}.detail strong{font-size:18px}.detail small{color:#69798e}.status{margin-left:auto;border-radius:20px;background:#e9f8ed;color:#208242;padding:6px 10px;font-size:12px}.button{display:flex;justify-content:center;align-items:center;gap:8px;background:#2764e7;color:white;border-radius:12px;padding:14px;font-size:15px}.button::before{content:"";width:18px;height:18px;background:url(/${bad ? 'missing' : 'icon'}.svg) center/contain}.footer{font-size:12px;color:#7b879a;text-align:center}
    </style><main class="app"><h1 id="title" data-design-node-id="demo:title">Account overview</h1><p class="intro">Real browser verification fixture</p><article class="card"><span class="icon"></span><div class="detail"><strong>Workspace access</strong><small>Updated just now</small></div><span class="status">Active</span></article><div class="button">Continue to workspace</div><p class="footer">This sample is not a restored design page.</p></main></html>`);
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const address = `http://127.0.0.1:${server.address().port}`;
const baselineBrowser = createImplementationBrowser(loadConfig({ LANHU_PROJECT_ROOT: root }));
const client = new Client({ name: 'visual-live-acceptance', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js')], env: { ...process.env, LANHU_PROJECT_ROOT: root }, stderr: 'pipe' });
let logs = ''; transport.stderr?.on('data', bytes => { logs += bytes; });
const call = async args => {
  const started = Date.now();
  const result = await client.callTool({ name: 'design_compare_implementation', arguments: args }, undefined, { timeout: 120000 });
  const data = JSON.parse(result.content.find(item => item.type === 'text').text);
  report.calls.push({ elapsedMs: Date.now() - started, isError: Boolean(result.isError) });
  if (result.isError) throw new Error(JSON.stringify(data));
  return data;
};
const check = (value, message) => { if (!value) throw new Error(message); };
try {
  const baseline = await baselineBrowser.capture({ url: address + '/baseline', width: 480, height: 360 });
  const referencePath = join(folder, 'test-ui-reference.png'); await writeFile(referencePath, baseline.screenshot);
  const heading = baseline.elements.find(element => element.nodeId === 'demo:title');
  const fontFamily = heading.actualFonts.find(font => font.glyphCount > 0).familyName;
  await baselineBrowser.close();
  await client.connect(transport);
  const names = (await client.listTools()).tools.map(tool => tool.name);
  check(['design_compare_implementation', 'design_validate_extraction', 'design_get_implementation_guide'].every(name => names.includes(name)), 'Missing visual tools');
  const args = { referencePath, viewport: { width: 480, height: 360 }, expectedElements: [{ nodeId: 'demo:title', fontFamily, fontSize: 24, fontWeight: 700, lineHeight: 32 }] };
  report.broken = await call({ ...args, implementationUrl: address + '/broken' });
  check(report.broken.status === 'failed' && report.broken.resourceErrors.length > 0 && report.broken.styleAudit.issues.some(issue => issue.code === 'STYLE_MISMATCH'), 'Broken page/font/background was not caught');
  report.fixed = await call({ ...args, implementationUrl: address + '/fixed' });
  check(report.fixed.status === 'passed' && report.fixed.metrics.similarity >= 95 && report.fixed.metrics.ssim >= 0.95, 'Corrected test UI did not pass documented thresholds');
  check(report.fixed.browser.browserLaunches === 1 && report.broken.browser.browserLaunches === 1, 'Capture browser was not reused');
  const bytes = await readFile(report.fixed.files.reference);
  check(bytes.equals(baseline.screenshot) && createHash('sha256').update(bytes).digest('hex') === report.fixed.hashes.reference, 'Reference changed');
  report.screenshotOnly = await call({ referencePath, implementationPath: report.fixed.files.implementation });
  check(report.screenshotOnly.visualPassed && report.screenshotOnly.status === 'needs-review', 'Image-only result falsely claimed DOM/fonts were verified');
  report.accepted = true;
} catch (error) { report.failure = error.message; }
finally {
  await client.close().catch(() => {}); await baselineBrowser.close();
  await new Promise(resolve => server.close(resolve));
  await writeFile(join(folder, 'runtime.log'), logs);
  await writeFile(join(folder, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: join(folder, 'report.json'), accepted: report.accepted, brokenSimilarity: report.broken?.metrics?.similarity, fixedSimilarity: report.fixed?.metrics?.similarity, fixedStatus: report.fixed?.status, brokenViewer: report.broken?.files?.viewer, fixedViewer: report.fixed?.files?.viewer, failure: report.failure }, null, 2));
  if (!report.accepted) process.exitCode = 1;
}
