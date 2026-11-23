import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, cp, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const revision = randomUUID();
const release = join(root, '.lanhu', 'runtime', revision);
await mkdir(release, { recursive: true });
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const result = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json'), '--outDir', release, '--noEmitOnError'], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error || result.status !== 0) {
  console.error('Build failed; the running MCP keeps its previous version.');
  process.exitCode = result.status || 1;
} else {
  await cp(release, join(root, 'dist'), { recursive: true });
  const manifest = join(root, '.lanhu', 'runtime.json');
  const temporary = `${manifest}.${revision}.tmp`;
  await writeFile(temporary, JSON.stringify({ revision, workerPath: join(release, 'worker.js'), builtAt: new Date().toISOString() }), { flag: 'wx' });
  await rename(temporary, manifest);
  console.log(`Build ready: ${revision}; connected launchers reload after active requests finish.`);
}
