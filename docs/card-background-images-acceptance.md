# 卡片背景原图优先

目标：设计卡片有启用的图片填充或底层满幅背景子图层时，向 AI 明确提供原素材、填充方式和层序，不能只用纯色或渐变代替；纯色保留为真实底色。隐藏/关闭的备用图片不成为当前页面要求。没有原图时明确标缺失，不生成替代图。

验收矩阵（测试前定义）：

| 范围 | 预期 | 验证 |
| --- | --- | --- |
| 图片+底色、多个填充 | 优先图片，保留源图 ID/hash、顺序和 FILL/FIT/TILE/CROP；颜色仅底色 | 实现指南测试 |
| 底层背景子图层 | 只对层序在内容后、满幅覆盖的图片提出背景建议，不将头像/角标误判为背景 | 原始图层测试 |
| 隐藏/关闭填充 | 保留原树和备用身份，不要求显示隐藏内容 | 回归 |
| 纯色/渐变替换 | 即使像素相近也报缺少背景图片；无关小图不能满足要求 | 真实 Chromium |
| 正确原图、错误原图、坏链接 | 同节点的已校验素材通过；其他图片不通过；坏链接仍错误 | 下载 SHA + 实现资源 SHA 交叉比对 |
| MCP 与浏览器复用 | 普通读取/指南/比较均包含图片优先要求，生产 stdio 可调用 | 构建、回归、stdio 实测 |

不修改设计可见性，不下载整页原图替代卡片素材，不将名称猜测作为背景证据。没有图片证据的纯色卡片仍按纯色处理。比较时未能验证背景来源标未验证，不报通过。首轮用明示本机浏览器样例验证，不冒充真实外部设计验收。

## 使用方式

调用 `design_read_page` 或 `design_get_implementation_guide`，查看 `implementationGuide.nodes[].background`（独立指南工具为 `nodes[].background`）：`priority: "image"`、`replacementAllowed: false`，以及 `images` 内的节点 ID、`fillIndex`、原图 hash/资源 URL、`scaleMode`、透明度和来源。`fallbackColor` 只是实际底色。`layerOrder: "original-node-and-fill-order"` 表示保留原始节点与填充索引，不直接假定 CSS 背景列表的前后顺序相同；完整原始节点仍保留。

布局继续使用正常文档流、Flex/Grid 和卡片自身背景；确需叠层时使用等效图片层。不能把整张页面导出图放进卡片充当素材。下载使用返回的节点原素材 URL 和 `design_download_asset`。

调用 `design_compare_implementation` 并通过 `data-design-node-id` 或 `expectedElements` 的 `nodeId` + `selector` 对应卡片。已知节点的背景要求不会因为调用方省略 `backgroundImages` 而消失。比较工具实际下载源素材，核对 MIME/文件头/大小/SHA-256，再与绑定在该卡片上的实现图片资源比对；源素材失败会写入 `resourceErrors`，来源核对结果写入 `styleAudit.backgroundSourceChecks`。

纯色/渐变替代报 `BACKGROUND_IMAGE_MISSING`；图片与原素材不一致或不可下载报 `BACKGROUND_IMAGE_MISMATCH` / 资源错误；有图但无原图来源证据报 `BACKGROUND_IMAGE_UNVERIFIED`，报告为待核对而非通过。无关的头像/小图标不能满足卡片背景要求。

## 实际验证

分支：`feature/card-background-images`，基于 `90968e4`，尚未合并 master。改动涉及 `card-background.ts`、实现指南、浏览器资源归属、视觉工具及 server 调用，未新增依赖。

在 Windows x64、本机 Chromium、生产 stdio MCP 中验证，视口 380 × 260、DPR=1。默认相似度门槛 95%，SSIM 0.95，像素容差 16，最大局部变化比 0.15。样例为声明的本机浏览器测试页面，不是蓝湖/Figma/摹客业务页面。合成 SVG 仅作测试输入，不进入平台提取结果。

| 场景 | 实际结果 |
| --- | --- |
| 用纯色替代原背景 | failed，85.32%，`BACKGROUND_IMAGE_MISSING` |
| 用其他 SVG 替代 | failed，85.32%，`BACKGROUND_IMAGE_MISMATCH` |
| 使用相同原素材字节 | passed，100%，SSIM=1，背景检查无错误 |
| 来源返回 404 / 非图片 MIME | 真实 Chromium + 注入的来源适配器测试：failed，明确资源错误 |
| 渐变、无关小图标、隐藏/关闭填充、多图片顺序 | 自动回归通过 |

命令：

```powershell
npx vitest run --maxWorkers=2 --minWorkers=1
npm run build
node scripts/verify-card-background.mjs
git diff --check
```

结果：169 项通过，3 项外部 live 测试按默认配置跳过；构建成功，发布标识 `230476dc-faf8-4fc8-966c-3f927691ef4c`；stdio 验收 `accepted: true`。浏览器在同一进程内复用（各比较记录 `browserLaunches: 1`）。并排图已打开核对，参考图字节保持不变。

本机证据（相对本工作树）：

- RED：`.lanhu/acceptance/card-background-images-2026-11-28/red.log`，旧逻辑对新增预期失败；保留原始失败。
- 完整测试：`.lanhu/acceptance/card-background-images-2026-11-28/full-tests.log`。
- stdio：`.lanhu/acceptance/card-background-images-2026-11-28/stdio.log`。
- 最新报告：`.lanhu/acceptance/card-background-2026-11-28T02-22-27-831Z/report.json`，含图片路径、大小、SHA、各场景报告。
- 失败对照：`.lanhu/visual-reports/63d51759-28ee-4678-9940-34517da555ce/index.html`。
- 正确原图：`.lanhu/visual-reports/2402803f-961b-47eb-ad95-df9d762dbd5a/index.html`。

## 边界与交付状态

状态 B：静态、单元、真实本机浏览器、生产 stdio 通过；本次未重新登录外部设计平台，不宣称完成新的平台实时验收。自动背景归属依赖结构化节点及明确图片填充来源，当前主要由 Figma 插件提供；蓝湖/摹客缺少此结构时只返回通用规范或显式映射检查，不根据名称、整页预览或相似颜色编造卡片素材。FILL/FIT/TILE/CROP 等记录被保留，但本次未逐一验证所有裁剪变换与叠层组合，仍结合像素和局部差异检查。

小程序输入实现截图时只进行图像比对，不宣称检查了实际 WXML/WXSS、字体文件和资源请求。100% 是该测试视口的像素结果，不保证所有业务页面达到同一分数。未通过：无遗留本次范围内的测试失败；未验证：上述外部平台、真机及完整变换组合。

待询问：按用户先前“新分支验证后询问是否合并”的要求，等待本次合入 master 的确认。主工作树的用户修改及未跟踪输出保持原样。回滚：合并前继续使用 master 即可；合并后如需撤回，以本次功能提交执行 `git revert` 并重新构建，保留已有流程和原素材文件。未推送远程。
