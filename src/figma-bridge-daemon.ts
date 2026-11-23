import { readFileSync } from "node:fs";
import { startFigmaBridge } from "./figma-bridge-server.js";

try {
  const { port, token } = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid bridge configuration");
  await startFigmaBridge({ port, token });
} catch (error) {
  // Concurrent MCP workers may race to start the one shared service.
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") process.stderr.write(`Figma bridge: ${error instanceof Error ? error.message : "startup failed"}\n`);
  process.exitCode = 1;
}
