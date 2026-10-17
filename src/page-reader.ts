import type { PageDomInput, PageSummary } from "./types.js";

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function inferPageId(urlValue: string, html = ""): string | null {
  const explicit = html.match(/data-page-id\s*=\s*["']([^"']+)["']/i)?.[1];
  if (explicit) return explicit;
  try {
    const url = new URL(urlValue);
    const hashPath = url.hash.replace(/^#/, "").split("?")[0];
    const path = hashPath || url.pathname;
    const segments = path.split("/").map((item) => item.trim()).filter(Boolean);
    return segments.at(-1) || null;
  } catch {
    return null;
  }
}

export function readPageDom(input: PageDomInput): PageSummary {
  const maxTextLength = Math.max(1, input.maxTextLength ?? 20_000);
  const text = normalizeText(input.text).slice(0, maxTextLength);
  const links = input.links
    .map((link) => ({ href: link.href.trim(), text: normalizeText(link.text) }))
    .filter((link) => link.href);
  return {
    url: input.url,
    title: normalizeText(input.title) || "Untitled Lanhu page",
    pageId: inferPageId(input.url),
    viewport: input.viewport,
    text,
    links,
    assets: input.assets,
    warnings: input.warnings || [],
  };
}
