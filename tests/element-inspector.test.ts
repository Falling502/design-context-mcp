import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inspectElement, inspectElements, listElements, normalizePanel } from "../src/element-inspector.js";

const fixture = `<!doctype html><meta charset="utf-8">
<style>.layers_item{position:absolute;left:30px;width:200px;height:64px}.info-drawer{position:absolute;left:600px;top:0;width:350px;height:600px;overflow:auto}.resolu{display:none}.copy_text{display:inline-block;cursor:pointer}.item_title{display:inline-block;width:80px}li{min-height:32px}</style>
<div class="layers_item" data-id="5" data-index="0" style="top:100px"></div>
<div class="layers_item slice" data-id="14" data-index="1" style="top:220px"></div>
<div class="layers_item" data-id="20" data-index="2" style="top:340px"></div>
<div class="resolu_title">切图</div>
<div class="info-drawer"><div class="resolu_box"><div class="resolu_title">iOS 375 x 835 pt</div>
<div class="resolu"><ul class="device-list-top"><li>Web px</li></ul></div></div>
<div class="annotation_container"></div></div>
<script>
const row = (label, values) => '<li><div class="item_title">'+label+'</div>'+values.map(v => '<div class="item_one"><span class="copy_text">'+v+'</span></div>').join('')+'</li>';
function render(id) {
 document.querySelectorAll('.layer_select').forEach(e=>e.classList.remove('layer_select'));
 [...document.querySelectorAll('.layers_item')].find(e=>e.dataset.id===id).classList.add('layer_select');
 const text = id === '5' ? '  核心底座 筑牢\\n第二行' : '核心技术底座';
 const size = id === '5' ? '12pt' : '14pt';
 const base = '<div class="annotation_item"><div class="subtitle">样式信息</div><ul>'+row('图层',[text])+row('位置',['28pt','279pt'])+row('大小',['319pt','64pt'])+row('不透明度',['100%'])+'</ul></div>';
 const slice = id === '14' ? '<div class="annotation_item slice_item"><div class="slice_name"><p class="copy_text">Slice A</p></div><div class="switch_background"><img src="https://lhcdn.lanhuapp.com/slice-a.png"></div><input type="hidden" value="PNG"><input type="hidden" value="Web"><ul class="down_list"><li class="list_li"><label><span class="mu-checkbox-label">标准点 @1x</span></label><span>200px x 64px</span></li></ul><input class="slice-quality" type="hidden" value="-1"></div>' : '';
 document.querySelector('.annotation_container').innerHTML=base+(id === '20' ? '' : '<div class="annotation_item"><div class="subtitle">文本</div><ul>'+row('字体',['PingFang SC-Regular'])+row('字重',['Regular'])+row('对齐',[''])+row('字号',[size])+row('空间',['0pt'])+row('行高',['20pt'])+row('内容',[text])+'</ul><div class="layer-info-var__value"><span class="copy_text">#353B46</span><span class="copy_text">100%</span></div></div>')+slice;
 if (document.querySelector('.resolu_box > .resolu_title').textContent.startsWith('Web')) useWeb();
}
function useWeb(){document.querySelector('.resolu_box > .resolu_title').textContent='Web 375 x 835 px';document.querySelectorAll('.copy_text').forEach(e=>e.textContent=e.textContent.replace(/pt$/,'px'));document.querySelector('.resolu').style.display='none'}
document.querySelector('.resolu_box > .resolu_title').onclick=()=>document.querySelector('.resolu').style.display='block';
document.querySelector('.device-list-top li').onclick=useWeb;
document.querySelectorAll('.layers_item').forEach(e=>e.onclick=()=>render(e.dataset.id));
document.addEventListener('click',e=>{if(e.target.matches('.copy_text')&&!e.target.hasAttribute('data-broken'))navigator.clipboard.writeText(e.target.textContent)});
</script>`;

describe("Lanhu element annotation inspection", { timeout: 20_000 }, () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await page.route("https://lanhuapp.com/**", route => route.fulfill({ contentType: "text/html", body: fixture }));
  }, 30_000);
  afterAll(async () => { await browser?.close(); }, 30_000);
  beforeEach(async () => {
    await page.goto("https://lanhuapp.com/web/#/item/project/detailDetach?image_id=test");
    await page.reload();
  });

  it("paginates real layer IDs and separates viewport coordinates from design measurements", async () => {
    const catalog = await listElements(page, 1000, 1, 1);
    expect(catalog.total).toBe(3);
    expect(catalog.elements).toEqual([expect.objectContaining({ layerId: "14", isSlice: true, inViewport: true, bounds: { x: 30, y: 220, width: 200, height: 64 } })]);
    expect(catalog.coordinateSpace).toBe("browser-viewport-css-px");
  });

  it("clicks a layer and reads Web/px panel values without inventing blank alignment", async () => {
    const result = await inspectElement(page, { layerId: "5" }, 5000);
    expect(result.layerId).toBe("5");
    expect(result.platform).toBe("Web 375 x 835 px");
    expect(result.coordinateSpace).toBe("lanhu-design-logical-px");
    expect(result.selectionCoordinateSpace).toBe("browser-viewport-css-px");
    expect(result.typography).toMatchObject({ fontFamily: "PingFang SC-Regular", fontSize: { value: 12, unit: "px" }, letterSpacing: { value: 0, unit: "px" }, lineHeight: { value: 20, unit: "px" }, textAlign: null, content: "  核心底座 筑牢\n第二行" });
    expect(result.missingFields).toContain("textAlign");
    expect(result.size).toEqual({ width: { value: 319, unit: "px" }, height: { value: 64, unit: "px" } });
    expect(result.raw.colors[0].value).toBe("#353B46");
  });

  it("selects a layer when a later overlay intercepts pointer events", async () => {
    await page.evaluate(() => {
      const overlay = document.createElement("div");
      overlay.className = "overlay";
      Object.assign(overlay.style, { position: "absolute", left: "30px", top: "100px", width: "200px", height: "64px", zIndex: "10" });
      document.body.append(overlay);
    });
    const started = Date.now();
    const result = await inspectElement(page, { layerId: "5" }, 1500);
    expect(result.layerId).toBe("5");
    expect(Date.now() - started).toBeLessThan(1400);
  });

  it("returns the selected image layer's stacking metadata and overlapping slices", async () => {
    await page.evaluate(() => {
      const layer = document.querySelector<HTMLElement>('.layers_item[data-id="5"]')!;
      layer.style.top = "220px";
    });
    const result = await inspectElement(page, { layerId: "14" }, 5000);
    expect(result.stack).toMatchObject({
      selected: { layerId: "14", index: 1 },
      overlapping: [expect.objectContaining({ layerId: "5", index: 0, isSlice: false })],
    });
  });

  it("reads several layers in one stable canvas session", async () => {
    const started = Date.now();
    const result = await inspectElements(page, ["5", "14"], 5000);
    expect(result.elements).toHaveLength(2);
    expect(result.elements.map((item) => item.layerId)).toEqual(["5", "14"]);
    expect(result.elements[0].typography?.css).toMatchObject({ fontFamily: "PingFang SC", fontWeight: "400" });
    expect(result.elements[1].slice?.previewUrl).toBe("https://lhcdn.lanhuapp.com/slice-a.png");
    expect(result.elements[0].stack?.overlapFilter).toBe("slices-only");
    expect(result.elements[0].stack?.overlapping.every((item) => item.isSlice)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it("supports a viewport click and changes the selected layer instead of returning the previous panel", async () => {
    await inspectElement(page, { layerId: "5" }, 5000);
    const result = await inspectElement(page, { point: { x: 100, y: 240 } }, 5000);
    expect(result.layerId).toBe("14");
    expect(result.typography?.fontSize).toEqual({ value: 14, unit: "px" });
    expect(result.typography?.content).toBe("核心技术底座");
  });

  it("returns the platform slice preview and export scales for image layers", async () => {
    const result = await inspectElement(page, { layerId: "14" }, 5000);
    expect(result.slice).toMatchObject({
      name: "Slice A",
      previewUrl: "https://lhcdn.lanhuapp.com/slice-a.png",
      format: "PNG",
      platform: "Web",
      compression: "-1",
      scales: [{ label: "标准点 @1x", width: 200, height: 64, text: "标准点 @1x 200px x 64px" }],
    });
  });

  it("verifies six actual clipboard writes and restores previous clipboard contents", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://lanhuapp.com" });
    await page.evaluate(() => navigator.clipboard.writeText("test clipboard to preserve"));
    const result = await inspectElement(page, { layerId: "5", copyFields: ["width", "fontSize", "letterSpacing", "lineHeight", "content", "color"] }, 5000);
    expect(result.copyChecks).toHaveLength(6);
    for (const check of result.copyChecks) expect(check.copiedValue.replace(/\r\n/g, "\n")).toBe(check.panelValue);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("test clipboard to preserve");
  });

  it("fails a no-op copy even when old clipboard data matches, and still restores it", async () => {
    await inspectElement(page, { layerId: "5" }, 5000);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://lanhuapp.com" });
    await page.evaluate(() => {
      document.querySelector('.annotation_container .item_title')!.textContent = '图层';
      document.addEventListener('click', event => {
        const target = event.target as HTMLElement;
        if (target.textContent === '12px') target.setAttribute('data-broken', '');
      }, true);
      return navigator.clipboard.writeText('12px');
    });
    await expect(inspectElement(page, { layerId: "5", copyFields: ["fontSize"] }, 1500)).rejects.toMatchObject({ code: "CLIPBOARD_FAILED" });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("12px");
  });

  it("rejects absent and ambiguous selectors, invalid IDs, and clicks outside the design", async () => {
    await expect(inspectElement(page, {}, 300)).rejects.toMatchObject({ code: "ELEMENT_INVALID" });
    await expect(inspectElement(page, { layerId: "5", point: { x: 1, y: 1 } }, 300)).rejects.toMatchObject({ code: "ELEMENT_INVALID" });
    await expect(inspectElement(page, { layerId: '5"]' }, 300)).rejects.toMatchObject({ code: "ELEMENT_INVALID" });
    await expect(inspectElement(page, { layerId: "missing" }, 1500)).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    await inspectElement(page, { layerId: "5" }, 5000);
    await expect(inspectElement(page, { point: { x: 500, y: 10 } }, 1500)).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    await expect(inspectElement(page, { point: { x: 2000, y: 10 } }, 1500)).rejects.toMatchObject({ code: "ELEMENT_INVALID" });
  });

  it("does not turn shapes into text or infer unsupported units", async () => {
    const result = await inspectElement(page, { layerId: "20" }, 5000);
    expect(result.typography).toBeNull();
    expect(result.distances).toEqual([]);
    const raw = { platform: "Web", fields: [{ section: "文本", label: "行高", values: ["自动"] }], colors: [], code: null, distances: [], slice: null };
    expect(normalizePanel(raw).typography?.lineHeight).toBeNull();
    expect(normalizePanel(raw).missingFields).toContain("lineHeight");
  });

  it("uses the annotation code block when a panel row is blank", async () => {
    const raw = {
      platform: "Web",
      fields: [
        { section: "文本", label: "字体", values: [""] },
        { section: "文本", label: "对齐", values: [""] },
        { section: "文本", label: "字号", values: [""] },
      ],
      colors: [],
      code: "font-family: DingTalk JinBuTi, DingTalk JinBuTi;\nfont-size: 18px;\ntext-align: justified;",
      distances: [],
      slice: null,
    };
    expect(normalizePanel(raw).typography).toMatchObject({
      fontFamily: "DingTalk JinBuTi, DingTalk JinBuTi",
      fontSize: { value: 18, unit: "px" },
      textAlign: "justified",
    });
    expect(normalizePanel(raw).typography?.css).toMatchObject({
      fontFamily: "DingTalk JinBuTi, DingTalk JinBuTi",
      fontSize: "18px",
      textAlign: "justified",
    });
  });

  it("normalizes localized font labels into usable CSS values", () => {
    const raw = {
      platform: "Web",
      fields: [
        { section: "文本", label: "字体", values: ["PingFang SC Regular"] },
        { section: "文本", label: "字重", values: ["中等"] },
      ],
      colors: [], code: null, distances: [], slice: null,
    };
    expect(normalizePanel(raw).typography?.css).toMatchObject({ fontFamily: "PingFang SC", fontWeight: "500" });
  });

  it("marks a platform slice without an original preview instead of inventing an image", () => {
    const raw = {
      platform: "Web",
      fields: [{ section: "样式信息", label: "大小", values: ["100px", "100px"] }],
      colors: [], code: null, distances: [], slice: { name: "Missing", previewUrl: null, format: "PNG", platform: "Web", scales: [], compression: null },
    };
    expect(normalizePanel(raw).missingFields).toContain("slicePreviewUrl");
  });

  it("waits for a provisional canvas scale to settle before publishing coordinates", async () => {
    await page.evaluate(() => {
      setTimeout(() => { document.querySelectorAll<HTMLElement>('.layers_item').forEach(e => { e.style.width = '400px'; }); }, 250);
    });
    const catalog = await listElements(page, 3000);
    expect(catalog.elements[0].bounds.width).toBe(400);
  });
});
