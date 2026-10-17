# 蓝湖 MCP 设计规范

**日期：** 2026-10-17  
**状态：** 已获用户确认，待 spec 审阅

## 目标

构建一个本地运行的 Model Context Protocol（MCP）服务器，让支持工具调用和视觉输入的 AI 能够通过蓝湖分享链接或页面链接：

1. 读取目标页面的标题、尺寸、可见文本、链接、页面摘要；
2. 看到目标页面的实际渲染截图；
3. 发现页面加载的图片、SVG、字体和背景资源，重点支持页面所需图标；
4. 将指定资源下载到受控的本地下载目录；
5. 复用用户在浏览器中完成的蓝湖登录态，访问私有项目和需要权限的页面。

首版只读，不修改蓝湖项目内容，不执行评论、上传或删除操作。

## 方案与取舍

采用 **TypeScript + MCP stdio + Playwright 浏览器会话**。

- Playwright 负责登录态、SPA 路由、页面渲染、截图、同会话资源下载和网络资源观察。蓝湖的内部接口没有稳定的公开契约，浏览器路径可覆盖分享页和私有项目。
- MCP 服务器通过 stdio 启动，适配 Claude Desktop、Cursor、Codex 等本地 MCP 客户端，无需额外 HTTP 端口。
- 直接 HTTP API 不作为首版主路径，只把页面内部接口返回作为未来可选优化。这样可以减少对蓝湖前端版本和私有签名的依赖。
- 登录在单独的 headed 浏览器命令中完成并保存 storage state；MCP 进程默认无头加载该 state，避免每次工具调用重新登录。

## 运行边界

- 运行环境：Node.js 20+、Windows/macOS/Linux。
- 浏览器：Playwright Chromium。
- 入口目录：`D:\MCP\lanhu-mcp`。
- 页面输入：`https://lanhuapp.com/...` 或其受信任子域的分享/页面 URL。
- 资源下载目录：默认项目下的 `downloads/`，可由 `LANHU_DOWNLOAD_DIR` 配置。
- 会话文件：默认项目下的 `.auth/storage-state.json`，必须被 `.gitignore` 忽略。
- 仅允许 HTTPS；仅允许蓝湖主域、蓝湖子域及由蓝湖页面发现的已知蓝湖 CDN/对象存储资源。
- 下载默认限制 50 MiB/文件，文件名清理后写入下载目录；禁止通过输入路径逃逸到下载目录之外。
- 截图返回 PNG MCP image 内容；页面摘要作为 JSON 文本内容返回。截图默认视口 1440×900，可由工具参数覆盖。

## MCP 工具契约

所有工具在认证缺失、页面无法加载、URL 不可信或资源超限时返回结构化错误文本，并包含可操作的修复建议。

### `lanhu_read_page`

输入：

- `url: string`：蓝湖分享/页面 URL。
- `includeAssets?: boolean`：默认 `true`，是否同时提取资源摘要。
- `maxTextLength?: number`：默认 20,000，限制可见文本长度。

输出文本 JSON：

- `url`、`title`、`pageId`（如果能从 URL/DOM 推断）、`viewport`；
- `text`：去除空白后的可见文本；
- `links`：页面中可见链接的 `href` 和文本；
- `assets`：资源摘要数组，每项包含 `id`、`url`、`kind`、`mimeType`、`width`、`height`、`source`；
- `warnings`：页面加载或解析的非致命问题。

### `lanhu_capture_page`

输入：

- `url: string`；
- `fullPage?: boolean`：默认 `true`；
- `width?: number`、`height?: number`：视口范围 320–4096。

输出：

- 一段 JSON 文本，包含最终 URL、标题、截图像素尺寸；
- 一个 `image` 内容块，`mimeType: image/png`，`data` 为 base64。

### `lanhu_list_assets`

输入：

- `url: string`；
- `kinds?: ("image" | "svg" | "font" | "background" | "other")[]`；
- `includeNetworkResources?: boolean`：默认 `true`。

输出文本 JSON：

- 去重后的资源数组；
- `id` 为稳定的短哈希；
- `url` 为可下载的 HTTPS URL（内联 data URL 仅作为不可下载提示）；
- `source` 为 `img`、`svg`、`css-background`、`link` 或 `network`；
- `mimeType`、`width`、`height`、`bytes`（能探测时提供）；
- `downloadable` 和 `warnings`。

资源发现来源：

1. `img.currentSrc`、`source.srcset`、`link[rel=icon]`；
2. 页面内联 SVG 的尺寸和序列化摘要；
3. computed style 中的 `url(...)` 背景图；
4. `performance.getEntriesByType("resource")` 中的图片、SVG、字体；
5. Playwright response 监听到的同页面资源。

### `lanhu_download_asset`

输入：

- `pageUrl: string`：用于校验资源属于该蓝湖页面和设置 Referer；
- `assetUrl: string`：来自 `lanhu_list_assets` 的资源 URL；
- `filename?: string`：可选文件名；默认根据 URL 路径和 MIME 推断；
- `overwrite?: boolean`：默认 `false`。

输出文本 JSON：

- `path`：已保存文件的绝对路径；
- `filename`、`mimeType`、`bytes`、`sha256`；
- `sourceUrl`；
- `warnings`。

下载使用与页面相同的浏览器上下文和 Cookie，支持私有资源；响应状态、Content-Type、大小均校验后才写文件。

### `lanhu_open_page`

输入：

- `url: string`；
- `screenshot?: boolean`：默认 `true`；
- `fullPage?: boolean`：默认 `true`；
- `includeAssets?: boolean`：默认 `true`。

输出按顺序包含：

1. 页面摘要 JSON；
2. 资源清单 JSON（如启用）；
3. 页面 PNG image（如启用）。

它是 AI 读取页面和理解视觉内容的快捷工具，内部复用 `lanhu_read_page`、截图和资产提取逻辑。

### `lanhu_list_projects`

无必填参数，可选 `teamId`。

实现优先通过已登录蓝湖首页/项目列表 DOM 中的项目链接和标题进行提取；如果当前蓝湖版本没有可识别列表，则返回空数组和 `warnings`，并建议直接使用页面 URL。该工具不依赖硬编码的私有 API 响应。

### `lanhu_list_pages`

输入：

- `projectUrl: string`。

打开项目页面并提取项目内页面/画板链接、名称和缩略图 URL；页面结构变化时返回已识别结果和 warnings。它是辅助导航能力，主要入口仍是直接页面/分享 URL。

## 浏览器会话

新增命令 `npm run auth`：

1. 启动 headed Chromium；
2. 打开蓝湖登录页；
3. 用户手动完成账号、短信或企业 SSO 登录；
4. 用户回到终端按 Enter；
5. 写出 `.auth/storage-state.json`；
6. 关闭浏览器并提示后续把 MCP 指向该会话文件。

MCP 启动时：

- 若会话文件不存在，工具返回 `AUTH_REQUIRED`，说明执行 `npm run auth`；
- 读取会话后打开独立页面上下文；
- 每次工具调用复用上下文，并在退出时关闭浏览器；
- 不把 Cookie、Token 或 response body 写入日志。

## 内部模块

- `src/config.ts`：环境变量、目录、超时、下载和视口设置；
- `src/security.ts`：URL allowlist、路径清理、最大字节数；
- `src/browser.ts`：Playwright 生命周期、登录态、页面导航、同会话请求；
- `src/assets.ts`：DOM/CSS/网络资源提取、去重、类型推断；
- `src/page-reader.ts`：页面摘要、文本、链接和页面 ID 解析；
- `src/downloads.ts`：安全下载、文件命名、哈希和 MIME 校验；
- `src/server.ts`：MCP server、工具 schema、错误转换和 image 内容组装；
- `src/auth.ts`：交互式登录与 storage state 导出；
- `tests/`：安全规则、资产提取、页面解析、下载和工具 schema 测试。

## 错误模型

错误 JSON 统一包含：

- `code`：`AUTH_REQUIRED`、`INVALID_URL`、`PAGE_LOAD_FAILED`、`ASSET_NOT_ALLOWED`、`DOWNLOAD_TOO_LARGE`、`DOWNLOAD_FAILED`、`BROWSER_UNAVAILABLE`；
- `message`：面向用户的中文说明；
- `details`：可选的安全或 Playwright 原因；
- `recovery`：可执行的下一步。

工具失败不泄露 Cookie、Authorization header 或完整响应 body。

## 测试和验收

自动化测试：

- URL allowlist 拒绝 `file://`、内网 IP、非蓝湖域名和不安全重定向；
- 路径清理拒绝 `..`、盘符、绝对路径和控制字符；
- 资产提取正确合并 img、SVG、CSS background、network resource，并稳定去重；
- 页面摘要限制文本长度，正确提取 title、links、尺寸；
- 下载校验状态、MIME、最大字节数和 SHA-256；
- MCP 工具注册包含上述名称、输入 schema 和 image 输出分支。

可选真实 smoke test（设置 `LANHU_LIVE_TEST=1`）：

- 使用本地 storage state 打开一个用户提供的蓝湖页面；
- `lanhu_open_page` 能返回摘要和 image；
- `lanhu_list_assets` 至少识别一个页面图片或图标；
- `lanhu_download_asset` 能保存一个资源并复验哈希。

验收标准：

- 首次运行按 README 可完成安装、登录和 MCP 客户端配置；
- AI 传入一个蓝湖页面 URL 后，可以获得结构化页面信息和实际截图；
- AI 可以从资源清单中选择图标并下载到本地；
- 没有蓝湖登录态或输入外部 URL 时，失败信息清晰且不会访问/写入越界路径。
