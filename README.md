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

Mockplus 默认复用蓝湖登录态；如果项目内存在 `.auth/mockplus-storage-state.json`，程序会自动优先使用该平台会话，也可以通过环境变量显式指定路径。Figma 默认使用本地插件桥接，不使用浏览器会话或 REST 令牌。

Figma 网页版：运行 `npm run build`、`npm run figma:setup -- "目标 Figma 链接"`（或调用 `design_figma_bridge_status`），打开输出的 `web.setupPath`，复制完整脚本。在目标 Figma 网页文件运行社区 [Scripter](https://www.figma.com/community/plugin/757836922707087381/scripter)，新建脚本，粘贴并运行，在桥接窗口确认当前文件链接。保持脚本运行；若浏览器询问本地网络访问则允许。无需桌面版，不导入本地 manifest。此网页路径已做本地协议/脚本环境模拟，仍待目标文件真实联测，不能宣称全量通过。

桌面版用户另可导入同一命令输出的 `manifestPath` 并运行 **Design Context Bridge**。两种入口复用同一只读实现：完整节点样式、字体分段、SVG、原始填充图片与节点 PNG 都走 Plugin API；PNG 使用 `exportAsync` 原始 1x，不截图或缩图。本机桥接跨 MCP 进程和 worker 热更新复用，断线重连不重放请求。生成文件含本机配对信息，请勿分享。详见 [安装和验收矩阵](docs/figma-plugin-acceptance.md)。

可选的 Figma 官方 REST API 需显式配置 `FIGMA_TRANSPORT=api`，令牌在本机 `.auth/figma-api-token` 或 `FIGMA_ACCESS_TOKEN_FILE` 配置，需要 `file_content:read` 和文件权限；也支持 `FIGMA_ACCESS_TOKEN`。令牌仅发送给 `https://api.figma.com/v1/`，不发送给 CDN，认证请求不跨域重定向。HTTP 429 冷却保存在本机 `.auth/figma-api-cooldown.json`，重启仍遵守。默认插件通道不自动尝试 REST，也不重新使用已返回 403 的网页通道。

## 登录蓝湖

运行：

```powershell
npm run auth
```

浏览器窗口打开后，手动完成蓝湖账号、短信或企业 SSO 登录，回到终端按 Enter。程序会把 storage state 写入 `.auth/storage-state.json`，不会把 Cookie 或 Token 打到日志中。常驻 MCP 期间页面读取与资源下载复用浏览器、登录上下文和工作标签页，并将页面读取排队；独立登录进程、MCP 重启和单独运行的实测命令各自启动浏览器。

也可以用同一个命令保存 Mockplus 会话：

```powershell
$env:DESIGN_AUTH_URL = "https://user.mockplus.cn/signin"
$env:DESIGN_AUTH_STORAGE_STATE = "D:\MCP\lanhu-mcp\.auth\mockplus-storage-state.json"
npm run auth
```

Figma 不再通过该浏览器登录流程读取设计文件。

## 构建和启动

```powershell
npm run build
npm start
```

MCP 客户端通信使用 stdio。Figma 插件桥接另外使用仅监听本机的端口（默认 `127.0.0.1:19431`），无需外网服务。`dist/index.js` 是稳定启动器：`npm run build` 先编译到带随机版本号的本地运行目录，成功后原子更新 `.lanhu/runtime.json`；已经连接的 MCP 会在当前请求完成后加载新工作进程并发送 tools/list_changed，不重放未完成的工具调用。新版本启动失败会继续使用旧版本，工作进程异常退出时会自动恢复；保存流程等写操作不会被自动重放。开发时可用 `npm run dev`，它不启用稳定启动器。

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
        "FIGMA_STORAGE_STATE": "D:/MCP/lanhu-mcp/.auth/figma-storage-state.json",
        "FIGMA_ACCESS_TOKEN_FILE": "D:/MCP/lanhu-mcp/.auth/figma-api-token",
        "MOCKPLUS_STORAGE_STATE": "D:/MCP/lanhu-mcp/.auth/mockplus-storage-state.json",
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

### 选择左侧页面并建立流程

`lanhu_list_sidebar` 会读取设计页左侧真实的分组树。每个页面同时提供唯一 `id`、所属 `groupPath`、缩略图和 `detailDetach` 直达链接，适合先让用户选择开发范围：

```json
{
  "url": "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=...&see=all",
  "includeThumbnails": true,
  "includeEmptyGroups": false
}
```

选择页面后，使用 `lanhu_connect_pages` 将跳转保存到本地流程文件。结果会附上所有流程节点各自的原图内容块和带箭头的 SVG 画布，已有节点和连线会保留。缺图、空响应、非图片响应或下载失败会直接报错，不会用截图或其他图片替代，也不会保存不完整的流程文件。`label` 是短标签，`condition` 描述进入目标页的条件，`description` 可以记录完整业务说明：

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

流程文件默认写入 `.lanhu/flows/<projectId>.json`；Figma 和 Mockplus 会使用带平台前缀的文件名，避免项目 ID 冲突。可用 `LANHU_FLOW_DIR` 修改目录。蓝湖内容仍只读，连线和文字说明只写入本地文件。`lanhu_get_flow`、`lanhu_get_flow_context` 以及对应的 `design_*` 流程工具也会为已连线节点返回图片内容块；JSON 中的 `thumbnails` 数组用 `pageId`、`sourceUrl`、`sha256`、`bytes` 和 `contentIndex` 把原始下载内容对应回流程节点，图片字节不作替换。Mermaid 图继续提供文本兼容表示，图片内容块是节点视觉展示的来源。

`lanhu_open_flow_editor` 打开本机交互画布：从左侧目录拖入页面原图、拖拽连接点画线或用连线模式点选页面，并填写模块需求、页面说明和跳转条件。保存前会重新下载校验所有节点原图，再检查流程修订号与写锁。

编辑器的模块、页面和连线说明旁都有 `AI 优化`。点击右上角 `AI 设置`，其他使用者可以选择 OpenAI、DeepSeek、Moonshot、Ollama、LM Studio 或自定义 OpenAI 兼容接口，再填写接口地址、模型和可选密钥。它只整理当前文本框内容，不新增事实，也不会自动保存；返回失败时原文保持不变。配置缺失会明确提示，不会伪造优化结果：

```dotenv
LANHU_AI_BASE_URL=http://127.0.0.1:1234/v1
LANHU_AI_MODEL=qwen2.5-coder
LANHU_AI_API_KEY_FILE=.auth/ai-api-key
LANHU_AI_TIMEOUT_MS=30000
```

通过界面保存的地址和模型写入本机 `.auth/ai-settings.json`，密钥只写入 `.auth/ai-api-key`，流程文件不会写入密钥。环境变量优先于界面保存值。服务端应兼容 `POST /chat/completions`，返回 `choices[0].message.content`；本地 Ollama、LM Studio、vLLM 或代理服务均可按其兼容地址配置。

`lanhu_list_elements` 列出蓝湖标注页图层 ID、顺序、视口坐标和 `isSlice`；`lanhu_inspect_element` 通过图层 ID 或坐标选择元素，读取右侧真实字体、尺寸、颜色、字距和文本，也可点击右侧字段复制并核验剪贴板。面板行为空时，工具会读取同一标注面板提供的 CSS 代码块补齐真实 CSS 值，不会推测默认字体或间距。对于切图/图片层，结果还包含蓝湖提供的 `slice.previewUrl`、切图名称、格式、平台、压缩设置和每个导出倍率的真实尺寸；把 `slice.previewUrl` 传给 `lanhu_download_asset` 下载原始切图，再按图层 `index`、位置、尺寸和透明度叠放。缺失值不推测，不使用截图 OCR 或整页原图替代切图。

需要还原一组元素时调用 `lanhu_inspect_elements`，在同一个已稳定的画布会话中一次读取最多 100 个图层，避免每个图层重新等待页面。每个结果的 `typography.css` 是可以直接映射到实现代码的字体族、数值字重、字号、行高、字距、对齐和颜色；`stack.selected` 与 `stack.overlapping` 返回真实 `data-index`、边界、透明度和切片标记，批量模式只返回相交切片并按 `index` 从小到大叠放。若平台没有提供原始切片 URL，`missingFields` 会包含 `slicePreviewUrl`，调用方必须报缺图，不能用截图或其他图片替换。任一图层不存在或右侧面板读取失败时整批报错，不返回部分结果。

截图工具仅在用户明确请求截图时使用。流程缩略图不会调用截图工具；Figma 文件封面也不能替代指定节点的缩略图。缺图会返回 `THUMBNAIL_UNAVAILABLE`，资源下载失败会返回 `DOWNLOAD_FAILED` 等明确错误，现有流程文件不会因此被改写。

### 速度和还原准确度

新增视觉检查：`design_validate_extraction` 逐项验证当前素材，`design_get_implementation_guide` 提供节点/样式对应与布局规范，`design_compare_implementation` 用 OpenCV 对平台原图和实现截图做比对。默认像素相似度门槛为 95%，同时检查 SSIM、局部偏差、实际字体、图片/背景链接、DOM 深度和 CSS 对应备注。达到全局分数不代表自动通过。返回并排图、热图、叠加图及可打开的 HTML/JSON 报告。小程序可输入开发者工具截图，未检查的字体/WXSS 保持未验证。输入示例、指标与实际证据见 [视觉检查文档](docs/visual-fidelity-acceptance.md)。

卡片有背景原图时，优先使用该节点素材，纯色只保留为实际底色。实现指南从结构化节点中识别启用的图片填充和底层满幅图片，保留原始填充索引、缩放方式、透明度和资源标识；隐藏备用图和小图标不当作背景。比较时核对实际下载的原素材与实现资源 SHA-256，纯色/渐变替代、错误图片或下载失败均报错，来源无法核对则待审查。没有结构化图层的平台不会猜测背景归属；小程序截图仍只验证像素。范围、用法和浏览器实测见 [卡片背景原图优先](docs/card-background-images-acceptance.md)。

不同生成模型可以继续编写页面，但视觉验收使用蓝湖、Figma 或 Mockplus 的同一页面原图和来源 ID、实现视口、OpenCV/字体/资源规则；还可配置单独的固定视觉评审模型，比较原图和实现截图并补充可见差异。评审结果不能覆盖像素、字体、原图来源或下载失败。此功能默认关闭；本机 Ollama 示例和边界见[跨模型视觉评审](docs/model-independent-visual-review.md)。它统一检查与修复反馈，不保证不同代码模型写出相同代码。

`design_prepare_page({url, pageId?, target, sourceProjectPath?})` 把同一页原图、完整图层和全部已发现当前素材下载为页面资料包。目标可选 `web`、`wechat-miniprogram`、`uniapp`，返回带 SHA-256 的 `packageId`、本地文件与实现合同；任何素材失败不发布部分成功包。不同模型先读取同一包，再用 `design_compare_implementation({pagePackagePath, implementationUrl或implementationPath})` 比较。工具重验包内原图、节点和全部素材的散列，保留未知样式与隐藏内容；资料包快照不会冒充新的平台实时验收。像素和视觉判断仍可用于小程序截图，但原生 WXML/WXSS/字体检查保持未验证。

源码写法规则：`design_get_code_rules` 返回项目 `design-code-rules.json` 或默认规则与提示词；`design_audit_code({projectPath, target?, pagePackagePath?})` 解析源码，报告卡片内容定位、组件复用、目录/页面体积、模板和选择器深度、样式备注及加载配置。允许有原因的装饰/角标定位；结构阈值仅作提示。页面包快照规则，`design_compare_implementation` 可传 `sourceProjectPath` 合并源码报告，视觉分数不覆盖源码错误。静态规则不证明业务分层、最终构建分包或95%还原度。配置、角色备注与限制见 [写法规则文档](docs/code-writing-rules.md) 和 [示例配置](design-code-rules.example.json)。

速度优化建立在可追溯的原图校验之上：同一个 MCP 进程内，相同缩略图 URL 的进行中请求只会发起一次；一批页面最多同时下载 4 张，返回顺序仍与左侧顺序一致。校验失败的响应不会进入缓存，也不会用旧图、截图、封面或其他节点图片补齐，因此失败时仍会明确中止并保留原流程文件。

还原布局时，优先调用带 `node-id` 的 Figma URL 或平台元素检查工具。Figma 文件结构先读取 Canvas 和直接顶层画板，指定节点再按需读取完整节点树，其中包含节点位置、尺寸、填充、描边、圆角、字体样式和子节点数据；内部组件不会自动冒充页面。蓝湖可用 `lanhu_list_elements` 和 `lanhu_inspect_element` 读取右侧真实标注值，缺失字段会标记为未知，不推测默认间距或字体。

### Figma 和 Mockplus

三个平台也可以通过统一的 `design_*` 工具调用，`provider` 默认会根据 URL 自动识别：

```json
{
  "url": "https://www.figma.com/design/file-key/file-name?node-id=338-4885",
  "provider": "auto",
  "includeThumbnails": true
}
```

对应工具包括 `design_list_pages`、`design_read_page`、`design_export_page`、`design_capture_page`、`design_list_assets`、`design_download_asset`、`design_connect_pages`、`design_get_flow` 和 `design_get_flow_context`。无法获得真实页面树时，不会把 URL 节点或应用入口冒充左侧页面。只有拿到所选节点自身的真实缩略图并成功下载，才允许建立缩略图流程。

Figma 将 CANVAS/SECTION/GROUP 保留为分组，列出各分组下首层 FRAME/COMPONENT/INSTANCE/COMPONENT_SET，遇到画板后不再把内部实现图层列为页面。链接选中 CANVAS 时不把它添加为画板。隐藏画板保留在目录中并标明 `visible: false`，不能因为导出失败而省略。

推荐先查目录，再选择画板、读取图层和单独导图，与蓝湖先选页再读取原图的使用顺序一致：

1. `design_list_pages({url, includeThumbnails: false})` 只读取目录，不导出图片。
2. `design_read_page({url: "含准确画板 node-id 的链接"})` 读取该画板完整图层和自身导出。`includeAssets: false` 只读结构，不导图。插件保留节点父子顺序、字体分段、布局、间距、填充、效果和变换，属性读取错误会保留在 `propertyErrors` 中；`designContext.source` 标明实际通道。较小的完整节点在 `designContext.selectedNode`，超过 1 MiB 的节点完整 JSON 保存到本机 `.lanhu/design-context/`，返回 `fullNodeFile` 的绝对路径、大小、SHA-256、`contentComplete: false` 及子节点链接；可读本地 JSON 或按子节点 URL 分开读取。`maxTextLength` 只限制文字摘要。REST 模式仍通过准确 `/nodes` 获取完整结构。
3. `design_export_page({url: "含准确画板 node-id 的链接"})` 单独请求该画板的官方 PNG（scale=1），实际下载并验证后返回原图内容块、绝对文件路径、MIME、字节数和 SHA-256。无需先完成全文件导出，也不使用浏览器截图或裁剪大图。蓝湖和摹客也可使用此工具，按所选页面自身的原图下载，必要时提供 `pageId`。

每个节点的图片只接受同一文件、同 ID 的官方导出：插件内部 `figma-plugin:` 标识绑定会话与设计版本，下载时通过本机插件获取该节点原始字节；REST 模式使用 `/v1/images/<file-key>` 同 ID 的导出项。SVG 图标和图片填充也能通过返回的内部标识调用 `design_download_asset`。空导出、隐藏节点、格式不符、超限、版本变化或断线均明确报错，不缩小或替换图片。`design_list_pages({includeThumbnails: true})` 检查全部列出页面：任何一张缺图就整批报错。单页导出不代表全文件验收通过。已有流程节点图片也必须逐一校验，失败不写文件。仅查看已选节点和连线可使用 `design_get_flow_context({projectUrl, includeSidebar: false})`。

插件模式按操作读取当前设计，没有旧网络响应回放；文件变化使旧资源失效，需要重新读取。REST 模式的成功结构和导出响应缓存 5 分钟，图片字节仍重新下载验证。`design_read_page` 返回实际通道的结构化节点，不宣称读取了网页 DOM；`design_capture_page` 在 Figma 模式明确报不支持。插件尚需目标文件实测的全量报告才能认定真实验收通过，协议模拟与构建成功不能替代。

Figma 插件通道的 `design_read_page` 和 `design_list_assets` 明确区分当前素材与隐藏备用内容，完整图层保留在 `designContext.selectedNode`（大节点为 `fullNodeFile`）：

独立素材清单不把布尔图标的内部构造路径或 `isMask: true` 遮罩定义冒充单独可见的 SVG。`designContext.assetExclusions` 分别记录 `boolean-operand` / `mask-definition`、节点 ID 和归属 ID；完整路径、填充、遮罩类型和图层顺序仍在原始 JSON。图片填充字节继续按自身资源提取，合成背景可按该背景节点自身的官方导出获取，不修改可见性、不用其他节点代替。

| 字段 | 含义 |
| --- | --- |
| `assets` | 当前页面启用的素材；`usage: "current-page"` |
| `hiddenAssets` | 隐藏备用素材；`usage: "hidden-reserve"`，保留资源标识和 `hiddenReasons` |
| `assetCounts` | `currentPage`、`hiddenReserve`、`total`，按资源标识去重后的数量 |
| `designContext.layerVisibility` | 原始子树每层的自身可见性、继承后的可见性和隐藏原因；不是删减后的图层树 |
| `designContext.selectedVisibility` | 所选节点的有效可见性，包含所选子树以外的隐藏父级 |

每条 `hiddenReasons` 都记录原因及对应图层的 ID、名称和类型：`self-hidden` 为节点自身关闭，`ancestor-hidden` 为具体父级关闭，`fill-hidden` 为图片填充关闭。资源的 `resourceRole` 区分页面原图 `page-image`、独立矢量导出 `vector-export` 和原始填充图片 `image-fill`。同一节点的同一填充图片若另有启用实例，仍归当前素材；原始填充列表保留全部记录。

隐藏节点可正常读取完整上下文，不自动导图。隐藏 PNG/SVG 标记 `downloadable: false`；显式下载时在调用 `exportAsync` 前报 `ASSET_NOT_ALLOWED`，不会修改设计可见性。隐藏填充的原始字节仍可按明确请求下载，保持归类为备用内容。`includeAssets: false` 不生成资源清单，仍提供完整图层及可见性说明。此分类不把隐藏内容导出失败改成通过；全量带图页面列表和流程原图校验仍遵守原标准。安装这次插件代码更新后需重新运行一次插件，普通状态检查不会重复改写安装文件。

摹客（Mockplus）的页面图片来自其设计模块接口的 `thumbURL` 或该页面自身的 `imageURL`。`imageURL` 是平台原始页面图片，不是浏览器截图。本适配器支持的是 `app.mockplus.cn`，不代表已支持墨刀。

历史报告（2026-10-20）记录蓝湖和摹客逐页原图验收通过；Figma 此前受 HTTP 429 限制，旧诊断和导出记录不算配额恢复后的验收。只有新的全量实时报告能作为 Figma 完成依据。目标平台是蓝湖、Figma、摹客（Mockplus），不包含墨刀。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LANHU_PROJECT_ROOT` | 当前目录 | `.env`、`.auth` 和下载目录的相对路径基准 |
| `LANHU_STORAGE_STATE` | `.auth/storage-state.json` | Playwright 登录态文件 |
| `FIGMA_STORAGE_STATE` | 历史配置 | Figma 网页通道已停用，当前读取不使用此会话 |
| `FIGMA_TRANSPORT` | `plugin` | 默认本地插件；只有显式 `api` 才启用 REST，不自动回退 |
| `FIGMA_BRIDGE_CONFIG_FILE` | 用户目录 `.design-context-mcp/figma-bridge.json` | 本机桥接端口/配对配置，默认多个 MCP 进程共用 |
| `FIGMA_ACCESS_TOKEN_FILE` | `.auth/figma-api-token` | 可选 REST 模式的本机令牌文件 |
| `FIGMA_ACCESS_TOKEN` | 无 | 可选环境变量；优先于令牌文件，只在本机配置 |
| `MOCKPLUS_STORAGE_STATE` | 使用 `LANHU_STORAGE_STATE` | Mockplus 浏览器登录态文件 |
| `LANHU_DOWNLOAD_DIR` | `downloads` | 资源下载目录 |
| `LANHU_FLOW_DIR` | `.lanhu/flows` | 页面流程 JSON 目录 |
| `LANHU_BROWSER_EXECUTABLE_PATH` | Playwright bundled browser | 可选的 Chrome/Chromium 可执行文件路径；Playwright 无头 shell 不可用时可指定系统浏览器 |
| `LANHU_HEADLESS` | `true` | MCP 调用时是否无头运行 Chromium |
| `LANHU_TIMEOUT_MS` | `30000` | 页面和资源请求超时 |
| `LANHU_MAX_DOWNLOAD_BYTES` | `52428800` | 单个资源最大字节数（50 MiB） |
| `LANHU_DEFAULT_VIEWPORT_WIDTH` | `1440` | 默认视口宽度 |
| `LANHU_DEFAULT_VIEWPORT_HEIGHT` | `900` | 默认视口高度 |
| `LANHU_AI_BASE_URL` | 无 | 本机 OpenAI 兼容服务地址，例如 `http://127.0.0.1:1234/v1` |
| `LANHU_AI_PROVIDER` | `custom` | 设置页中的服务类型标识 |
| `LANHU_AI_MODEL` | 无 | 发送给兼容服务的模型名 |
| `LANHU_AI_API_KEY_FILE` | `.auth/ai-api-key` | 本机 AI API 密钥文件；本地无鉴权服务可省略 |
| `LANHU_AI_API_KEY` | 无 | 可选本机环境变量；优先于密钥文件，不要提交到版本库 |
| `LANHU_AI_SETTINGS_FILE` | `.auth/ai-settings.json` | 设置页保存的接口和模型配置文件 |
| `LANHU_AI_TIMEOUT_MS` | `30000` | AI 优化请求超时 |
| `LANHU_VISUAL_JUDGE_ENABLED` | `false` | 显式启用对比报告中的独立视觉模型评审 |
| `LANHU_VISUAL_JUDGE_API_STYLE` | `openai-compatible` | 评审接口协议；本机 Ollama 使用 `ollama` 原生 JSON Schema |
| `LANHU_VISUAL_JUDGE_BASE_URL` | 无 | 视觉模型的 OpenAI 兼容地址，例如本机 Ollama `http://127.0.0.1:11434/v1` |
| `LANHU_VISUAL_JUDGE_MODEL` | 无 | 固定的视觉评审模型，例如已安装的 `llava:7b` |
| `LANHU_VISUAL_JUDGE_API_KEY_FILE` | `.auth/visual-judge-api-key` | 视觉评审密钥文件；本机 Ollama 无需密钥 |
| `LANHU_VISUAL_JUDGE_TIMEOUT_MS` | `90000` | 视觉评审请求超时，最大 300000 毫秒 |

工具只接受 HTTPS 蓝湖、Figma、Mockplus 主域/子域页面；下载资源只接受对应平台 CDN 和对象存储 allowlist。输入外部 URL、内网地址或越界文件名会返回结构化错误。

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
