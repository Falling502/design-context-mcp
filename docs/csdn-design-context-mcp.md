# Design Context MCP 实践：设计稿原图读取、流程连线与 OpenCV 还原度检查

作者 / 修改人：[Falling502](https://github.com/Falling502)

很多团队已经把页面放在蓝湖、Figma 或摹客里，但开发时仍然要反复做几件事：打开设计稿、确认左侧页面、下载图片、查看字体和间距、解释页面跳转关系，然后把这些信息重新讲给 AI。

设计上下文不完整，是影响还原效率的一个原因。只有一张截图，AI 很难知道图片是不是原图、页面之间如何跳转、某个文字使用了什么字体，也无法判断多个图片切片怎样叠放。最终还原效果还取决于代码生成能力、字体是否可用、布局实现和视觉检查。

我做了一个本地运行的 Design Context MCP，把设计平台中的页面、原图资源、元素标注和页面流程提供给支持 MCP 的 AI 客户端。最近补上了获取时的图像健康检查、实现规范、OpenCV 视觉对比，以及“卡片有背景原图就优先用原图”的检查规则。

蓝湖和 Mockplus（摹客）已有全量原图验收记录。Figma 已通过本地插件读取真实文件、导出可见画板，并区分当前素材和隐藏备用内容；但全文件原图仍有失败项，整体适配尚未达标。墨刀暂不在支持范围内。

项目地址：[Falling502/design-context-mcp](https://github.com/Falling502/design-context-mcp)

> 本文真实项目配图中的页面内容、页面名称和项目链接已做模糊处理，仅保留页面轮廓、流程连线和操作界面。新增视觉对比图来自专门的本机测试页面，不含客户设计内容。模糊处理仅用于文章配图，实际提取的设计资源不做模糊处理。

> 验收要求：全量页面及其原图必须全部通过验证；任一页面缺图、下载失败或完整流程未验证，均不达标。单个节点成功不能代替全量验收。

本文记录截至 2026 年 11 月 28 日的本地实现状态：OpenCV 视觉检查已合入本地 `master`，功能提交为 `7ad415d`；卡片背景原图优先增强位于 `feature/card-background-images`，提交 `81701cf`，已验证，尚未合并。本文更新不代表这些本地提交已同步到 GitHub，使用前应核对检出的版本。

## 一、这个 MCP 解决什么问题

它的工作方式可以概括为：

```text
设计平台 URL
    ↓
页面分组 / 左侧页面目录
    ↓
页面结构 + 平台原图 + 元素标注
    ↓
资源下载校验 / 页面流程连线 / AI 描述优化
    ↓
实现指南：字体、布局、素材与节点对应
    ↓
AI 编写页面 → OpenCV 对比 → 按差异修正
```

与普通网页截图方案相比，项目把“看到页面”和“拿到可以使用的资源”分开处理：

- 页面图片必须来自平台提供的原图或官方导出图。
- 图片会实际下载，并校验 MIME、文件头、大小和 SHA-256。
- 缺图、空响应或下载失败时直接报错，不返回部分成功结果。
- 浏览器截图属于单独的浏览器画面能力，不能用截图替代页面原图。`lanhu_open_page` 默认会截图；遵循本文原图读取流程时，必须显式传入 `screenshot: false`。
- 页面流程中的每个节点都绑定自己的图片来源，连线保存前会再次校验。

这样，AI 后续生成页面代码时，引用的是原始设计资源，而不是一张无法拆解的封面图或浏览器截图。

视觉检查增加了反馈步骤：先检查获取到的图像是否可解码、尺寸是否合理，再比较实现页面的截图和参考原图，返回差异区域、字体和资源问题。它可以减少凭肉眼反复找问题的时间，但不会自动替开发者写完或修好页面。

## 二、当前功能

| 能力 | 说明 |
| --- | --- |
| 页面目录 | 读取蓝湖左侧真实分组树，返回页面 ID、分组路径、缩略图来源地址和直达链接；开启缩略图时逐张下载校验 |
| 页面读取 | 获取页面摘要、可见文本、链接和资源元数据；各平台返回字段不同 |
| 原图下载 | 下载页面或节点自身的原图/官方导出图，返回本地路径、MIME、大小和 SHA-256 |
| 资源发现 | 发现图片、SVG、CSS 背景、字体、favicon 和网络加载资源 |
| 蓝湖元素检查 | 读取字体、字号、行高、字距、颜色、尺寸、位置和图层信息 |
| 蓝湖图片叠放 | 获取切片的真实预览地址、层级、边界、透明度和导出信息 |
| 蓝湖流程画布 | 用页面缩略图拖入节点、拖动节点、点击或拖拽连线 |
| 流程说明 | 为页面、模块和连线填写需求、条件和业务描述 |
| AI 优化 | 在描述框中调用 OpenAI 兼容接口整理文字，只回填文本，不自动保存 |
| 获取健康检查 | 所选原图复用已下载字节，检查可解码性、尺寸、透明度和低信息疑点；全部已发现当前素材可单独检查 |
| 实现指南 | 提供准确节点值、布局建议和 CSS 备注模板；未知值保持未知，不把设计层级逐层变成 DOM |
| 还原度检查 | OpenCV 输出像素相似度、SSIM、局部差异、并排图、热图和叠加图；浏览器通道还检查字体与资源 |
| 卡片背景增强 | 有背景原图时优先使用；检查纯色替代、错图和下载失败。目前在独立功能分支 |
| 多平台接口 | 蓝湖、Mockplus（摹客）使用统一的 `design_*` 工具；Figma 插件有真实读取证据，全文件原图仍未达标 |
| 本地运行 | MCP 连接使用 stdio；交互编辑器另外监听本机 `127.0.0.1` 随机端口 |

## 三、安装项目

要求 Node.js 20 或更高版本。

```powershell
git clone https://github.com/Falling502/design-context-mcp.git
cd design-context-mcp
npm install
npx playwright install chromium
Copy-Item .env.example .env
npm run build
```

项目默认使用以下本地目录：

- `.auth/`：浏览器登录态和本机凭据。
- `downloads/`：实际下载的设计资源。
- `.lanhu/flows/`：页面流程 JSON 文件。

这些目录已加入 `.gitignore`。不要把 Cookie、Figma token 或 AI API key 粘贴到文章、命令历史或版本库中。

## 四、第一次登录并复用浏览器会话

蓝湖和摹客可以通过可见的 Chromium 浏览器登录并保存会话。蓝湖运行：

```powershell
npm run auth
```

浏览器打开后完成账号、短信或企业 SSO 登录，再回到终端按 Enter。蓝湖默认保存到：

```text
.auth/storage-state.json
```

摹客单独保存登录态：

```powershell
$env:DESIGN_AUTH_URL = "https://user.mockplus.cn/signin"
$env:DESIGN_AUTH_STORAGE_STATE = Join-Path (Get-Location).Path '.auth/mockplus-storage-state.json'
npm run auth
```

以上命令在项目根目录执行。登录完成后，在当前 PowerShell 中清除临时覆盖配置，避免下次运行蓝湖登录时仍打开其他平台：

```powershell
Remove-Item Env:DESIGN_AUTH_URL -ErrorAction SilentlyContinue
Remove-Item Env:DESIGN_AUTH_STORAGE_STATE -ErrorAction SilentlyContinue
```

保存登录态不代表永久有效。遇到登录过期时，重新运行对应平台的登录步骤。

常驻 MCP 进程内会复用浏览器、上下文和工作标签页，并将页面读取排队。同一个进程中的相同图片请求也会合并，避免重复下载。单独启动登录脚本、另一个 MCP 进程或单独的测试命令，会各自创建自己的浏览器进程，这是进程隔离带来的正常行为。

## 五、接入 Claude、Cursor、Codex 等 MCP 客户端

下面以安装在 `D:/MCP/design-context-mcp` 为例，请把所有路径替换成自己的项目绝对路径。对于采用 `mcpServers` 配置格式的客户端，可参考项目中的 `mcp-config.example.json`：

```json
{
  "mcpServers": {
    "design-context": {
      "command": "node",
      "args": ["D:/MCP/design-context-mcp/dist/index.js"],
      "env": {
        "LANHU_PROJECT_ROOT": "D:/MCP/design-context-mcp",
        "LANHU_STORAGE_STATE": "D:/MCP/design-context-mcp/.auth/storage-state.json",
        "MOCKPLUS_STORAGE_STATE": "D:/MCP/design-context-mcp/.auth/mockplus-storage-state.json",
        "LANHU_DOWNLOAD_DIR": "D:/MCP/design-context-mcp/downloads",
        "LANHU_FLOW_DIR": "D:/MCP/design-context-mcp/.lanhu/flows"
      }
    }
  }
}
```

不同客户端的配置入口和格式可能不同，请按各自的 MCP 配置方式填写相同的启动命令、参数和环境变量。这里的兼容性指标准 MCP stdio 工具连接，不能据此宣称已在所有 AI 框架逐一联测。文本和图片展示效果还取决于客户端对 MCP 内容块的支持。

MCP 连接本身不需要配置公网地址或端口。后文的交互画布会另行启动本机 HTTP 服务，并返回浏览器可打开的地址。

启动目录、代码版本和认证文件必须对应。若分别保存了测试环境与日常环境，应在启动配置中显式指定实际路径，修改后重新加载 MCP 服务。

## 六、完整操作流程

下面以蓝湖页面为例。摹客可以通过 `design_*` 工具读取目录、下载资源和管理流程；本文展示的交互画布与元素标注工具目前面向蓝湖。Figma 当前未达标，不纳入本节的可用平台范围。

示例中的 `...`、尖括号占位内容和页面 ID 都需要替换成当前工具返回的真实值。

### 1. 读取左侧页面目录

把蓝湖项目或画板 URL 传给 `lanhu_list_sidebar`：

```json
{
  "url": "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=...&see=all",
  "includeThumbnails": true,
  "includeEmptyGroups": false
}
```

返回的每个页面包含：

- 页面唯一 `id`；
- 页面名称和 `groupPath`；
- 该页面自己的 `thumbnailUrl` 图片来源地址；
- 可以直达页面的 `detailDetach` URL。

开启 `includeThumbnails` 后，工具在返回前逐张实际下载校验，并附带 `thumbnailChecks`。目录工具本身返回的是文本 JSON，不会直接附加图片内容块。AI 可以先展示这棵页面树，由用户选择要开发的页面；需要图片文件时，再下载所选条目的 `thumbnailUrl`。

![蓝湖左侧页面目录与标注画布，页面内容已模糊](images/lanhu-annotated-page-latest.png)

图 1：蓝湖标注界面。左侧是实际分组和页面列表，右侧是所选页面的标注画布。页面内容、页面名称和项目标识已模糊，仅保留轮廓和操作界面。

### 2. 读取页面和页面原图

选择页面后，用返回的直达链接调用 `lanhu_open_page` 获取摘要和资源清单，并明确关闭截图：

```json
{
  "url": "<所选页面直达链接>",
  "screenshot": false,
  "fullPage": false,
  "includeAssets": true
}
```

这次调用返回文本摘要和资源清单，**不会返回原图图片内容块**。`lanhu_open_page` 的 `screenshot` 默认值是 `true`；打开该选项得到的是浏览器截图，不能算作页面原图。统一工具 `design_read_page` 也返回文本摘要，参数为 `url`、`provider`、`includeAssets` 和 `maxTextLength`，不使用上述截图参数。

要保存页面原图，把上一步目录中该页的真实 `thumbnailUrl` 传给 `lanhu_download_asset`：

```json
{
  "pageUrl": "<所选页面直达链接>",
  "assetUrl": "<该页面的 thumbnailUrl>",
  "filename": "selected-page.png"
}
```

`filename` 按来源的实际格式填写，示例假设来源为 PNG。下载结果包含本地绝对路径、MIME、字节数和 SHA-256。MIME 与文件头不匹配、文件为空、超过大小限制或下载失败时，工具返回结构化错误。

图标和切图需要分别获取：可用 `lanhu_list_assets` 查找页面资源，或在元素检查结果中取得对应切片的 `slice.previewUrl`，再调用下载工具。整页原图、图标切片和浏览器画面是不同的资源，不能互相替代。

![蓝湖完整设计画布，具体页面内容已模糊](images/lanhu-full-page-latest.png)

图 2：蓝湖完整设计画布。页面内容和项目标识已模糊，保留完整页面的轮廓，展示目录与画布的关系。这两张文章配图用于说明操作位置，不属于原图提取的验收证据。

### 3. 读取字体、间距和图片叠放关系

蓝湖标注页可以先调用：

```text
lanhu_list_elements
```

它会列出图层 ID、顺序、位置、尺寸和 `isSlice`。然后把图层 ID 传给：

```text
lanhu_inspect_element
```

工具会读取右侧真实标注值，包括字体族、数值字重、字号、行高、字距、对齐、颜色和尺寸。对于图片或切图层，还会返回 `slice.previewUrl`、切图格式、压缩设置和导出倍率。

如果一次需要还原多个元素，使用 `lanhu_inspect_elements` 批量读取，避免每个图层都重新等待画布。它会返回真实的 `data-index`、边界、透明度和相交切片，并按图层顺序给出叠放结果。

这里有一个重要规则：标注面板缺失的值会标记为未知，不会猜测默认字体、间距或颜色；没有原始切片地址时必须报缺图，也不能拿整页截图代替切片。

这些数据用于辅助实现布局，不能直接保证还原率。页面坐标可以帮助理解相对位置，但开发时仍需结合容器结构选择 Flex、Grid 或局部定位；字体还需要确认授权和本机加载结果。多个图片叠放时，应同时核对切片边界、层级与透明度，再做浏览器视觉检查。

结构化节点可用时，进一步调用 `design_get_implementation_guide`。它提供节点和开发样式的对应，要求先用正常文档流、Flex/Grid、`gap` 和容器 `padding` 组织布局；仅真实的装饰叠层、角标或固定栏考虑定位。卡片圆角、边框和底色通常写在卡片自身，不能因为设计里有一层矩形，就额外套一层定位容器。

### 4. 创建页面流程

在 MCP 客户端调用 `lanhu_open_flow_editor`，可以传入 `projectUrl`。工具会启动本地服务并返回编辑器 URL，在浏览器打开这个地址即可使用。

也可以在项目根目录单独运行：

```powershell
npm run editor
```

保持命令运行，打开终端输出的 `http://127.0.0.1:<随机端口>/...` 地址，粘贴蓝湖项目链接，点击“加载页面”。之后按以下步骤操作：

1. 从左侧目录把页面缩略图拖入画布。
2. 拖动节点调整位置。
3. 从节点连接点拖到另一个节点，或进入连线模式后依次点击两个页面。
4. 为页面填写页面说明，为模块填写需求，为连线填写标签、条件和业务描述。
5. 点击保存，流程文件写入 `.lanhu/flows/`；具体文件路径以返回结果为准。

连线写入前会重新校验所有节点图片，并检查文件修订号和写锁。任意节点图片缺失或下载失败时，已有流程文件保持原样。

也可以直接调用 `lanhu_connect_pages` 建立连线。以下是登录到首页的参数示例，两个页面 ID 必须替换成目录中实际返回的 ID，跳转条件由用户确认：

```json
{
  "projectUrl": "https://lanhuapp.com/web/#/item/project/stage?pid=...&tid=...",
  "fromPageId": "<目录返回的登录页 ID>",
  "toPageId": "<目录返回的首页 ID>",
  "label": "登录",
  "condition": "账号和密码校验通过",
  "description": "用户提交登录表单后进入首页"
}
```

调用 `lanhu_get_flow` 或 `lanhu_get_flow_context` 时，节点会带回自己的原图内容块和带箭头的 SVG 流程图。JSON 中的 `thumbnails` 用 `pageId`、`sourceUrl`、`sha256`、`bytes` 和 `contentIndex` 把图片与节点对应起来。

下面是一次真实登录态下的本地流程编辑器画面：左侧是已校验的页面缩略图，中间是两个页面节点和连线，右侧可以填写跳转名称、条件和业务说明。

![本地页面流程编辑器](images/flow-editor.png)

图 3：本地蓝湖流程画布。节点中的设计内容和页面名称已模糊，缩略图轮廓、连接关系与说明输入区保留。

### 5. 用 AI 优化流程描述

编辑器里的页面、模块和连线描述框旁边都有“AI 优化”。它把当前文本交给用户配置的接口，并在提示词中要求保留事实、不得新增业务规则；返回文本只回填描述框，不自动保存。模型输出仍需检查，调用失败时保留原文。

点击右上角“AI 设置”，可以选择：

- OpenAI；
- DeepSeek；
- Moonshot；
- Ollama；
- LM Studio；
- 其他 OpenAI 兼容接口。

例如使用本地 LM Studio：

```dotenv
LANHU_AI_BASE_URL=http://127.0.0.1:1234/v1
LANHU_AI_MODEL=qwen2.5-coder
LANHU_AI_TIMEOUT_MS=30000
```

通过界面保存的接口地址和模型写入 `.auth/ai-settings.json`，密钥只写入 `.auth/ai-api-key`。流程文件和接口响应不会包含密钥。

一个适合放进连线描述框的原文是：

```text
点提交以后去审核，审核通过再进详情，失败要留在当前页面提示原因。
```

整理效果示例（非本次实测输出）：

```text
点击提交后进入审核页；审核通过后进入详情页；失败时停留在当前页面并提示原因。“失败”指哪一环节仍需用户确认。
```

这项能力的定位是整理已有需求，最终业务事实仍由使用者确认。

![AI 接口设置](images/ai-settings.png)

图 4：AI 接口设置。支持提供 `/chat/completions` 和相应消息响应格式的 OpenAI 兼容服务，也可以填写本地 Ollama、LM Studio 或自定义接口；不等于支持任意厂商的原生 API 格式。截图中的密钥输入框为空，真实密钥只保存在本机 `.auth/ai-api-key`。使用时填写已在对应服务中可用的模型名称。

## 七、如何检查字体、布局与页面还原度

### 1. 获取后先检查原图和当前素材

普通 `design_read_page` 会返回所选原图的健康检查状态。要检查当前页全部已发现素材，调用：

```json
{
  "url": "<准确的设计页面链接>",
  "pageId": "<目录返回的真实页面 ID>"
}
```

以上为 `design_validate_extraction` 的参数。它逐项下载当前素材，检查图片解码和下载结果，隐藏备用内容单列。任一下载失败会保留诊断明细并报错，不能把报告中的部分成功当成验收通过。

“接近纯色”或“透明比例高”只能作为疑点：一张合法的背景图本来就可能很简单，不能因此宣布平台提取错误。工具只能检查已发现的资源，不凭这一项证明整份设计素材绝无遗漏。

### 2. 先取得样式依据，再写布局

调用 `design_get_implementation_guide({url: "准确页面链接"})`，查看节点的字体、字号、字重、行高、字距、尺寸、布局和间距。只有明确提供的值才能用于逐项检查；混合字体继续查看完整节点中的文字分段。

实现时建立清晰对应，例如下面只是写法示例，节点 ID、资源名和样式值都要替换为真实设计数据：

```html
<article class="benefit-card" data-design-node-id="123:456">
  <h2 class="benefit-card__title">会员权益</h2>
  <p class="benefit-card__description">查看当前可使用的服务</p>
</article>
```

```css
/* design-node: 123:456; role: 权益卡片; layout: 文档流与纵向 Flex */
.benefit-card {
  display: flex;
  flex-direction: column;
  gap: var(--benefit-card-gap);
  padding: var(--benefit-card-padding);
  border-radius: var(--benefit-card-radius);
  background-color: var(--benefit-card-base);
  background-image: url("/assets/benefit-card-original.png");
  background-size: cover; /* 仅适用于设计确为 FILL 的情况 */
}
```

变量必须根据设计和项目规范定义，示例不会生成实际资源文件。每个组件保留明确类名与样式块，减少逐层包装、深层选择器和反复覆盖。工具会提示过深 DOM、疑似无用包装及缺少样式备注；这是供复核的诊断，不会擅自改写源码。

### 3. 用原图对比本地实现

对浏览器预览页面，调用 `design_compare_implementation`：

```json
{
  "designUrl": "<准确画板或设计页面链接>",
  "implementationUrl": "http://localhost:5173",
  "viewport": { "width": 375, "height": 811 }
}
```

尺寸按实际设计设备填写。支持的节点有准确 `data-design-node-id` 时，工具可以读取对应设计值；否则应通过 `expectedElements` 显式传入节点、选择器和真实样式值。蓝湖和摹客没有提供结构化节点的场景，需要结合元素标注建立显式映射，不能只凭坐标猜字体或背景归属。

实现侧等待字体和图片加载，关闭动画，以 DPR=1 截图。Chromium 返回 CSS 声明和实际渲染字体，因此写了正确 `font-family` 却回退到其他字体的情况也能被发现。图片、CSS 背景和伪元素背景会实际请求，404、空文件、错误 MIME 等进入资源错误列表。

默认通过条件同时包括：

| 检查项 | 默认要求 |
| --- | --- |
| 像素相似度 | ≥95%，单像素容差 16/255 |
| SSIM | ≥0.95，采用 8×8 分块计算 |
| 局部差异 | 任意 32×32 区域的变化比例 ≤15% |
| 图片尺寸 | 一致；不自动拉伸、缩小或移动来提高分数 |
| 资源及已映射样式 | 不能有当前检查范围内的关键错误 |

结果分为 `passed`、`failed` 和 `needs-review`。达到全局 95% 后，局部细节出错仍可能失败；没有完整样式对应或存在未验证项时会待复核。95% 是有明确定义的图像检查门槛，不是承诺所有页面自动达到 95% 的开发完成率。

报告输出参考原图、实现截图、差异热图、50% 叠加图、并排图和 HTML/JSON。原图字节完整保留，派生对比图另存；报告记录来源、SHA-256、视口、阈值以及 CSS 来源、行号和备注。单次分析最多 400 万像素，大页面应按真实模块导出并检查，不自动缩图。发现实现页直接使用参考整页原图时会报错，不能靠贴整张图取得通过。

![字体和背景故障的浏览器对比样例](images/visual-fidelity-font-background.png)

图 5：左侧为本机测试基线，右侧故意改错标题字体、字号和卡片背景，并制造伪元素背景链接 404。实际生产 stdio 调用识别了这些问题，相似度为 78.68%。这是专用测试界面，不是客户业务页面。

### 4. 卡片有背景图时，优先使用原图

最新背景增强针对一个常见问题：设计卡片含纹理、光影或多层背景，AI 却只取一个近似颜色，导致整体看着接近、细节明显不对。

当结构化节点包含启用的图片填充，或卡片底层存在满幅图片子图层时，实现指南会明确返回“图片优先”，并保留节点 ID、填充索引、原始图片标识、缩放方式和透明度。纯色只作为设计中的真实底色，不能用渐变或近似色替代原素材。层序和裁剪仍以完整原始节点为依据。

隐藏备用图不会强制显示，小头像和角标也不会被当成卡片背景。没有结构化图层和图片来源证据时保持未知，不根据名字或预览颜色编造素材。

对已映射卡片，比较工具会下载原背景素材，再与该卡片实际使用的实现资源核对 SHA-256：

| 情况 | 处理 |
| --- | --- |
| 只写纯色或渐变 | `BACKGROUND_IMAGE_MISSING` |
| 使用了其他图片 | `BACKGROUND_IMAGE_MISMATCH` |
| 来源下载失败或格式异常 | 明确资源错误，不能通过 |
| 有图，但缺少原素材来源证据 | `BACKGROUND_IMAGE_UNVERIFIED`，待复核 |

![卡片背景被纯色替代时的对比](images/card-background-missing.png)

图 6：左侧是测试基线，右侧用纯色代替原背景，相似度为 85.32%，同时报缺少背景图片。即使卡片内还有小图标，也不能满足背景要求。

![恢复原背景素材后的对比](images/card-background-original.png)

图 7：同一视口使用正确素材后，本机样例达到 100%、SSIM=1，背景原素材检查通过。两图来自声明的测试 UI；其中的 SVG 仅是测试输入，不会用于替代任何平台原图。该增强在 `81701cf`，尚未合并 master，本次未完成外部平台的新一轮实测。

### 5. 小程序怎么检查

目前可以使用已下载的设计原图与微信开发者工具中的实现截图：

```json
{
  "referencePath": "D:/ui-check/design-original.png",
  "implementationPath": "D:/ui-check/miniprogram-implementation.png"
}
```

以上为 `design_compare_implementation` 参数，两侧图片尺寸必须一致。它可以定位像素差异，但没有接入微信开发者工具的 DOM、实际字体和 WXML/WXSS 检查，状态保持 `needs-review`。不能凭一张截图声称字体文件、背景链接和真机效果都通过了。

### 6. Jev 模型做了什么

本次实际接入的是 OpenCV.js/WASM 与 Sharp。调研了 [Vision-Jev](https://github.com/LMDHQ-0420/Vision-Jev)、[OneJev](https://github.com/OmniJev/OneJev) 和 [jev-ui-test](https://github.com/buer2233/jev-ui-test)，尚未安装模型或下载权重，也没有把图片发送到这些模型。后续如增加语义判断，应与确定性的资源、字体和像素检查分别记录结果，不能用一个模型分数覆盖其他错误。

## 八、实际结果、速度和 Figma 当前问题

项目的验收标准与提取标准一致：只认页面或节点自身的原图/官方导出图，逐张实际下载并校验，禁止用截图、封面、其他节点图片、生成图或空白占位补齐。

以下列出已有的真实验收记录与当前未通过项。蓝湖、摹客本次没有重新进行全量联测：

| 平台 | 验证结果 | 范围与限制 |
| --- | --- | --- |
| 蓝湖 | 91/91 页面原图提取和下载校验通过 | 3 个原图节点、2 条连线、截图调用 0；整轮复用 1 个浏览器、1 个上下文和 1 个标签页 |
| Mockplus（摹客） | 100/100 张页面原图逐页下载和校验通过 | 缩略图连线和流程上下文通过，截图调用 0 |
| Figma 插件 | 全文件原图未通过，整体仍不达标 | 真实目录 19 个画板，18/19 原图下载校验通过；隐藏画板导出被拒绝。已完成两个可见原图节点的连线与上下文，但不能代替全量通过 |

这里的 91/91 和 100/100 衡量页面原图的提取及下载校验，不是生成代码后的 UI 还原率，也不是耗时基准。不同时间的配图会话与项目页面数可能不同，应以对应验收报告为准。

实现中用于减少重复等待的措施包括：

第一，页面数量多时，可以批量下载并保持左侧顺序，减少 AI 反复打开页面的时间。相同缩略图 URL 的进行中请求会合并，一批页面最多同时下载 4 张。

第二，校验失败的响应不会进入缓存。出现缺图时，工具会明确返回 `THUMBNAIL_UNAVAILABLE` 或 `DOWNLOAD_FAILED`，流程文件不会被改写成不完整状态。并发下载、复用会话和批量检查可以减少重复工作，实际总耗时仍受平台网络、资源数量和 AI 客户端调用方式影响。

第三，还原完成后先检查当前模块，按差异区域定位字体、背景和资源问题，再修正并复测。原素材来源、节点与 CSS 对应清楚时，AI 不必每次重新打开全套页面。这里没有自动修改代码或保证总耗时的功能，AI 客户端的调用策略也会影响速度。

本次视觉检查的实际证据如下，均为声明的本机测试页面：

| 场景 | 结果 |
| --- | --- |
| 字体、背景、资源链接故障样例 | 78.68%，failed；修正后 100%、SSIM=1，passed |
| 卡片纯色替代背景 | 85.32%，failed；缺少背景图片 |
| 卡片用错 SVG | 85.32%，failed；原素材 SHA-256 不匹配 |
| 卡片恢复正确素材 | 100%、SSIM=1，passed |
| 背景来源 404 / 非图片 MIME | 本机真实浏览器与注入来源适配器的回归中明确失败 |

卡片增强分支回归 169 项通过，3 项外部 live 测试未启用，构建和生产 stdio 样例通过。主目录已合并的基础视觉功能也完成生产 stdio 复测。样例的 100% 不代表外部业务页面的字体、素材和布局已全部达到 95%。

Figma 的后续方案已经从重复请求被拒绝的网页接口，转为通过本地插件调用官方 Plugin API 读取图层和导出素材。实现参考了 [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp) 的本地命令关联与导出方式，来源见仓库 `THIRD_PARTY_NOTICES.md`。默认插件通道不会自动回退到此前失败的网页或 REST 通道。

真实分类验证保留了目标页全部 179 个图层，其中 35 层记录隐藏原因；86 项资源分为 69 项当前素材和 17 项隐藏备用内容。69 项当前素材逐张下载并核对 SHA-256，隐藏内容完整保留，不靠删除隐藏项来提高通过率。全文件 19 个画板中隐藏画板仍无法按原有规则导出，所以全量原图验收仍失败；已有方案和局部证据不等于任务全部完成，也不会为了通过而修改设计可见性。

想验证该通道，可在构建后运行 `npm run figma:plugin-setup -- "准确的 Figma 文件链接"`，将输出的 manifest 导入 Figma 桌面版并运行 Design Context Bridge，保持窗口打开。项目还提供通过社区 Scripter 启动的网页入口，但本文不将它计为已在目标文件验证的通道。插件连接、字体上下文、单页导出和全量导出是不同的检查项，应分别看报告。

本机证据位置分别见项目中的 `docs/visual-fidelity-acceptance.md`、`docs/card-background-images-acceptance.md` 和 `docs/figma-plugin-acceptance.md`；背景文档随功能分支提供。这些文档记录对应日志和报告路径，运行报告与私有设计图片不会随文章上传。

## 九、测试和启动

```powershell
npx vitest run --maxWorkers=2 --minWorkers=1
npm run build
git diff --check
npm start
```

需要进行蓝湖真实 smoke test 时，先完成登录，再设置页面 URL：

```powershell
$env:LANHU_LIVE_TEST = "1"
$env:LANHU_TEST_PAGE_URL = "<包含至少两个可访问页面的真实蓝湖项目链接>"
$env:LANHU_STORAGE_STATE = Join-Path (Get-Location).Path '.auth/storage-state.json'
npm test -- --run tests/live.test.ts
```

默认单元测试不访问真实设计平台。上述 smoke test 只检查一条基本流程链路，不能替代全量验收；测试后可清除当前终端的 `LANHU_LIVE_TEST`，避免后续 `npm test` 再次联网。真实联测应记录平台、页面数量、原图下载校验、截图调用数和浏览器复用情况，不能只看工具返回了一个非空列表。

复跑本机视觉样例：

```powershell
node scripts/verify-visual-fidelity.mjs
# 以下命令需检出包含 81701cf 的背景增强版本
node scripts/verify-card-background.mjs
```

脚本会启动测试 HTTP 服务，通过生产 stdio MCP 比较故障和正确样例，输出报告路径。报告保存在 `.lanhu/acceptance/` 和 `.lanhu/visual-reports/`，可打开 `index.html` 查看并排图、热图和错误明细。常驻启动器在构建后等待当前请求结束再加载新 worker；这不等于更新 Figma 已加载的插件，插件代码变更仍需重新运行插件。

## 十、适合哪些使用场景

这个 MCP 特别适合以下工作：

1. **AI 根据设计稿生成前端页面**：先拿到页面结构、字体、间距和真实图片，再开始写代码。
2. **设计到开发的交接**：把左侧页面选择、跳转条件和模块说明保存成流程文件。
3. **多页面业务梳理**：用缩略图连线表达登录、列表、详情、审核等页面之间的逻辑。
4. **组件还原和回归**：读取指定图层的真实标注值，对比实际字体、间距、图片叠放及背景来源，按局部差异复测。
5. **需求文字整理**：在流程编辑器中用选定的 AI 接口优化说明，避免把口语描述直接交给开发。

项目地址：[https://github.com/Falling502/design-context-mcp](https://github.com/Falling502/design-context-mcp)

欢迎根据自己的 MCP 客户端、AI 接口和设计平台权限提交 Issue 或 PR。

---

**建议 CSDN 标签：** `MCP`、`AI编程`、`蓝湖`、`Figma`、`Mockplus`、`OpenCV`、`设计还原`、`前端开发`
