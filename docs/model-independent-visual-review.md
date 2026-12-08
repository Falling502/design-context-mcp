# 固定视觉评审，比较不同生成模型

## 目标和边界

设计平台提供同一份页面输入，生成代码仍可由不同 AI 客户端/模型完成；MCP 用同一套 OpenCV、结构化样式/资源检查，并可选择一个固定的视觉评审模型，帮助发现不同模型漏掉的可见细节。

这是“统一验收和修复反馈”，不保证不同生成模型写出相同 DOM/CSS，也不在 MCP 内生成/改写项目代码。若要求代码完全一致，必须把生成也固定到同一个模型、版本、提示词和生成参数。

视觉模型只看原图和实现截图构成的标注并排图，描述可见差异，不读取 DOM、WXML/WXSS 或字体文件。并排图顶部标注左侧为设计原图、右侧为实现截图，并附上 OpenCV 检出的变化区域。原图和实现图仍以原始字节分别计算 SHA-256 和像素差异，合成图不替代任何原始来源。视觉模型只能增加 `needs-review`，不能清除 `failed`、覆盖硬性错误或单独宣布通过。

## 统一输入和评审合同

新增 `design_prepare_page`：

```json
{
  "url": "<准确页面链接>",
  "pageId": "<平台返回的页面 ID；Figma 与链接 node-id 一致>",
  "target": "wechat-miniprogram"
}
```

`target` 可选 `web`、`wechat-miniprogram`、`uniapp`。资料包一次读取所选原图、全部原始节点和已发现的当前素材，所有当前素材实际下载成功后才发布。原图、完整节点和每项资源记录 SHA-256，隐藏备用内容及原因保留。小程序包明确 WXML/WXSS、px/rpx 换算依据和原生限制，网页包使用语义元素与 Flex/Grid；不会把设计坐标逐层转换成定位。

工具返回 `packageId`、绝对 `manifestPath`、`instructionsPath`、`originalPath`、`nodePath`。同一平台页面、目标平台、图层和素材内容不变时 packageId 一致；切换目标平台或资源版本后 ID 改变。大原图只给完整本地文件路径，不为塞入消息而缩图。

各生成模型先读取同一份 `implementation-contract.md` 和 `page-package.json`，再查看同一原图。对比时直接传 `pagePackagePath`，从已校验的资料包读图层和素材，不会因为下一次平台请求变了而混用版本。比较器核对全部本地文件与合同散列，文件被替换、节点内容变动或素材丢失都会停止；旧的私有资料包不作为新的平台实时提取证据。缺少结构化样式的平台保留未知项，仍需蓝湖元素标注或显式映射，资料包不会虚构其字体和布局。

```json
{
  "pagePackagePath": "<design_prepare_page 返回的绝对 manifestPath>",
  "implementationUrl": "http://localhost:5173",
  "viewport": { "width": 375, "height": 811 },
  "useVisionJudge": true
}
```

`designUrl`、`referencePath` 和 `pagePackagePath` 三者选一个。报告中的 `pagePackage.packageId`、原图/实现图 SHA、平台和页面 ID 帮助核对不同生成模型是否实际比较了同一份设计。仅用页面截图的场景仍不宣称检查了小程序字体文件与原生样式。

各平台使用 `design_*` 提供页面 ID、平台页面自身原图、页面资源和结构化上下文；不能用浏览器截图或项目封面充当设计原图。统一比较的两张图片是：

1. 设计平台对应该页面或节点的原图/官方导出图，保留输入字节并记录 SHA-256；
2. 当前生成模型实现页面在相同视口下的真实浏览器截图，或明确本地实现截图。

固定视觉评审器收到相同顺序和相同提示：图 A 为设计原图，图 B 为实现页。它返回固定 JSON：summary 和最多 6 项 findings，每项包含类别、级别、区域描述和可见差异。模型不得猜真实字体、CSS 数值或不可见业务逻辑。

不同生成模型使用相同页面原图、相同视口、相同目标平台/小程序约束和相同 `expectedElements` 节点映射，再查看同一份 MCP 比较报告。如此便于把“生成差异”与“设计输入不同”分开。

## 本机 Ollama 配置

视觉评审默认关闭。只有明确启用后才会将两张图发送到已配置的评审接口。可用本机 Ollama 做本地验证，不上传平台设计图：

```dotenv
LANHU_VISUAL_JUDGE_ENABLED=true
LANHU_VISUAL_JUDGE_API_STYLE=ollama
LANHU_VISUAL_JUDGE_BASE_URL=http://127.0.0.1:11434
LANHU_VISUAL_JUDGE_MODEL=llava:7b
LANHU_VISUAL_JUDGE_TIMEOUT_MS=180000
```

保存到项目 `.env` 并重新加载 MCP。LLaVA 7B 是当前机器已安装的可视图模型；Qwen3 8B 用于文本/工具调用，不支持视觉；Nomic Embed Text 是嵌入模型，不能评页面。本机模型列表不包含 Vision-Jev。Vision-Jev 调研显示它偏视觉代理/决策评分，不能把它的通用分数直接当作像素还原率。

本机 LLaVA 7B 的真实测试没有达到可靠评审标准：它能看到卡片背景存在差异，但会把左右内容说反，或只返回“字体/颜色不同”而不给具体差异。Ollama JSON Schema 能限制返回结构，不能修正模型的视觉理解错误。MCP 会拒绝没有具体可见内容的笼统 findings，并将本次模型判断置为 `invalid-response`；它只能提供待核对线索，不能作 95% 门槛裁判。本功能保留这项限制，不把一次模型调用包装成准确验收。

本次另从 Ollama 官方库安装了 Apache-2.0 的 `qwen2.5vl:3b`（约 3.2 GB），保留原有模型。首轮真实 stdio 已识别原图有装饰而实现缺失，但颜色和间距描述仍存在不准确，未据此把它认证为准确的生产视觉裁判。可将 `LANHU_VISUAL_JUDGE_MODEL` 改为此模型继续复核；API 形式和验收规则相同。

校准时把同一张原图作为两侧输入，Qwen2.5-VL 3B 仍曾编造背景色和阴影差异，记录在 `.lanhu/acceptance/local-visual-judge-2026-12-05T04-55-01-056Z/report.json`。现比较器对输入字节完全相同的图像返回 `visualJudge.status: not-needed`，明确跳过模型，并保留“只证明输入相同，不证明实际实现”的说明。这是确定性保护，并非模型已通过校准。

当前 `.env.example` 配置仅供验证连接和报告流程。用于生产视觉评审前，应配置经过基准测试的视觉模型接口；OpenAI 兼容模式可通过 `LANHU_VISUAL_JUDGE_API_STYLE=openai-compatible` 接入。原图发送到配置地址前需确认服务由谁托管、是否会留存图片。

若评审服务需要密钥，放到忽略的本机文件并设置 `LANHU_VISUAL_JUDGE_API_KEY_FILE`；或用 `LANHU_VISUAL_JUDGE_API_KEY` 环境变量。设置接口的选择意味着该评审服务会收到设计原图和实现截图。对远程服务，需确认其数据处理策略；不希望上传就使用环回地址的本机服务。视觉评审请求使用固定温度 0；兼容服务可能忽略该参数或自行更新模型，因此报告仍记录服务返回的 model。

可对单次 `design_compare_implementation` 调用传 `useVisionJudge: true`，或在本机启用后默认运行；传 `false` 可跳过。模型不可达、响应 JSON 无效或模型返回待检查差异，报告标记 `needs-review`，确定性失败仍保持 `failed`。

## 对比和验收

```json
{
  "designUrl": "<准确的设计页面或画板链接>",
  "implementationUrl": "http://localhost:5173",
  "viewport": { "width": 375, "height": 811 },
  "useVisionJudge": true,
  "expectedElements": [
    { "nodeId": "<真实设计节点 ID>", "selector": "<实现页面对应选择器>", "fontSize": 24 }
  ]
}
```

报告分开记录 `visualJudge`、OpenCV 图像分数、结构化样式结果、字体、图片下载和散列。各模型用同一验收规则。AI judge 是辅助意见，只有模型无意见不代表 UI 正确；图片资源失败或模型意见与真实样式数据冲突时，以可复现的原图/样式/下载证据修正。

建议用 3 类固定基准页面比较各生成模型：字体密集的表单页、含多张叠层图的卡片页、复杂布局和长内容页。每页固定同一设计输入、目标平台和 viewport；按模块实现并调用比较器。记录模型与服务版本、客户端、设计原图 SHA、视口、像素相似度、SSIM、局部差异、实际字体、原图资源核对、评审 findings 和开发耗时。至少重复一次同模型样例，了解模型自身生成波动。当前项目没有对本机模型完成业务页 A/B 基准，测试夹具不作为真实页面还原证据。

## 本机端到端验证

```powershell
npm run build
$env:LANHU_VISUAL_JUDGE_MODEL = "llava:7b"
$env:LANHU_VISUAL_JUDGE_API_STYLE = "ollama"
$env:LANHU_VISUAL_JUDGE_BASE_URL = "http://127.0.0.1:11434"
$env:LANHU_VISUAL_JUDGE_TIMEOUT_MS = "180000"
node scripts/verify-local-visual-judge.mjs
```

该命令使用本机合成页面，通过真实生产 stdio MCP 和本机 Ollama 验证标注并排图能交给视觉模型并返回结构化结果，保留 JSON/日志。它只验收接口连通性，不证明模型判断准确；本机 LLaVA 的方向反转和臆造结果已作为失败边界记录。它不打开蓝湖/Figma/摹客，不访问远程服务，不用合成页面声称真实 UI 还原达标。

2026-12-05 本机 Windows x64、Ollama 0.40.21、`llava:7b` 真实生产 stdio 结果：端到端本机评审器传输成功，OpenCV 对故障页面判为 80.17% 并失败，但 LLaVA 只返回泛化/重复 findings，已由质量门识别为 `invalid-response`，报告整体仍为 `failed`。产物 `.lanhu/acceptance/local-visual-judge-2026-12-05T04-34-30-195Z/report.json`。Qwen2.5-VL 初轮报告 `.lanhu/acceptance/local-visual-judge-2026-12-05T04-49-17-993Z/report.json`，`completed` 仅指结构化调用完成，语义判断仍须核对。验证详情及运行命令见 `.lanhu/acceptance/visual-judge-2026-12-05/`。

因此当前证据只证明跨平台统一报告字段、可配置调用视觉服务、并且低质量评审不会伪装通过；**本机 `llava:7b` 的视觉判断不达标，不能把它作为生产验收模型**。下一步应选择另一个视觉模型或 OpenAI 兼容视觉服务，用固定基准页核验方向、背景、文字和裁切判断后，才可将它设为团队固定评审器。本地 LLaVA 可保持关闭。`accepted` 只代表真实 stdio/Ollama 请求成功且确定性比较仍正确报错；不代表模型判断准确。

## 最终交付范围

分支 `feature/cross-model-visual-judge`，继承尚未合并的卡片原图增强，未更新本地 master 或远程 main。视觉服务默认关闭，未修改 `.env`、凭据或用户日常 MCP 配置。

已通过：182 项测试、构建、`git diff --check`；资料包原图字节、完整隐藏图层、目标规则、重复准备时 packageId 稳定；原图/节点/素材替换后拒绝比较；任一当前素材下载失败不发布部分包；注册 MCP 工具准备并读取同一资料包；真实本机浏览器、生产 stdio 与 Ollama 连接，模型意见不覆盖确定性失败。

最终 Qwen2.5-VL stdio 证据 `.lanhu/acceptance/local-visual-judge-2026-12-05T05-00-00-923Z/report.json`：故障图 OpenCV 80.17% 并失败，视觉模型返回背景/装饰差异建议，其中背景颜色描述不准确；相同输入比较为 100%，模型 `not-needed`，无伪造 findings。报告记录固定 promptVersion、配置模型、服务返回模型以及评审图/原图/实现图的 SHA-256。构建标识 `0d410488-9b33-452d-9b7c-9dc48f7b4071`。

状态 B：本地代码、协议、浏览器与模型接口通过；本机 LLaVA/Qwen 3B 的语义准确性没有达标。未验证：重新登录蓝湖/Figma/摹客的当前实时素材、不同生成模型的真实业务页 A/B、所有小程序原生字体和真机结果；不将测试夹具当作平台验收或 95% 还原证据。

按已有“新分支验证后询问是否合并”的约定保留分支，未合并、未推送。回滚可继续使用原 master；如之后合并，可关闭 `LANHU_VISUAL_JUDGE_ENABLED` 或撤回本分支功能提交并重新构建，保留原素材、流程与资料包。模型若需更换，接入协议已提供 OpenAI 兼容及 Ollama 两种选择；必须先校准，不把换模型直接写成验收通过。

## 用户提供字体后的复测（2026-12-08）

通过重新连接的真实 Figma 插件，再次读取单页809:777及124个完整图层；34项当前素材实际下载验证，11项隐藏备用保留，部署的14项原图/图标重新下载并逐项核对SHA-256，无平台截图或替代素材。此次新packageId为`6a24f1b1855c6874477a32108a90c6815447d2fe33311e1db4d1055582bac045`，不可将旧包原图当作本次实时导出。

用户本机提供的HanYiQiHei-S压缩包有15种字形，本页使用45S/55S/70S。原OTF被Chromium的CFF/OTS解析拒绝，先保留这次失败记录，再以FontTools重新编码为WOFF2；三个文件各28969个字形，转换前后完整轮廓、hmtx横向度量、cmap字符映射SHA-256一致，原始字节保留，不改名伪装其他字体。网页实际下载的WOFF2也核对MIME、文件头和SHA，浏览器CDP确认八个文字节点使用真实自定义HYQiHei字形。字体、页面图及测试产物都只保留在本机忽略目录，不发布用户字体。

Figma返回“HYQiHei + 70S”，而Chromium实际字体族为“HYQiHei-70S”；检查器现在只在设计记录了**准确styleName**时接受该精确别名，错误字形、任意后缀和混入的回退字符仍失败。默认不对字体族进行前缀/模糊匹配。`expectedElements.fontStyleName`可明确传入设计字形名。同时修复静态CSS检查连续注释时，较远的用途备注遮蔽最近角色备注造成的装饰定位误报；模板明确的内容角色仍不能被装饰备注覆盖。

单纯加载字体后像素相似度89.84%，说明加载成功不等于还原通过。进一步核对该字体hhea916/-301与OS/2 typographic850/-150的差异，按字体现有度量设置CSS ascent/descent，保持正文文档流并修正基线偏移。最终像素相似度92.65810%、SSIM0.939690、最大局部变化33.59%，仍未通过95%/0.95/15%门槛。九处原字体族不符减少到一处：导航标题仍缺PingFang SC Semibold，压缩包未包含该字体，不擅自替换。剩余文字渲染和背景细节尚未全部对齐，不能把其全部归因于PingFang缺失或以字体族匹配代替视觉验收。样例源码静态规则通过；无不同生成模型A/B、小程序真机或Figma全量页面结论。

原始请求、OTF失败、转换校验、浏览器字体、每项资源及分阶段比较证据保存在`.lanhu/acceptance/figma-fonts-2026-12-08/`，最终报告由`result-summary.json`及`comparison-final.json`定位。测试预览`http://127.0.0.1:60612/`，最终并排/热图报告`.lanhu/visual-reports/87acca7f-120f-4522-b1d2-b304dbbe7eec/index.html`。本次关闭已知误报的辅助视觉模型，保留OpenCV与结构化字体/资源/源码检查的实际结果，未改阈值。

修复后完整回归199项通过、3项外部实时测试跳过，构建与diff检查通过。本节的真实插件读取独立于默认跳过的实时测试；不能用回归通过代替UI95%通过。继续保留功能分支，未合并或推送，字体及私有设计产物不入库。

## 后续真实单页实测

用户另提供的真实 Figma 文件已连接现有插件，单页完整124层、34项当前素材（含原图）实际下载校验，11项隐藏备用内容保留。实测发现遮罩定义单独导出失败：修复素材分类，以 `assetExclusions` 记录 `mask-definition` 及所属节点，原始遮罩路径和填充保持不变，不修改设计可见性。

实际网页使用同一原图合同、真实文本、官方节点背景和矢量资源，14项部署资源逐个下载并与原始素材 SHA-256 一致。像素相似度90.03%、SSIM0.84186，局部最大变化48.44%，未达到现有门槛；9处实际字体不符（设计字体未在本机安装）。背景和原图未替换，页面原图没有作为实现资源。此结果不能写成95%通过或多模型能力已统一。固定Qwen2.5-VL 3B对真实页面的背景意见仍有误报，不能充当可靠裁判。

单页资料、HTML/CSS、来源/散列检查和原图/实现图差异报告保存在本机忽略目录 `.lanhu/acceptance/figma-page-809-848-2026-12-05/`，不提交私有设计图。工具分类修复后183项回归及构建通过；首轮有一项浏览器清理Hook超时，保留失败日志，停止模型推理后串行完整回归通过。该单页结果不代替Figma全量图片验收或小程序真机验证。下一步需要合法原字体后重新比较，并继续修正剩余实际差异；本轮不合并分支。
