# 字体与文字细节检查优化

范围：feature/cross-model-visual-judge 中的实现页字体诊断及逐行文字信息。保留原平台数值、原图和95%门槛，用户小程序项目只读。

| 验收项 | 预期行为 | 复跑与证据 |
| --- | --- | --- |
| 字重冲突 | 具体字体样式已匹配且禁用合成字重时，数值不同保留为待复核，不假称字重已通过 | font-style-identity.test.ts；浏览器实时报告 |
| 反例 | 字体别名猜测、错误样式、回退、缺少实际字体、允许合成字重时仍报错 | font-style-identity.test.ts |
| 文字 | 精确节点映射文字内容错误、缺失可识别；分段文字不因额外span误报 | visual-browser.test.ts |
| 逐行位置 | 返回真实浏览器文字行、边界及截断信息，便于定位换行与对齐问题 | visual-browser.test.ts；原Figma页面复测 |
| 整页与回归 | 原图及素材不变，原始分数与缺字问题不被诊断项覆盖 | npm test；npm run build；git diff --check |

测试环境：Windows、本机 Chromium、Node.js、375×825 原 Figma 页面资料包（记录来源；不冒充当日实时导出）。

回滚：恢复本提交涉及的源码文件后重新构建；不变更原图、用户项目、凭据或主分支。

最终命令、结果及未验证项见下方追加记录。

## 实际结果

状态 A：限定于本地视觉工具、真实浏览器和 stdio 运行；真实设计整页复原依然未通过95%验收。

- `npm test`：31个文件通过，206项通过，3项外部live跳过。最后补充解码失败资源门禁后重新运行 `npx vitest run tests/font-style-identity.test.ts tests/visual-browser.test.ts`，16项通过。
- `npm run build`：通过，运行产物已在功能工作树更新；未合入master，未推送。
- `git diff --check`：通过。既有CSDN文件和图片未纳入本次改动；主工作树未改动。用户小程序项目没有写入。
- `.lanhu/acceptance/font-details-2026-12-08/verify.mjs`：本次真实stdio MCP与本地Chromium复测；375×825，全部14项图片资源通过，无资源错误，返回9个文字节点、正文9行和末项指标2行。单次调用约1687ms，不包含平台重新导出、冷启动stdio和外部视觉模型。
- 同目录 `verify-font-provenance.py`：本机项目45S/55S/70S的1297个保留字形，逐字轮廓、横向字宽和原字重均与用户ZIP中原OTF一致。项目字节不改写；证据 `font-provenance-verification.json`。
- 同目录 `render-modes.json`：auto/optimizeLegibility/optimizeSpeed/geometricPrecision均仍为92.6581%，不把无效渲染开关宣称成还原度提升。
- 页面报告可打开且图片正常加载，浏览器验证与截图 `report-preview.png`。

原OTF直接网页加载实验因Chromium OTS解析拒绝而回退，不采纳；保留项目已验证WOFF2方案。未用字体默认loaded状态冒充成功，新增同类损坏字体HTTP200及像素相同反例，整体仍为failed。

设计完整图相似度92.658101%、SSIM0.939690、最大局部变化33.59%，仍未达95%/0.95/15%门槛。当前实现图SHA-256与前次相同，证实本轮诊断修正没有抬高视觉分数。PingFang SC Semibold标题回退仍报硬错误；字体来源映射及原450/实200冲突保留待复核警告。原始平台值、页面包、素材和门槛不修改。

未验证：当日Figma实时重新导出、其他平台新联测、小程序真机、业务交互、全部未映射节点。无需新用户输入即可复跑本机验收；95%目标继续未达标，不以本轮工具通过替代。

制品：`.lanhu/acceptance/font-details-2026-12-08/summary.json`、`font-provenance-verification.json`、`preview/report.json`和`preview/details.html`。报告URL：`http://127.0.0.1:63153/details.html`。全量原图和实现图SHA记录在报告hashes；原图不替换。回滚本次功能提交并重建即可，不涉及用户项目、系统字体和认证信息。

## 2026-12-09 新 Figma 页面实测更正

页面节点 `828:980` 的差异分数曾从89.91655%显示为80.09947%，原因是实现输入不一致：前者是项目已有 `cost-form-figma-size.png`（375×1005，文件时间2026-11-27）；后者是 `cost-form-feedback.html` 的浏览器渲染（375×1008，文件时间2026-11-28），包含3条红色校验错误消息。两次使用同一 Figma 原图SHA-256 `ed203673e73f3ce2fb54d4fc99718725eec0fbe13cbf05299696b0b3f55ffd27`；同一MCP重跑PNG输入再次得到89.91655%。因此80.10%是不同验证错误状态预览的比较结果，不能描述为同一实现页面回归下降；两张输入均非当日DevTools/真机截图，也不证明当前代码完成度。差异由人工把输入混用并误报为分数下降，需以当前目标页面运行时截图重新验收。

证据：`.lanhu/acceptance/figma-new-page-2026-12-09/score-reconciliation.json`；生成脚本 `scripts/verify-spatial-fidelity.mjs` 同一轮固定原图并分别比较浏览器 URL 与存档 PNG。

### 卡片右上角 Figma SVG 逐节点审查

同页5个卡片图标（`828:998`、`828:1031`、`828:1065`、`828:1113`、`828:1149`）是 Figma 独立 VECTOR 节点，官方 SVG 文件逐项验证非空、MIME 与文件头、SHA-256；节点清单见 `.lanhu/acceptance/figma-new-page-2026-12-09/card-icon-audit.json`。历史 HTML 实现预览没有 `<img>`，也没引用图标文件或 nodeId；旧静态 PNG 出现近似图形，但各图标局部相似度只有62.28%–86.16%，仍有明显形态差异。历史 PNG 和含表单校验错误的浏览器页面是不同输入，不能互相代表。

Figma 本身对该多层填充矢量的 PNG/SVG 官方导出不同。用同一 nodeId 分别实时导出，检查字节 SHA 后，在 MCP 使用的 Chromium 中按原尺寸渲染比较；未修改的 SVG 相对该节点官方 PNG 为84.17%–86.13%局部相似度。这是两种官方导出与浏览器 SVG 渲染的差异证据，不是用户小程序或整页实现分数。图标边缘敏感的目标可使用同节点官方 PNG。

实现指南现同时提供矢量节点原 SVG，以及多层启用填充节点同 nodeId 的官方 PNG。两种原始文件都纳入资料包，分别验证 MIME、文件头、大小与 SHA；实现可任选一个版本，不能把二者叠放。`design_compare_implementation` 按实际引用资源核对对应任一 SHA、节点归属、图标边界及局部像素。未映射、两种原素材均缺失/被替换、或位置/尺寸偏差超过2px均为硬错误。没有节点映射时，仍按设计坐标计算 OpenCV ROI 并标记 `reference-position-unmapped`；该值只说明固定区域像素差异，不证明组件位置或素材来源。

实时页面包读取返回17/17当前素材已下载校验，其中11个矢量节点、5个双格式多层填充图标；页面原图 SHA 与之前记录相同。无需 Figma API 令牌，测试通过当前网页版 Figma 的只读本机插件桥接完成。原小程序源码没有修改。整个成本测算页仍未达95%，不将工具或单图标的改善表述为整页达标。

直接展示 Figma 原 SVG 的示例：`.lanhu/acceptance/figma-new-page-2026-12-09/card-icon-source-example.html`。原图与实现裁切见 `card-icon-crops.png`，资产 SHA 清单见 `asset-verification.json`。本次没有修改 `D:\前端\miniprogram_inanshan` 的 WXML/WXSS/业务源码。
