import { pathToFileURL } from "node:url";
import { startServer } from "./server.js";

export const PACKAGE_NAME = "lanhu-mcp";

export async function main(): Promise<void> {
  await startServer();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
