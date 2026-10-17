import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { runAuth } from "./browser.js";

export async function main(): Promise<void> {
  await runAuth(loadConfig());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
