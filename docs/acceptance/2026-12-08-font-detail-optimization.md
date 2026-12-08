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
