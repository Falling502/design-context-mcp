# 多设计平台适配器设计规范

**日期：** 2026-10-17
**状态：** Lanhu、Mockplus 原图和流程已实测；Figma 官方 API 已接入，完整联测等待配额恢复；未合并

## 目标

在当前蓝湖 MCP 基础上兼容 Figma 和 Mockplus，使 AI 能用同一套 MCP 工具读取设计页面、获取截图和资源，并把来自三个平台的页面加入同一套本地开发流程上下文。现有蓝湖工具和调用方式继续可用；用户确认三个平台适配完成后再合并到 `master`。

测试入口：

- Mockplus：`https://app.mockplus.cn/app/UE1EdquZG/design`
- Figma：`https://www.figma.com/design/emgYTUUESf6YZRi5MqOJrS/%25E5%2592%25A1%25E5%2595%25A1%25E5%258D%25B7?node-id=338-4885&t=89mclgKouU2fucYm-0`

## 统一模型

新增平台标识：`lanhu`、`figma`、`mockplus`。URL 可由 `auto` 自动识别，也可以由工具参数显式指定。

统一页面模型包含：

- `provider`、`projectId`、`pageId`、`name`；
- `pageUrl`、`thumbnailUrl`、宽高、分组路径；
- `selected` 和 `warnings`。

统一资源模型沿用当前 `AssetSummary`，额外记录来源平台和页面 ID。平台适配器不把 Cookie、Token、完整 response body 或截图写入日志和流程文件。

## 适配器边界

### `DesignProvider`

新增纯接口，负责 `matchesUrl`、`listPages`、`readPage`、`listAssets` 和 `downloadAsset` 所需的浏览器/接口数据转换。通用浏览器管理器负责复用登录态、打开页面、捕获截图、性能资源和平台允许的 JSON 响应；适配器只解析自己的响应。

### Lanhu

把现有左侧页面树和项目导航接口封装到 `LanhuProvider`，保持已有 `lanhu_list_sidebar` 等工具的结果兼容。流程节点增加 `provider` 和 `projectId`，旧文件缺少 `provider` 时按 `lanhu` 读取。

### Figma

首期使用用户提供的 Figma URL 和浏览器登录态，识别文件 ID、`node-id` 和页面上下文；优先解析公开/已登录页面中可访问的页面树、截图和导出资源。若当前会话无法获得结构化节点数据，返回结构化 `PROVIDER_UNAVAILABLE`，同时保留截图和页面摘要能力。官方 API Token 作为后续可选增强，不阻塞浏览器模式。

### Mockplus

使用用户提供的 Mockplus URL 和浏览器登录态，解析项目/应用 ID、设计页面树、截图和页面资源。Mockplus 内部接口可能随版本变化，适配器按响应 URL 白名单捕获 JSON，并提供 DOM/截图降级；不可解析时返回 `PROVIDER_UNAVAILABLE`，不伪造页面结构。

## MCP 工具

现有工具保持行为不变。新增或扩展参数：

- `provider?: "auto" | "lanhu" | "figma" | "mockplus"`，默认 `auto`；
- `lanhu_list_sidebar` 保持兼容，新增统一 `design_list_pages`；
- `lanhu_read_page`、`lanhu_capture_page`、`lanhu_list_assets`、`lanhu_download_asset` 的统一别名为 `design_read_page`、`design_capture_page`、`design_list_assets`、`design_download_asset`；
- `lanhu_connect_pages`、`lanhu_get_flow`、`lanhu_get_flow_context` 增加跨平台节点支持，并继续接受原参数。

统一工具返回 `provider`、项目标识、页面列表或页面摘要，以及可操作 warnings。平台无法提供的字段省略并说明原因。

## 流程文件兼容

流程文件版本升级为 `2`，节点字段增加 `provider` 和 `projectId`，边字段保持原有 label、description、condition。边 ID 使用 provider、projectId、fromPageId、toPageId 和 label 计算，避免三个平台的相同页面 ID 冲突。

版本 `1` 的蓝湖流程文件可自动迁移到版本 `2`，不修改蓝湖内容；迁移只在读取内存中完成，下一次写入时落盘。损坏或不支持的文件继续返回 `FLOW_INVALID`。

## 认证与安全

- 三个平台默认复用同一个本地浏览器会话文件；需要不同账号时支持按平台配置独立 storage state。
- 页面 URL 只接受对应平台的 HTTPS 主域/子域；下载资源继续使用平台 allowlist。
- API 响应捕获采用路径白名单，限制大小和字段范围；不记录认证信息和完整响应 body。
- 流程文件和下载目录继续经过 `assertInsideDirectory` 校验并使用原子写入。

## 验收标准

1. Lanhu 现有单元测试、真实 smoke test 和流程文件兼容测试全部通过；
2. Figma 测试 URL 能被识别，至少返回页面/节点选择结果、截图或明确的结构化能力 warning；
3. Mockplus 测试 URL 能被识别，至少返回页面选择结果、截图或明确的结构化能力 warning；
4. 三个平台的页面可加入同一流程文件，边 ID 不冲突；
5. 统一工具和旧 Lanhu 工具都能通过构建；
6. `npm test`、`npm run build`、`git diff --check` 通过；
7. 不自动合并，等待用户确认后一次性合并到 `master`。

## 2026-10-20 验收与认证修订

用户已授权通过验收后合并到本地 master，并明确禁止以截图、文件封面、其他节点图片或自行生成的图片替代缺失原图。这些要求取代以上截图/DOM 降级验收标准；显式截图工具只在用户明确调用时可用，不参与流程缩略图生成。

- 每个流程节点必须有对应页面自身的图片地址，HTTP 下载成功、非空、MIME 和图片文件头一致，原始字节通过 SHA-256 对应到 MCP 图片和本地下载文件。
- 图片缺失或下载失败返回明确错误；已有本地流程文件保持原样。
- 用户已接受 Figma 官方 API 令牌认证。支持本机 FIGMA_ACCESS_TOKEN_FILE（默认 .auth/figma-api-token）与 FIGMA_ACCESS_TOKEN；令牌只发送给 api.figma.com，禁止认证请求跟随重定向，CDN 请求不带令牌。
- Figma 文件导航保留 CANVAS/SECTION/GROUP 层级，选择 FRAME/COMPONENT/INSTANCE/COMPONENT_SET。文件读取深度为 3，优先复用响应中真实存在的指定节点，缺失时才通过 nodes API 验证，避免额外消耗配额。PNG 导出严格按 node ID 对应；空导出不补图。成功响应缓存 5 分钟，429 在当前服务进程中遵守 Retry-After 冷却时间。
- Figma API 模式明确区分结构化 API 数据与浏览器可见内容；不提供浏览器截图替代能力。
- 摹客真实接口为 /api/v1/app/info/:id 和 /api/v1/app/module/:id/design，读取 payload.pages 的 _id、thumbURL/imageURL、size，不使用 recycle 列表或项目封面。本次实际支持 Mockplus（摹客），不宣称支持墨刀。
- 已逐页下载验证蓝湖 91/91、摹客 100/100 张真实页面图片；两平台缩略图流程和上下文通过，验收截图调用次数为 0。
- Figma 已验证官方文件与指定节点读取，并下载 3 张官方节点 PNG。完整实时联测被 Starter/low HTTP 429 限制，Retry-After 约 41 小时，仍为未通过，不放宽验收、不合并。
