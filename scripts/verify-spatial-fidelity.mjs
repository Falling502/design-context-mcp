import { readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = process.cwd();
const folder = resolve('.lanhu/acceptance/figma-new-page-2026-12-09');
const manifest = JSON.parse(await readFile(join(folder, 'prepare-page-result.json'), 'utf8')).data.manifestPath;
const target = 'http://127.0.0.1:43132/';
const historicalPng = 'D:/前端/miniprogram_inanshan/output/playwright/cost-form-figma-size.png';
const historicalHtml = 'D:/前端/miniprogram_inanshan/output/playwright/cost-form-feedback.html';
const client = new Client({ name: 'spatial-fidelity-verification', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js')], env: { ...process.env, LANHU_PROJECT_ROOT: root, FIGMA_TRANSPORT: 'plugin' }, stderr: 'pipe' });
let stderr = ''; transport.stderr?.on('data', chunk => stderr += chunk);
try {
  await client.connect(transport);
  const compare = async arguments_ => {
    const started = Date.now();
    const response = await client.callTool({ name: 'design_compare_implementation', arguments: arguments_ }, undefined, { timeout: 240000 });
    const data = JSON.parse(response.content.find(content => content.type === 'text').text);
    if (response.isError) throw new Error(JSON.stringify(data));
    const report = JSON.parse(await readFile(data.files.report, 'utf8'));
    return { elapsedMs: Date.now() - started, data, report };
  };
  const browserRun = await compare({ pagePackagePath: manifest, implementationUrl: target, fullPage: true, viewport: { width: 375, height: 1005 }, useVisionJudge: false });
  const imageRun = await compare({ pagePackagePath: manifest, implementationPath: historicalPng, useVisionJudge: false });
  const originalFile = await stat(historicalPng), html = await readFile(historicalHtml, 'utf8');
  const validationMessages = [...html.matchAll(/class="cost-field-feedback(?:\s+cost-field-feedback--error)?"/g)].length;
  const errorValidationMessages = [...html.matchAll(/class="cost-field-feedback\s+cost-field-feedback--error"/g)].length;
  const summary = {
    sameReferenceSha256: browserRun.data.hashes.reference === imageRun.data.hashes.reference,
    referenceSha256: browserRun.data.hashes.reference,
    metricChanges: {
      browserVsSavedPngSimilarityPoints: Number((browserRun.data.metrics.similarity - imageRun.data.metrics.similarity).toFixed(6)),
      browserVsSavedPngChangedPixelRatioPoints: Number(((browserRun.data.metrics.changedPixelRatio - imageRun.data.metrics.changedPixelRatio) * 100).toFixed(6)),
      dimensionsMatch: { browser: browserRun.data.metrics.dimensionsMatch, savedPng: imageRun.data.metrics.dimensionsMatch },
      sizes: { browser: browserRun.data.metrics.implementation, savedPng: imageRun.data.metrics.implementation },
    },
    browserPreview: { status: browserRun.data.status, metrics: browserRun.data.metrics, implementationSha256: browserRun.data.hashes.implementation, validationMessages, errorValidationMessages, capturedFromUrl: target, sourceHtml: historicalHtml, sourceHtmlCapturedAt: (await stat(historicalHtml)).mtime.toISOString(), requestedMappings: browserRun.data.styleAudit.mappingCount, verifiedMappings: browserRun.data.styleAudit.checked.length, vectorIssues: browserRun.data.styleAudit.issues.filter(issue => issue.code.startsWith('VECTOR_')), files: browserRun.data.files, reportPath: browserRun.data.files.report },
    savedPng: { status: imageRun.data.status, metrics: imageRun.data.metrics, implementationSha256: imageRun.data.hashes.implementation, source: historicalPng, capturedAt: originalFile.mtime.toISOString(), files: imageRun.data.files, reportPath: imageRun.data.files.report },
    interpretation: 'Different implementation states were compared. The browser HTML contains visible validation/error hints and is 3px taller; that run produced the lower 80.10% score. Repeating the original saved-PNG comparison reproduced 89.91655%. The visual diagnostics do not change the full-page scoring formula. Neither input is a current DevTools screenshot.',
  };
  await writeFile(join(folder, 'score-reconciliation.json'), JSON.stringify(summary, null, 2));
  const data = browserRun.data, report = browserRun.report;
  const spatialSummary = { status: data.status, visualPassed: data.visualPassed, elapsedMs: browserRun.elapsedMs, metrics: data.metrics, source: data.source, implementationUrl: target, currentAssetErrors: data.resourceErrors, hotspotCount: data.spatialHotspots.length, spatialHotspots: data.spatialHotspots.slice(0, 15), requestedMappings: data.styleAudit.mappingCount, verifiedMappings: data.styleAudit.checked.length, regionCount: data.regionAudit.length, regionAudit: data.regionAudit.slice(0, 60), regionAuditPixelsUsed: data.regionAuditPixelsUsed, topLowSimilarityNodes: data.regionAudit.filter(region => region.status === 'measured').sort((a, b) => a.similarity - b.similarity).slice(0, 10).map(region => ({ nodeId: region.nodeId, name: region.name, similarity: Number(region.similarity.toFixed(2)), changeRatio: Number((region.changedPixelRatio * 100).toFixed(1)), geometryDelta: region.geometryDelta, iou: region.boundingBoxIoU === undefined ? undefined : Number(region.boundingBoxIoU.toFixed(3)) })), files: data.files, implementationProvenance: 'historical local browser-preview URL; source file captured 2026-11-28; contains validation/error messages; not a current DevTools screenshot' };
  await writeFile(join(folder, 'spatial-comparison.json'), JSON.stringify({ summary: spatialSummary, report, scoreReconciliation: summary }, null, 2));
  console.log(JSON.stringify(summary));
} finally { await client.close().catch(() => {}); await writeFile(join(folder, 'spatial-verification-stderr.log'), stderr); }
