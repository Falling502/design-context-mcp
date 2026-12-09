# 视觉还原检查验收

范围：OpenCV.js 4.12 本机 WASM、真实浏览器实现页截图、逐区域差异、字体实际使用情况、图片与 CSS 背景链接、获取时的原图健康检查。设计来源仍为同页面/节点的平台原图；只有实现页面使用浏览器截图。完整图层与隐藏备用分类保留，原图不裁剪、不缩放、不替换。

| 检查 | 预期 | 复跑与证据 |
| --- | --- | --- |
| 相同与变化图 | 相同输入通过；1 个小区域变化也报告区域，不被大背景平均掩盖 | `tests/visual-image.test.ts` |
| 尺寸与透明度 | 尺寸不同直接不通过；不自动拉伸对齐；透明/近纯色为疑点，不凭白色宣布提取失败 | 图像回归与原图检查输出 |
| 字体 | 等待 document.fonts.ready，返回 CSS 及 Chromium 实际渲染字体；按准确映射比较设计字号/字体/字重等 | 真实 Chromium 本地服务 |
| 图片和背景 | img、伪元素背景、背景多图层实际下载解码；404、错误 MIME、空文件明确列错 | 真实 HTTP 服务，含坏链接 |
| 矢量图标 | SVG 按精确 nodeId 纳入指南/资料包；多层填充节点另提供同节点官方 PNG。实现节点精确映射后任选其一，核对 MIME/SHA、尺寸位置与局部差异；未映射时图标节点明确失败并按设计坐标测局部像素 | `tests/figma-plugin.test.ts`、`tests/visual-browser.test.ts`、`tests/visual-image.test.ts`；缺图、两种原素材、替换、错位、无映射 |
| 页面截图 | 等待图片/字体，关闭动画，DPR=1，同尺寸截图；浏览器/上下文常驻复用，请求排队 | 连续两次真实 MCP 调用及 browser 启动次数 |
| 无设计映射 | 像素比较仍可用；缺乏样式对应时标未验证，不伪造字体/布局结论 | 无映射调用 |
| 获取健康检查 | 已验证原图返回可解码/尺寸/透明度/低信息疑点；全部当前素材检查使用独立工具，备用不混入成功数 | 普通 read 回归与 validate_extraction |
| MCP 制品 | stdio 返回报告、原图、实现图、热图、叠加图、并排图；文件字节及散列可核对 | 生产 stdio 实测脚本 |
| 边界 | 无文件/坏图/超像素上限/坏 URL/缺 selector/加载失败明确失败，不报通过；进程关闭释放浏览器 | 回归测试 |

判定：像素差异比例、SSIM、最大局部差异、尺寸与资源/映射错误分别报告；像素通过不代表业务交互或无映射的全部样式通过。所有阈值、截图视口、来源与字节散列写入报告。未实测的外部平台不计实时通过。

RED/GREEN 日志及运行制品写入 `.lanhu/acceptance/visual-fidelity-*`，不提交私有设计或运行时凭据。回退可停用新增工具，既有提取/流程不改设计、不写实现代码。

## 使用

三个新增工具：

1. `design_validate_extraction({url, pageId?})` 下载当前页面全部已发现素材，逐项解码/校验；备用单列。任何一项失败时 `isError: true`，诊断报告保留成功与失败明细，不作为部分验收通过。所选原图复用本次已下载字节，不再次请求。
2. `design_get_implementation_guide({url, pageId?})` 返回原始节点与准确样式值、布局建议、CSS 注释模板；平台不提供的字段标未知。建议取自明确的布局属性，坐标不直接转换成定位 CSS。
3. `design_compare_implementation` 接收 `designUrl` 或 `referencePath`，以及 `implementationUrl` 或 `implementationPath`。两侧各选一项，路径需绝对。`selector` 可明确选择实现模块，不裁剪参考原图；`viewport` 应与设计设备相同，DPR 固定 1。不拉伸、不自动配准、不为了提高分数移动页面。

```json
{
  "designUrl": "https://www.figma.com/design/FILE/NAME?node-id=NODE-ID",
  "implementationUrl": "http://localhost:5173",
  "viewport": {"width": 375, "height": 811},
  "expectedElements": [
    {"nodeId": "638:2082", "selector": "main", "width": 375, "height": 811},
    {"selector": "#title", "fontFamily": "PingFang SC", "fontSize": 24}
  ]
}
```

`expectedElements` 必须使用真实设计值。元素有 `data-design-node-id` 时可自动采用对应原始节点的已知样式；没有明确映射不猜测对应关系。返回 CSS 文件 URL、行号、选择器和 `design-node` 备注，缺少备注、DOM 过深、疑似多余包装和定位用途均提示复核。任一关键样式不符或资源失败就不通过；没有设计对应或未覆盖节点时为 `needs-review`，即使像素相似度达到 95%。同一设计字体有合法平台别名时需明确使用实际平台名称核对；不会把回退字体默认为正确。

默认门槛为像素相似度 ≥95%、8×8 block SSIM ≥0.95、任意 32×32 区域的变化比例 ≤15%、尺寸相同，并通过当前检查范围内的资源/映射样式检查。单像素容差为 16/255，参数及测量方法写入报告。门槛只可调严（容差最高 16），百分比是定义清楚的图像指标，不是模型估计的“开发完成率”。Canny 边缘 Dice 另行记录。最多分析 400 万像素，不自动缩图；更大页面需按模块导出/检查。最多采集 2000 个 DOM 元素与 200 个实际字体元素，超限显式标未覆盖。原图接近纯色/透明仅为疑点，不证明下载异常。

小程序可传 `referencePath` 和开发者工具截图 `implementationPath`，原始图片完整保留；缺少浏览器 DOM、真实字体与 WXSS/WXML 检查时状态保持 `needs-review`。此版本不宣称已接入微信开发者工具。浏览器截图只用于实现侧，不替代平台设计原图。发现实现页直接引用参考整页原图时明确报错，不能以此取得通过结果。

报告输出：原始参考文件、实现截图、热图、50% 叠加、并排图、`index.html` 和完整 JSON（SHA-256、源链接/节点、阈值、视口、CSS 对应、未验证项）。MCP 消息预算超限时仅提供原尺寸文件路径，不缩图。截图浏览器独立于平台认证，常驻复用、同页排队；不触碰设计文件和实现源码。

## Jev 调研（2026-11-27）

- [Vision-Jev](https://github.com/LMDHQ-0420/Vision-Jev)，核对提交 `39b0e7ba798901ff4f948891972d4feca5aa159e`。LICENSE 为 Apache-2.0；0.8B/9B 是 Qwen3.5 底座上的适配器与决策头，Choice/Noul/Score 是候选判断/证据判断/等级评分。`showcase/models.py` 的 VisionJevAdapter 需要 CUDA，不能把仓库的通用基准准确率当 UI 还原准确率。
- [OneJev](https://github.com/OmniJev/OneJev)，核对提交 `cbfcae4446c5e2f03cf0a6a2c848cb1a0a8a2d63`，Apache-2.0，多模态决策模型。
- [jev-ui-test](https://github.com/buer2233/jev-ui-test)，核对提交 `4c7d94f43fd95112d79418fec8c13ca3adbfc653`，MIT，用 Jev 对候选交互元素评分，主要解决 UI 操作选择，不是像素复原工具。

本版本已集成 OpenCV.js/WASM 与 Sharp 解码；没有安装上述模型、没有下载权重、没有调用外部 AI 上传图片。模型可补充语义复核，不能替代确定性的尺寸/字体/资源检查。未将模型推理计为已验证能力。

## 实际验证

`node scripts/verify-visual-fidelity.mjs` 运行真实 HTTP 样例和 Chromium，通过生产 stdio 的 MCP 工具检查：故障样例相似度 78.677662%，识别标题字体/字号、背景变化和伪元素背景 404；修正样例 100%、SSIM=1，状态 passed。两次截图复用一个浏览器；相同图片路径的检查为 needs-review，未假称有 DOM/字体证据。报告在 `.lanhu/acceptance/visual-fidelity-2026-11-27T10-37-16-704Z/report.json`，比较视口 480×360。参考是明示的测试 UI 浏览器基线，不是用户平台原图，不代表真实业务页面已达到 95%。

本地状态：A（新增工具的真实本机 HTTP/浏览器/stdio 范围）。外部平台最新联测、小程序工具接入与真实业务页面还原结果未验证；不将旧设计包或旧网络响应当新的实时证据。完整测试结果在 `.lanhu/acceptance/visual-fidelity-2026-11-27/`；失败恢复修复记录包含 OpenCV Emscripten thenable 加载方式与缺失浏览器可执行文件的检查，最终成功后未以失败结果充当通过。

完整回归 162 项通过，3 项外部 live 测试未启用；构建成功。首轮全套并发运行曾使双次浏览器捕获用例超过默认 5 秒，独立运行已通过；该真实浏览器用例显式采用 20 秒预算后，全套复跑通过，最后日志为 `final-tests.log`。有效 auto-layout 属性（不读取 NONE 模式里休眠的 padding/gap）、矢量填充不强制当背景 CSS、继承隐藏分类等修正均有回归；未把设计工具里所有可读字段都当开发样式要求。超过视觉像素上限的正常原图仍可按既有提取标准读取，视觉检查明确标 skipped/not-checked，不缩图，也不影响普通下载和流程原图校验。

最终构建再次经过真实生产 stdio 复测，报告为 `.lanhu/acceptance/visual-fidelity-2026-11-27T10-45-59-101Z/report.json`，同样识别故障并通过修正样例。三个调用分别约 1192ms（冷启动浏览器、坏样例）、358ms（复用浏览器、修正样例）、171ms（图片路径比较）。这是 480×360 本机固定样例耗时，不承诺其他页面或平台导出的耗时。分支为 `feature/visual-fidelity-checks`，遵循此前“验证后再询问是否合并”的要求，本次不自动更新 master 或客户端配置。

## 用户批准后本地合并

用户随后明确选择“合入本地 master”。功能提交 `7ad415d` 已快进合入主目录，主目录 `npm install`、构建成功。主目录原有脚本/依赖、已有桥接逻辑和未提交内容均保留，4 个重叠文件经三方合并；其余 141 个既有文件逐个 SHA-256 一致，保护快照和 stash 留在本机。仅 package-lock 的新增条目产生冲突，合并保留 OpenCV/Sharp 与原有 TOML/插件类型依赖，锁文件和安装均验证成功。

主目录全套回归首轮因高并发使既有插件 UI 用例超过默认 5 秒（199 项通过、1 超时），未计通过；保持原有测试不改，执行 `npx vitest run --maxWorkers=2 --minWorkers=1` 后 200 项通过、3 项外部 live 跳过。最终日志为主目录 `.lanhu/acceptance/visual-fidelity-master-final-tests.log`。

主目录生产 stdio 运行 `node scripts/verify-visual-fidelity.mjs` 再次通过，证据 `.lanhu/acceptance/visual-fidelity-2026-11-27T10-54-11-996Z/report.json`。故障 78.677662%、修正 100%；实际字体与背景 404 被识别，复用一个截图浏览器。故障示例查看器 `.lanhu/visual-reports/b3691945-b79e-4a3a-b858-3e0d2b78f811/index.html`，修正示例 `.lanhu/visual-reports/62af401e-0092-4cb2-b106-35b33c28b8b4/index.html`。主目录可运行产物已更新，常驻启动器在当前请求结束后加载新 worker，不要求重启设计插件。没有推送远程，没有把本机样例称作用户业务页面还原。

## 字体与文字细节诊断

`design_get_implementation_guide` 和页面资料包的 expected 字段保留 `fontStyleName`，把百分比行高、字距按该节点字号换算成像素，并提供 `textAlign`、`textIndent`。AUTO、混合值、未知字号不会补成猜测值。

`design_compare_implementation` 返回 `styleAudit.fontChecks` 和 `styleAudit.textLayouts`：前者包含原平台字重、CSS 字重、Chromium 实际字体族和 PostScript 名；后者包含真实行文本和相对于截图的边界。单节点最多2048字符、整页最多8192字符的逐行测量，超限显式标记。完整可见文字仍独立检查，不会因测量预算截断。

字体文件 HTTP200 或 `document.fonts.status=loaded` 不代表解码成功。浏览器字体 Face 状态为 error 时输出 `FONT_DECODE_FAILED`；字体回退、缺字导致混用其他字体时仍按实际渲染字体报错。

特殊字库可在显式 expectedElements 中提供 `fontFaceAliases`，每项包含 `familyName`、`postScriptName`、`sourceStyle`、`sourceWeight` 和 `sourceSha256`。例如 HYQiHei45S 的原字库 weight200 与 Figma450 不同：只有实际字体族/PostScript、源样式和源字重全部匹配，并且 CSS 禁用合成字重，才会把数值冲突列为 `FONT_WEIGHT_REVIEW`。两侧原值不覆盖，来源映射也保留警告，整体最多为 needs-review；SHA在该接口中只是调用方声明，不代表已独立验证字体二进制或逐字字形。

这类诊断不修改图片、像素阈值和95%门槛，不证明小程序真机、交互和当前未映射节点已完成。

## OpenCV 空间定位

视觉比较报告另含 \`spatialHotspots\` 和 \`regions\`：固定32×32像素网格给局部变化率/平均误差；二值差异轮廓给连通差异的外接范围和变化像素数。\`spatial-hotspots.png\` 在 Figma/实现并排图上框出差异最多的轮廓，帮助快速跳到局部。相邻网格可单独存在于表格；轮廓区域用于合并可视化边界。

如果 DOM 节点存在精确 \`data-design-node-id\` 映射，且设计节点有有效边界，\`styleAudit.regionAudit\` 会对该节点框内的原图/实现图并集另算差异率、相似度、bbox IoU 和 x/y/width/height 偏移。设计区域裁剪到当前导出画布，不对截图配准、缩放或变形；节点分数不改变整页分数。ROI 总计不超过 8,000,000 像素，超出明确显示 \`not-checked\`。

\`styleAudit.nodeCauseDiagnostics\` 只关联同一精确 nodeId 的明确文字/字体/布局/背景素材检查问题。只有像素差异而没有结构化失败时，报告要求人工检查热区、文字行和原素材；不把图像相似误差猜成根因。实现输入为 PNG/JPEG 时通常无 DOM 映射，因此只有空间热点，不假装得到组件级准确率。旧页面包需用当前 MCP 重新生成后才能包含新的几何字段。

真实 Figma“投资南山”成本测算节点 \`828:980\` 的只读复测报告位于 \`.lanhu/acceptance/figma-new-page-2026-12-09/spatial-comparison.json\`；实现侧是标注为2026-11-28的本地预览，不是当日真机截图。该例全页80.0995%，尺寸差3px，0个实现节点映射；热图热点可用于导航但尚不能解释组件级根因。此限制已写入报告来源说明。
