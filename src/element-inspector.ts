import { randomUUID } from "node:crypto";
import type { Locator, Page } from "playwright";
import { McpError } from "./errors.js";

export const copyableFields = ["width", "height", "opacity", "fontSize", "letterSpacing", "lineHeight", "content", "color"] as const;
export type CopyField = typeof copyableFields[number];
export interface ElementTarget { layerId?: string; point?: { x: number; y: number }; copyFields?: CopyField[] }
export interface AnnotationField { section: string; label: string; values: string[] }
export interface PanelData {
  platform: string;
  fields: AnnotationField[];
  colors: Array<{ section: string; value: string; opacity: string }>;
  code: string | null;
  distances: Array<{ direction: string; value: string }>;
  slice: SlicePanelData | null;
}
export interface SlicePanelData {
  name: string | null;
  previewUrl: string | null;
  format: string | null;
  platform: string | null;
  scales: Array<{ label: string; width?: number; height?: number; text: string }>;
  compression: string | null;
}

function measure(value: string | undefined) {
  const match = value?.trim().match(/^(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(px|pt|dp|rpx|rem|%)$/);
  return match ? { value: Number(match[1]), unit: match[2] } : null;
}

function codeProperty(code: string | null, property: string): string | null {
  if (!code) return null;
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return code.match(new RegExp(`(?:^|[;\\n])\\s*${escaped}\\s*:\\s*([^;\\n]+)`, "i"))?.[1]?.trim() || null;
}

export function normalizePanel(raw: PanelData) {
  const row = (label: string) => raw.fields.find((field) => field.label === label)?.values ?? [];
  const value = (label: string) => row(label)[0]?.trim() || null;
  const css = (property: string) => codeProperty(raw.code, property);
  const missing: string[] = [];
  const typography = {
    fontFamily: value("字体") || css("font-family"),
    fontWeight: value("字重") || css("font-weight"),
    textAlign: value("对齐") || css("text-align"),
    fontSize: measure(value("字号") ?? css("font-size") ?? undefined),
    letterSpacing: measure(value("空间")?.replace(/\s*字间距\s*$/, "") || css("letter-spacing") || undefined),
    lineHeight: measure(value("行高") ?? css("line-height") ?? undefined),
    // Whitespace can be meaningful in the copied design text.
    content: row("内容")[0] ?? null,
  };
  const isText = raw.fields.some((field) => field.section === "文本");
  if (isText) for (const [key, entry] of Object.entries(typography)) if (entry === null) missing.push(key);
  return {
    platform: raw.platform,
    name: value("图层") || value("组"),
    position: { x: measure(row("位置")[0]), y: measure(row("位置")[1]) },
    size: { width: measure(row("大小")[0]), height: measure(row("大小")[1]) },
    opacity: measure(value("不透明度") ?? undefined),
    typography: isText ? typography : null,
    colors: raw.colors,
    distances: raw.distances,
    slice: raw.slice,
    missingFields: missing,
    raw,
  };
}

async function waitForLayers(page: Page, timeout: number) {
  const probeKey = `__lanhuMcpLayout_${randomUUID()}`;
  try {
    await page.locator(".layers_item[data-id]").first().waitFor({ state: "attached", timeout });
    await page.waitForFunction(() => {
      if (!document.querySelector(".mini-image")) return true;
      const image = document.querySelector<HTMLImageElement>(".mini-image img.show-big");
      return image?.complete && image.naturalWidth > 0;
    }, null, { timeout });
    // Lanhu initially renders at a provisional scale and updates the canvas
    // after its design image loads. Never return coordinates during that phase.
    await page.waitForFunction((key) => {
      const elements = document.querySelectorAll(".layers_item[data-id]");
      const rect = elements[0]?.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return false;
      const signature = [rect.x, rect.y, rect.width, rect.height, elements.length].join(",");
      const probes = window as unknown as Record<string, { signature: string; since: number }>;
      const previous = probes[key];
      if (!previous || previous.signature !== signature) {
        probes[key] = { signature, since: performance.now() };
        return false;
      }
      return performance.now() - previous.since >= 400;
    }, probeKey, { timeout, polling: 100 });
  }
  catch {
    throw new McpError("ELEMENT_UNAVAILABLE", "当前页面没有可检查的蓝湖图层，或标注画布尚未加载稳定。", "传入具体设计页的 detailDetach 链接，确认原图和标注数据加载成功且账号可访问。");
  } finally {
    await page.evaluate((key) => { delete (window as unknown as Record<string, unknown>)[key]; }, probeKey).catch(() => undefined);
  }
}

export async function listElements(page: Page, timeout: number, limit = 200, offset = 0) {
  await waitForLayers(page, timeout);
  return page.locator(".layers_item[data-id]").evaluateAll((elements, options) => ({
    url: location.href,
    coordinateSpace: "browser-viewport-css-px",
    viewport: { width: innerWidth, height: innerHeight },
    total: elements.length,
    offset: options.offset,
    elements: elements.slice(options.offset, options.offset + options.limit).map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        layerId: element.getAttribute("data-id")!,
        index: element.getAttribute("data-index"),
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        inViewport: rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
        isSlice: element.classList.contains("slice"),
      };
    }),
  }), { limit, offset });
}

async function readPanel(page: Page): Promise<PanelData> {
  return page.evaluate(() => {
    const container = document.querySelector(".annotation_container")!;
    const fields: AnnotationField[] = [];
    const colors: PanelData["colors"] = [];
    for (const section of container.querySelectorAll(".annotation_item")) {
      const title = section.querySelector(".subtitle")?.textContent?.trim() || "";
      for (const row of section.querySelectorAll(":scope > ul > li")) {
        const label = row.querySelector(":scope > .item_title");
        if (!label) continue;
        fields.push({ section: title, label: label.textContent!.trim(), values: [...row.children].filter((child) => child !== label).map((child) => {
          const copy = child.querySelector(".copy_text");
          return copy ? copy.textContent || "" : (child.textContent || "").trim();
        }) });
      }
      for (const color of section.querySelectorAll(".layer-info-var__value")) {
        const values = color.querySelectorAll(".copy_text");
        if (values[0]) colors.push({ section: title, value: values[0].textContent || "", opacity: values[1]?.textContent || "" });
      }
    }
    const distances = [...document.querySelectorAll(".layers_distance_box [data-info], .layer_margin_box [data-info]")]
      .filter((element) => element.checkVisibility())
      .map((element) => ({ direction: element.parentElement?.className || "", value: element.getAttribute("data-info")! }));
    const slice = document.querySelector<HTMLElement>(".annotation_container .slice_item");
    const hiddenValues = slice ? [...slice.querySelectorAll<HTMLInputElement>("input[type=hidden]")].map((input) => input.value).filter(Boolean) : [];
    const scales = slice ? [...slice.querySelectorAll(".down_list .list_li")].map((item) => {
      const label = item.querySelector(".mu-checkbox-label")?.textContent?.trim() || "";
      const text = (item.textContent || "").replace(/\s+/g, " ").trim();
      const match = text.match(/(\d+(?:\.\d+)?)px\s*x\s*(\d+(?:\.\d+)?)px/i);
      const size = match ? `${match[1]}px x ${match[2]}px` : "";
      return { label, ...(match ? { width: Number(match[1]), height: Number(match[2]) } : {}), text: [label, size].filter(Boolean).join(" ") };
    }) : [];
    return {
      platform: (document.querySelector(".resolu_box > .resolu_title")?.textContent || "").replace(/\s+/g, " ").trim(),
      fields, colors, distances,
      code: container.querySelector(".code_box code")?.textContent ?? null,
      slice: slice ? {
        name: slice.querySelector(".slice_name .copy_text")?.textContent?.trim() || null,
        previewUrl: slice.querySelector<HTMLImageElement>(".switch_background img")?.src || null,
        format: hiddenValues[0] || null,
        platform: hiddenValues[1] || null,
        scales,
        compression: slice.querySelector<HTMLInputElement>(".slice-quality, .select_quality input[type=hidden]")?.value || null,
      } : null,
    };
  });
}

function copyLocator(page: Page, field: CopyField): Locator {
  const panel = page.locator(".annotation_container");
  if (field === "color") return panel.locator(".layer-info-var__value .copy_text").first();
  const labels: Record<Exclude<CopyField, "color">, string> = {
    width: "大小", height: "大小", opacity: "不透明度", fontSize: "字号", letterSpacing: "空间", lineHeight: "行高", content: "内容",
  };
  return panel.getByText(labels[field], { exact: true }).locator("..").locator(".copy_text").nth(field === "height" ? 1 : 0);
}

async function selectLayer(target: Locator, timeout: number) {
  try {
    await target.click({ timeout });
  } catch (error) {
    // The layer list is a stack: a later slice can cover an earlier parent
    // layer and make a pointer click impossible. Dispatch the same DOM click
    // handler on the resolved target, then let the selection assertion below
    // prove that the annotation panel changed to this layer.
    const details = error instanceof Error ? error.message : String(error);
    if (!/intercepts pointer events|Timeout .* exceeded/i.test(details)) throw error;
    for (const eventType of ["mousedown", "mouseup", "click"] as const) {
      await target.dispatchEvent(eventType, undefined, { timeout });
    }
  }
}

async function verifyCopies(page: Page, fields: CopyField[], timeout: number) {
  if (!fields.length) return [];
  let backup: string;
  try {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
    backup = await page.evaluate(() => navigator.clipboard.readText());
  } catch {
    throw new McpError("CLIPBOARD_FAILED", "无法访问此浏览器会话的剪贴板。", "确认浏览器允许剪贴板访问，或省略 copyFields 直接读取标注面板。");
  }
  const checks: Array<{ field: CopyField; panelValue: string; copiedValue: string; verified: true; comparison: "exact" | "normalized-line-endings" }> = [];
  try {
    for (const field of [...new Set(fields)]) {
      const locator = copyLocator(page, field);
      if (await locator.count() !== 1) throw new Error(`字段 ${field} 没有可复制的值。`);
      const panelValue = await locator.textContent() ?? "";
      const marker = `lanhu-inspect:${randomUUID()}`;
      await page.evaluate((value) => navigator.clipboard.writeText(value), marker);
      await locator.click({ timeout });
      await page.waitForFunction((value) => navigator.clipboard.readText().then((text) => text !== value), marker, { timeout: Math.min(timeout, 3_000) });
      const copiedValue = await page.evaluate(() => navigator.clipboard.readText());
      // Windows text clipboard can convert LF to CRLF. Preserve both raw values;
      // normalize only line endings for comparison, never whitespace or content.
      if (copiedValue.replace(/\r\n/g, "\n") !== panelValue.replace(/\r\n/g, "\n")) throw new Error(`字段 ${field} 的复制值与标注值不一致。`);
      checks.push({ field, panelValue, copiedValue, verified: true, comparison: copiedValue === panelValue ? "exact" : "normalized-line-endings" });
    }
  } catch (error) {
    throw new McpError("CLIPBOARD_FAILED", "蓝湖字段复制校验失败。", "省略 copyFields 可直接读取面板；检查当前元素是否支持复制所选字段。", error instanceof Error ? error.message : undefined);
  } finally {
    try { await page.evaluate((value) => navigator.clipboard.writeText(value), backup); }
    catch { throw new McpError("CLIPBOARD_FAILED", "复制检查结束后无法恢复浏览器剪贴板。", "检查浏览器会话是否被关闭后重试。"); }
  }
  return checks;
}

export async function inspectElement(page: Page, input: ElementTarget, timeout: number) {
  if (Boolean(input.layerId) === Boolean(input.point)) {
    throw new McpError("ELEMENT_INVALID", "必须且只能提供 layerId 或 point 其中一个。", "先调用 lanhu_list_elements 获取图层 ID，或传入浏览器视口坐标。");
  }
  if (input.layerId && !/^[\w:.-]{1,200}$/.test(input.layerId)) throw new McpError("ELEMENT_INVALID", "图层 ID 格式无效。", "使用 lanhu_list_elements 返回的 layerId。");
  await waitForLayers(page, timeout);
  let layerId = input.layerId;
  try {
    if (input.point) {
      const { x, y } = input.point;
      const viewport = page.viewportSize();
      if (![x, y].every(Number.isFinite) || x < 0 || y < 0 || (viewport && (x >= viewport.width || y >= viewport.height))) {
        throw new McpError("ELEMENT_INVALID", "点击坐标超出浏览器视口。", "使用 lanhu_list_elements 返回的视口坐标。");
      }
      layerId = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).find((element) => element.matches(".layers_item[data-id]"))?.getAttribute("data-id") || undefined, { x, y });
      if (!layerId) throw new McpError("ELEMENT_NOT_FOUND", "该坐标没有蓝湖标注图层。", "点击设计画布中的元素，或使用 layerId。");
      await page.mouse.click(x, y);
    } else {
      const target = page.locator(`.layers_item[data-id="${layerId}"]`);
      if (await target.count() !== 1) throw new McpError("ELEMENT_NOT_FOUND", "当前页面不存在此图层 ID。", "重新调用 lanhu_list_elements 获取当前设计版本的图层 ID。");
      await selectLayer(target, timeout);
    }
    await page.waitForFunction((id) => {
      const selected = document.querySelector(".layers_item.layer_select[data-id]");
      return selected?.getAttribute("data-id") === id && document.querySelector(".annotation_container .item_title") !== null;
    }, layerId, { timeout });
    const title = page.locator(".resolu_box > .resolu_title");
    if (!/^Web\b/.test((await title.innerText()).trim())) {
      await title.click({ timeout });
      await page.locator(".resolu .device-list-top li").filter({ hasText: /^\s*Web\s*px\s*$/ }).click({ timeout });
      await page.waitForFunction(() => /^Web\b/.test((document.querySelector(".resolu_box > .resolu_title")?.textContent || "").trim()), null, { timeout });
    }
    const raw = await readPanel(page);
    if (!raw.fields.some((field) => field.label === "大小")) throw new Error("右侧未返回当前元素的尺寸字段。");
    const warnings = await page.getByText("由于打开过分享页，用户状态发生变化，为安全起见，请重新登录", { exact: true }).count()
      ? ["蓝湖显示登录态变化提示；本次标注读取成功，后续如访问失败需刷新登录态。"] : [];
    return {
      url: page.url(), layerId, source: "lanhu-annotation-panel",
      coordinateSpace: "lanhu-design-logical-px", selectionCoordinateSpace: "browser-viewport-css-px",
      ...normalizePanel(raw), copyChecks: await verifyCopies(page, input.copyFields || [], timeout), warnings,
    };
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError("ELEMENT_UNAVAILABLE", "无法可靠选中元素并读取其标注面板。", "检查图层是否被覆盖、当前链接是否为设计标注页，或改用可见元素的坐标。", error instanceof Error ? error.message : undefined);
  }
}
