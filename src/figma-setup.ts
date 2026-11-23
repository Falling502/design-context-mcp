import { loadConfig } from "./config.js";
import { createFigmaBridgeClient } from "./figma-bridge-client.js";

try {
  const status = await createFigmaBridgeClient(loadConfig()).preparePlugin(process.argv[2]);
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Figma bridge setup failed"}\n`);
  process.exitCode = 1;
}
