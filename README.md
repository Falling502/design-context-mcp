# Lanhu MCP

本项目是一个本地运行的蓝湖 MCP 服务。AI 可以读取蓝湖分享页/页面 URL，获得页面结构化摘要和实际截图，发现页面使用的图片、SVG、字体和背景资源，并把指定图标下载到本地。

首版只读，不会评论、上传、删除或修改蓝湖内容。蓝湖登录通过一次 headed Chromium 浏览器完成，MCP 服务之后复用保存的登录态访问私有项目。

## 安装

要求 Node.js 20+。

```powershell
cd D:\MCP\lanhu-mcp
npm install
npx playwright install chromium
Copy-Item .env.example .env
```

`.env` 默认使用项目内的 `.auth/storage-state.json` 保存登录态，使用 `downloads/` 保存下载资源，并把本地页面流程保存到 `.lanhu/flows/`。这些运行目录都已加入 `.gitignore`。

## 登录蓝湖

运行：

```powershell
npm run auth
```

浏览器窗口打开后，手动完成蓝湖账号、短信或企业 SSO 登录，回到终端按 Enter。程序会把 storage state 写入 `.auth/storage-state.json`，不会把 Cookie 或 Token 打到日志中。

MCP 常驻运行后，连续工具调用复用同一浏览器、登录上下文和工作标签页。页面读取会排队使用标签页；下载直接复用登录上下文，不新开窗口或标签页。`LANHU_HEADLESS=true` 是默认值，正常调用不会弹出浏览器窗口。独立登录、重新启动 MCP 服务或独立运行实测命令会启动各自的浏览器进程，浏览器意外断开后会按需重建。

## 构建和启动

```powershell
npm run build
npm start
```

MCP 使用 stdio。交互式流程编辑器按需在本机 `127.0.0.1` 的空闲端口启动。开发时可用 `npm run dev`。

## 配置客户端

把 [mcp-config.example.json](mcp-config.example.json) 中的 `lanhu` 配置合并到 Claude Desktop、Cursor、Codex 等客户端的 MCP 配置中。示例使用绝对路径：

```json
{
  "mcpServers": {
    "lanhu": {
      "command": "node",
      "args": ["D:/MCP/lanhu-mcp/dist/index.js"],
      "env": {
        "LANHU_PROJECT_ROOT": "D:/MCP/lanhu-mcp",
        "LANHU_STORAGE_STATE": "D:/MCP/lanhu-mcp/.auth/storage-state.json",
        "LANHU_DOWNLOAD_DIR": "D:/MCP/lanhu-mcp/downloads",
        "LANHU_FLOW_DIR": "D:/MCP/lanhu-mcp/.lanhu/flows"
      }
    }
  }
}
```

## 给 AI 的使用方式

最直接的调用是把完整蓝湖 URL 传给 `lanhu_open_page`：

```json
{
  "url": "https://lanhuapp.com/web/#/item/your-project/your-page",
  "screenshot": true,
  "fullPage": true,
  "includeAssets": true
}
```

返回内容按顺序包含页面摘要、资源清单和 PNG image。视觉模型可以直接看到页面；文本模型可以读取标题、尺寸、可见文本、链接和资源元数据。

需要单独浏览资源时使用 `lanhu_list_assets`，它会合并以下来源并去重：

- 图片标签和 `srcset`；
- 页面内联 SVG；
- CSS `background-image`；
- 页面加载的网络图片、SVG 和字体；
- `link[rel=icon]` 等图标链接。

拿到资源 URL 后调用 `lanhu_download_asset`：

```json
{
  "pageUrl": "https://lanhuapp.com/web/#/item/your-project/your-page",
  "assetUrl": "https://lhcdn.lanhuapp.com/path/icon.svg"
}
```

工具会使用同一登录态和 Referer 下载资源，返回绝对路径、MIME、大小和 SHA-256。

辅助工具：

- `lanhu_read_page`：只读取结构化页面摘要；
- `lanhu_capture_page`：只返回页面 PNG；
- `lanhu_list_projects`：从已登录首页提取项目链接；
- `lanhu_list_pages`：从项目页提取画板/页面链接。

### 读取元素的字体、尺寸和间距标注

先从 `lanhu_list_sidebar` 获得某个页面的 `pageUrl`（`detailDetach` 链接），用 `lanhu_list_elements` 列出该设计版本的图层 ID。目录支持 `limit`、`offset` 分页，返回的 `bounds` 是浏览器视口 CSS 像素坐标，不是设计稿的逻辑坐标；图层 ID 仅属于当前页面和版本。

```json
{
  "url": "https://lanhuapp.com/web/#/item/project/detailDetach?pid=...&image_id=...",
  "limit": 200,
  "offset": 0
}
```

随后调用 `lanhu_inspect_element`，使用 `layerId` 或 `point: {"x": 600, "y": 400}` 二选一选择画布元素。工具真实点击图层、确认选中状态、切换到蓝湖 Web/px 标注，再读取右侧面板。下面的 `copyFields` 为可选项，会额外点击各字段并核对浏览器剪贴板写入：

```json
{
  "url": "https://lanhuapp.com/web/#/item/project/detailDetach?pid=...&image_id=...",
  "layerId": "5",
  "copyFields": ["width", "fontSize", "letterSpacing", "lineHeight", "content", "color"]
}
```

结果包含 `source: "lanhu-annotation-panel"`、位置、宽高、透明度，以及 `typography` 中的字体、字重、字号、行高、字距、对齐和正文。位置和尺寸使用设计稿逻辑像素（`coordinateSpace: "lanhu-design-logical-px"`），点击输入使用浏览器视口坐标（`selectionCoordinateSpace: "browser-viewport-css-px"`），两者不混用。测量值明确带有 `value` 和 `unit`；`raw` 保留右侧原始字段、颜色和已有代码。正文保留前导空格和换行。面板空字段返回 `null` 并列入 `missingFields`，不会读取蓝湖网站自身的 CSS 字体冒充设计值，不使用截图或 OCR。

字距与元素间距分别处理：`letterSpacing` 来自右侧“空间/字间距”；`distances` 仅保留蓝湖当前实际显示的距离标注。没有标注的 padding、margin 和元素间距不推算、不当作 CSS 值返回。

`copyFields` 支持 `width`、`height`、`opacity`、`fontSize`、`letterSpacing`、`lineHeight`、`content`、`color`。复制前写入一次性标记，避免旧剪贴板内容造成假成功，结束后恢复原内容；访问失败、复制未发生或值不一致均报 `CLIPBOARD_FAILED`。比较时只容许 Windows 的 CRLF/LF 换行转换，两份原值均保留，`comparison` 标明是否发生换行规范化。

这两个工具复用 MCP 当前浏览器、会话、工作标签页及访问队列，不另开窗口；不会上传或修改蓝湖设计内容。Figma 和摹客不在此元素检查功能的交付范围内。

### 选择左侧页面并建立流程

需要手动画线和填写说明时，调用 `lanhu_open_flow_editor`，传入可选的 `projectUrl`，打开返回的本地网址。也可以在本项目运行：

```powershell
npm run editor -- --url "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=..."
```

编辑器支持以下实际交互：

- 左侧按蓝湖真实分组展示原图缩略图，可以搜索、点击或拖入画布选择开发页面。
- 拖动页面标题调整位置；从右侧圆点拖到目标页面画线，也可切换“连线”模式依次点击起点、终点。
- 右侧输入整个模块的需求、单个页面的开发说明，以及连线的名称、进入条件和业务逻辑；可以先只写文字需求。
- 删除页面或连线，整理、缩放和适应画布；保存后重新打开恢复页面位置、连线和说明。
- “查看 AI 开发说明”预览并复制或下载完整需求。保存后的模块/页面/连线说明也会由 `lanhu_get_flow_context` 一起返回。

加载项目时先下载并校验所有页面原图，画布只使用这些原始字节。保存前重新读取蓝湖目录并验证所有已选节点的原图；失败不改写流程文件。文件修订检查可防止另一个窗口或 MCP 工具的修改被旧草稿覆盖。编辑器复用已有登录态；从 MCP 打开时还会复用同一浏览器管理器。网页不会接触 Cookie 或登录令牌。

`lanhu_list_sidebar` 会读取设计页左侧真实的分组树。每个页面同时提供唯一 `id`、所属 `groupPath`、缩略图和 `detailDetach` 直达链接，适合先让用户选择开发范围：

图片要求同时适用于实际提取和验收：默认提取缩略图时，工具先逐张下载页面自身原图，校验 HTTP、非空内容、MIME、图片文件头和大小限制。任一页面缺图或无法下载就返回明确错误，不返回部分成功的页面列表，不用截图、文件封面、其他页面图片或生成图补齐。成功结果的 `thumbnailChecks` 记录各页面原图 URL、字节数和 SHA-256。`includeThumbnails=false` 仅返回文字目录，不返回未经校验的图片地址。

```json
{
  "url": "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=...&see=all",
  "includeThumbnails": true,
  "includeEmptyGroups": false
}
```

选择两个页面后，使用 `lanhu_connect_pages` 把页面跳转保存到本地流程文件。结果包含每个流程节点对应的原始图片 MCP 内容块，以及嵌入这些原图的 SVG 连线画布；继续连接页面会保留全部已连接节点和连线。`label` 是短标签，`condition` 描述进入目标页的条件，`description` 可以记录完整业务说明：

```json
{
  "projectUrl": "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=...&see=all",
  "fromPageId": "页面唯一 ID",
  "toPageId": "另一个页面唯一 ID",
  "label": "提交",
  "condition": "表单校验通过",
  "description": "用户提交后进入审核页"
}
```

流程文件默认写入 `.lanhu/flows/<projectId>.json`，可用 `LANHU_FLOW_DIR` 修改目录。蓝湖内容仍只读，连线和文字说明只写入本地文件。`lanhu_get_flow` 返回保存的节点和边；`lanhu_get_flow_context` 额外返回 `flowchart LR` Mermaid 图和按页面整理的开发上下文，方便 AI 理解页面模块之间的逻辑。

连线写入前必须成功下载并校验全部流程节点的图片。缺图、空文件、伪图片、下载失败均直接报错，已有流程文件保持原样。读取流程和上下文也遵守同样的图片提取标准；截图工具只有在明确调用时使用，不参与补图。当前 master 只交付蓝湖；Figma、摹客的适配仍在独立功能分支，等待 Figma 配额恢复后完成联测再合并。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LANHU_PROJECT_ROOT` | 当前目录 | `.env`、`.auth` 和下载目录的相对路径基准 |
| `LANHU_STORAGE_STATE` | `.auth/storage-state.json` | Playwright 登录态文件 |
| `LANHU_DOWNLOAD_DIR` | `downloads` | 资源下载目录 |
| `LANHU_FLOW_DIR` | `.lanhu/flows` | 页面流程 JSON 目录 |
| `LANHU_BROWSER_EXECUTABLE_PATH` | Playwright bundled browser | 可选的 Chrome/Chromium 可执行文件路径；Playwright 无头 shell 不可用时可指定系统浏览器 |
| `LANHU_HEADLESS` | `true` | MCP 调用时是否无头运行 Chromium |
| `LANHU_TIMEOUT_MS` | `30000` | 页面和资源请求超时 |
| `LANHU_MAX_DOWNLOAD_BYTES` | `52428800` | 单个资源最大字节数（50 MiB） |
| `LANHU_DEFAULT_VIEWPORT_WIDTH` | `1440` | 默认视口宽度 |
| `LANHU_DEFAULT_VIEWPORT_HEIGHT` | `900` | 默认视口高度 |

工具只接受 HTTPS 蓝湖主域/子域页面；下载资源只接受蓝湖 CDN 和蓝湖对象存储 allowlist。输入外部 URL、内网地址或越界文件名会返回结构化错误。

## 测试

```powershell
npm test
npm run build
git diff --check
```

默认测试不访问真实蓝湖。需要真实页面 smoke test 时，先运行 `npm run auth`，再设置 `LANHU_LIVE_TEST=1`、`LANHU_TEST_PAGE_URL` 和 `LANHU_STORAGE_STATE` 后执行：

```powershell
$env:LANHU_LIVE_TEST = "1"
$env:LANHU_TEST_PAGE_URL = "https://lanhuapp.com/web/#/item/your-project/your-page"
$env:LANHU_STORAGE_STATE = "D:\MCP\lanhu-mcp\.auth\storage-state.json"
npm test -- --run tests/live.test.ts
```

如果蓝湖页面需要特定团队权限，使用有权限的账号重新执行 `npm run auth` 即可。
