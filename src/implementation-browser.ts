import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import type { AppConfig } from "./config.js";
import { McpError } from "./errors.js";
import { imageMatchesMime } from "./image-content.js";
import { inspectImage, MAX_VISUAL_PIXELS } from "./visual-image.js";

export interface BrowserElement {
  selector: string; nodeId?: string; designRole?: string; positionReason?: string; tag: string; text: string; depth: number; childCount: number;
  rect: { x: number; y: number; width: number; height: number };
  renderedText?: string;
  textLayout?: { lines: Array<{ text: string; x: number; y: number; width: number; height: number }>; truncated: boolean; coordinateSpace: "capture" };
  style: Record<string, string>; actualFonts?: Array<{ familyName: string; postScriptName?: string; isCustomFont: boolean; glyphCount: number }>;
  cssSources?: Array<{ selector: string; url?: string; line?: number; designComment?: string }>;
}
export interface ImplementationResource {
  url: string;
  uses: Array<{ url: string; kind: string; selector: string; nodeId?: string; backgroundOwners?: string[] }>;
  status: string; mimeType?: string; bytes?: number; sha256?: string; error?: string;
}
export interface CaptureOptions { url: string; width: number; height: number; selector?: string; fullPage?: boolean; selectors?: string[] }
export function assertImplementationUrl(raw: string): string {
  const value = new URL(raw);
  if (!["http:", "https:"].includes(value.protocol) || value.username || value.password) throw new McpError("INVALID_URL", "实现页只接受不含凭据的 HTTP/HTTPS 地址。", "传入本地开发服务 URL。");
  return value.href;
}
export function createImplementationBrowser(config: AppConfig) {
  let browser: Browser | undefined, context: BrowserContext | undefined, page: Page | undefined;
  let pending = Promise.resolve(), closed = false, launches = 0;
  const capture = async (input: CaptureOptions) => {
    const previous = pending; let release!: () => void;
    pending = new Promise(resolve => { release = resolve; }); await previous;
    try {
      if (closed) throw new Error("截图服务已关闭");
      const url = assertImplementationUrl(input.url);
      if (input.width * input.height > MAX_VISUAL_PIXELS) throw new McpError("VISUAL_INVALID", "实现页视口超过像素上限。", "按模块检查，不自动缩放。");
      if (!browser?.isConnected()) {
        const executablePath = config.browserExecutablePath || (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined);
        browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); launches++;
        context = await browser.newContext({ viewport: { width: input.width, height: input.height }, deviceScaleFactor: 1, reducedMotion: "reduce" });
        page = await context.newPage();
        page.setDefaultTimeout(config.timeoutMs);
        await page.route("**/*", async route => {
          try { if (route.request().isNavigationRequest()) assertImplementationUrl(route.request().url()); await route.continue(); }
          catch { await route.abort(); }
        });
      }
      const active = page!, ctx = context!;
      await active.setViewportSize({ width: input.width, height: input.height });
      const networkErrors: Array<{ url: string; status?: number; error?: string; type: string }> = [];
      const response = (r: any) => { if (r.status() >= 400 && ["image", "font", "stylesheet", "document"].includes(r.request().resourceType())) networkErrors.push({ url: r.url(), status: r.status(), type: r.request().resourceType() }); };
      const failed = (r: any) => { if (["image", "font", "stylesheet", "document"].includes(r.resourceType())) networkErrors.push({ url: r.url(), error: r.failure()?.errorText, type: r.resourceType() }); };
      active.on("response", response); active.on("requestfailed", failed);
      try {
        const navigation = await active.goto(url, { waitUntil: "load", timeout: config.timeoutMs });
        if (!navigation?.ok()) throw new Error(`实现页面返回 HTTP ${navigation?.status()}`);
        assertImplementationUrl(active.url());
        await active.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });
        await active.waitForFunction(() => document.fonts.status === "loaded", undefined, { timeout: config.timeoutMs });
        const root = input.selector ? active.locator(input.selector) : active.locator("body");
        if (await root.count() !== 1) throw new Error("截图目标 selector 不存在或不唯一");
        await root.waitFor({ state: "visible" });
        await root.scrollIntoViewIfNeeded();
        const bounds = await root.boundingBox();
        const pageSize = await active.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
        const shotWidth = input.selector ? Math.ceil(bounds!.width) : input.fullPage ? pageSize.width : input.width;
        const shotHeight = input.selector ? Math.ceil(bounds!.height) : input.fullPage ? pageSize.height : input.height;
        if (shotWidth * shotHeight > MAX_VISUAL_PIXELS) throw new Error("截图目标超过像素限制；请使用模块 selector");
        await active.waitForFunction(() => [...document.images].every(img => img.complete), undefined, { timeout: config.timeoutMs });
        const snapshot = await active.evaluate(({ selector, selectors }) => {
          const root = selector ? document.querySelector(selector)! : document.body;
          const origin = selector ? root.getBoundingClientRect() : { x: 0, y: 0 };
          const all = [root, ...root.querySelectorAll("*")];
          const elements: BrowserElement[] = [], resources: ImplementationResource["uses"] = [];
          const brokenImages: Array<{ selector: string; url: string }> = [];
          const cssPath = (element: Element) => {
            const explicit = selectors?.find(selector => document.querySelectorAll(selector).length === 1 && element.matches(selector));
            if (explicit) return explicit;
            const nodeId = element.getAttribute("data-design-node-id");
            if (nodeId) return `[data-design-node-id="${CSS.escape(nodeId)}"]`;
            if (element.id) return `#${CSS.escape(element.id)}`;
            const parts: string[] = []; let current: Element | null = element;
            while (current && parts.length < 12) {
              let part = current.tagName.toLowerCase();
              const siblings = current.parentElement ? [...current.parentElement.children].filter(x => x.tagName === current!.tagName) : [];
              if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
              parts.unshift(part); current = current.parentElement;
            }
            return parts.join(" > ");
          };
          const designNodeOwner = (element: Element) => {
            let current: Element | null = element;
            while (current && root.contains(current)) {
              const nodeId = current.getAttribute("data-design-node-id");
              if (nodeId) return nodeId;
              if (current === root) break;
              current = current.parentElement;
            }
            return undefined;
          };
          const backgroundOwners = (element: Element, pseudo: string | null = null) => {
            const rect = element.getBoundingClientRect(), selectors: string[] = [];
            if (pseudo) {
              const style = getComputedStyle(element, pseudo);
              const sizes = [parseFloat(style.width), parseFloat(style.height), parseFloat(style.left), parseFloat(style.top)];
              if (!sizes.every(Number.isFinite) || Math.abs(sizes[0] - rect.width) > 1 || Math.abs(sizes[1] - rect.height) > 1 || !["absolute", "fixed"].includes(style.position) || sizes[2] !== 0 || sizes[3] !== 0) return selectors;
            }
            selectors.push(cssPath(element));
            let child = element, parent = element.parentElement;
            while (parent && root.contains(parent) && parent.firstElementChild === child) {
              const parentRect = parent.getBoundingClientRect();
              if (!["x", "y", "width", "height"].every(key => Math.abs((rect as any)[key] - (parentRect as any)[key]) < 1)) break;
              selectors.push(cssPath(parent)); child = parent; parent = parent.parentElement;
            }
            return selectors;
          };
          let visible = 0, remainingLayoutCharacters = 8192;
          for (const element of all) {
            const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
            if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") continue;
            visible++;
            if (elements.length >= 2000) continue;
            const selector = cssPath(element);
            let depth = 0, parent = element.parentElement; while (parent && parent !== root) { depth++; parent = parent.parentElement; }
            const text = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join("").replace(/\s+/g, " ").trim();
            const mapped = element.hasAttribute("data-design-node-id") || Boolean(selectors?.some(selector => element.matches(selector)));
            const renderedText = mapped && element instanceof HTMLElement ? element.innerText : undefined;
            let textLayout: BrowserElement["textLayout"];
            if (mapped && renderedText?.trim() && !element.querySelector("[data-design-node-id]")) {
              const lines: NonNullable<BrowserElement["textLayout"]>["lines"] = [];
              const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
              const range = document.createRange();
              let node: Node | null, characters = 0, truncated = false;
              while ((node = walker.nextNode())) {
                const parent = node.parentElement;
                if (parent && ["hidden", "collapse"].includes(getComputedStyle(parent).visibility)) continue;
                const value = node.textContent || "";
                let offset = 0;
                for (const character of value) {
                  if (++characters > 2048 || --remainingLayoutCharacters < 0) { truncated = true; break; }
                  range.setStart(node, offset); range.setEnd(node, offset + character.length); offset += character.length;
                  const box = range.getBoundingClientRect();
                  if (!box.width || !box.height) continue;
                  const x = box.x - origin.x, y = box.y - origin.y;
                  // Combine adjacent inline fragments on the same physical line.
                  // Keep subpixel coordinates; never infer a design baseline.
                  const line = lines.find(line => Math.min(line.y + line.height, y + box.height) - Math.max(line.y, y) > Math.min(line.height, box.height) / 2);
                  if (line) {
                    const right = Math.max(line.x + line.width, x + box.width);
                    const bottom = Math.max(line.y + line.height, y + box.height);
                    line.x = Math.min(line.x, x); line.y = Math.min(line.y, y); line.width = right - line.x; line.height = bottom - line.y; line.text += character;
                  } else lines.push({ text: character, x, y, width: box.width, height: box.height });
                }
                if (truncated) break;
              }
              textLayout = { lines, truncated, coordinateSpace: "capture" };
            }
            const selected: Record<string, string> = {};
            for (const key of ["fontFamily", "fontSize", "fontWeight", "fontSynthesis", "lineHeight", "letterSpacing", "textAlign", "textIndent", "textRendering", "direction", "color", "backgroundColor", "backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat", "position", "display", "flexDirection", "gap", "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "margin", "zIndex", "opacity", "borderRadius"]) selected[key] = (style as any)[key];
            elements.push({ selector, nodeId: element.getAttribute("data-design-node-id") || undefined, designRole: element.getAttribute("data-design-role") || undefined, positionReason: element.getAttribute("data-position-reason") || undefined, tag: element.tagName.toLowerCase(), text, ...(renderedText !== undefined ? { renderedText } : {}), ...(textLayout ? { textLayout } : {}), depth, childCount: element.children.length, rect: { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height }, style: selected });
            if (element instanceof HTMLImageElement) {
              if (!element.naturalWidth) brokenImages.push({ selector, url: element.currentSrc || element.src });
              if (element.currentSrc || element.src) resources.push({ url: element.currentSrc || element.src, kind: "image", selector, nodeId: designNodeOwner(element), backgroundOwners: backgroundOwners(element) });
            }
            for (const pseudo of [null, "::before", "::after"] as const) {
              const computed = pseudo ? getComputedStyle(element, pseudo) : style;
              if (pseudo && ["none", "normal"].includes(computed.content)) continue;
              for (const key of ["backgroundImage", "maskImage"] as const) for (const match of computed[key].matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
                resources.push({ url: new URL(match[1], document.baseURI).href, kind: key + (pseudo || ""), selector, nodeId: designNodeOwner(element), backgroundOwners: key === "backgroundImage" ? backgroundOwners(element, pseudo) : [] });
              }
            }
          }
          const fontFaces = [...document.fonts].map(font => ({ family: font.family, weight: font.weight, style: font.style, status: font.status }));
          return { elements, resources, brokenImages, visibleElements: visible, truncated: visible > 2000, fontFaceStatus: document.fonts.status, fontFaces };
        }, { selector: input.selector, selectors: input.selectors });
        const fontDiagnostics: string[] = snapshot.fontFaces.filter(font => font.status === "error").map(font => `FONT_DECODE_FAILED: ${font.family} / ${font.weight}；浏览器拒绝加载该字体，不能把 document.fonts.status=loaded 当作成功。`);
        const cdp = await ctx.newCDPSession(active);
        try {
          const sheets = new Map<string, string>(), texts = new Map<string, string>();
          cdp.on("CSS.styleSheetAdded", ({ header }) => { sheets.set(header.styleSheetId, header.sourceURL); });
          await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
          const documentNode = await cdp.send("DOM.getDocument");
          const targets = snapshot.elements.filter(e => e.text || e.nodeId);
          if (targets.length > 200) fontDiagnostics.push("仅检查前 200 个文字/映射元素的实际字体和 CSS 来源，其他未验证。");
          for (const element of targets.slice(0, 200)) {
            try {
              const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: documentNode.root.nodeId, selector: element.selector });
              if (!nodeId) throw new Error("元素已变化");
              if (element.text || element.renderedText) element.actualFonts = (await cdp.send("CSS.getPlatformFontsForNode", { nodeId })).fonts;
              const rules = await cdp.send("CSS.getMatchedStylesForNode", { nodeId });
              element.cssSources = (rules.matchedCSSRules || []).filter(({ rule }) => rule.origin === "regular").map(({ rule }) => ({ selector: rule.selectorList.text, url: (rule.styleSheetId ? sheets.get(rule.styleSheetId) : undefined) || active.url(), line: rule.style.range ? rule.style.range.startLine + 1 : undefined })).slice(-12);
              if (element.nodeId) for (const { rule } of rules.matchedCSSRules || []) if (rule.styleSheetId && rule.style.range) {
                if (!texts.has(rule.styleSheetId)) texts.set(rule.styleSheetId, (await cdp.send("CSS.getStyleSheetText", { styleSheetId: rule.styleSheetId })).text);
                const preceding = texts.get(rule.styleSheetId)!.split("\n").slice(Math.max(0, rule.style.range.startLine - 6), rule.style.range.startLine + 1).join("\n");
                const comment = preceding.match(/\/\*[^]*?design-node:[^]*?\*\//g)?.find(comment => comment.includes(element.nodeId!));
                const source = element.cssSources.find(source => source.selector === rule.selectorList.text);
                if (comment && source) source.designComment = comment;
              }
              if (rules.inlineStyle?.cssProperties.length) element.cssSources.push({ selector: "style attribute", url: active.url() });
            } catch (error) { fontDiagnostics.push(`${element.selector}: ${error instanceof Error ? error.message : error}`); }
          }
        } finally { await cdp.detach(); }
        const resources: ImplementationResource[] = [];
        const unique = [...new Set(snapshot.resources.map(r => r.url))];
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(4, unique.length) }, async () => {
          while (next < unique.length) {
            const url = unique[next++];
            const item: typeof resources[number] = { url, uses: snapshot.resources.filter(r => r.url === url), status: "failed" }; resources.push(item);
            try {
              let bytes: Buffer, mimeType: string;
              if (url.startsWith("data:")) {
                const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(url); if (!match) throw new Error("无效 data URL");
                mimeType = match[1]; bytes = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]));
              } else if (url.startsWith("blob:")) { item.status = "unverified"; item.error = "blob 图片未独立下载，不能计为已验证"; continue; }
              else {
                assertImplementationUrl(url);
                const response = await ctx.request.get(url, { timeout: config.timeoutMs, maxRedirects: 5, headers: { Referer: active.url() } });
                try {
                  if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
                  if (Number(response.headers()["content-length"]) > config.maxDownloadBytes) throw new Error("资源超限");
                  mimeType = response.headers()["content-type"]?.split(";")[0].toLowerCase() || ""; bytes = await response.body();
                } finally { await response.dispose(); }
              }
              if (!bytes.length || bytes.length > config.maxDownloadBytes || !imageMatchesMime(bytes, mimeType)) throw new Error("图片为空、超限或 MIME/文件头不匹配");
              await inspectImage(bytes);
              Object.assign(item, { status: "passed", mimeType, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
            } catch (error) { item.error = error instanceof Error ? error.message : String(error); }
          }
        }));
        const screenshot = input.selector ? await root.screenshot({ type: "png", animations: "disabled", caret: "hide" }) : await active.screenshot({ type: "png", fullPage: Boolean(input.fullPage), animations: "disabled", caret: "hide" });
        return { screenshot, url: active.url(), viewport: { width: input.width, height: input.height, deviceScaleFactor: 1 }, selector: input.selector, fullPage: Boolean(input.fullPage), ...snapshot, resources, networkErrors, fontDiagnostics, browserLaunches: launches };
      } finally { active.off("response", response); active.off("requestfailed", failed); }
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError("VISUAL_CAPTURE_FAILED", "实现页面截图或检查失败。", "确认本地服务、selector 和页面加载状态，不使用旧截图。", error instanceof Error ? error.message : undefined);
    } finally { release(); }
  };
  return { capture, close: async () => { closed = true; await pending; await browser?.close(); browser = undefined; context = undefined; page = undefined; } };
}
