# 固定视觉评审，比较不同生成模型

## 目标和边界

设计平台提供同一份页面输入，生成代码仍可由不同 AI 客户端/模型完成；MCP 用同一套 OpenCV、结构化样式/资源检查，并可选择一个固定的视觉评审模型，帮助发现不同模型漏掉的可见细节。

这是“统一验收和修复反馈”，不保证不同生成模型写出相同 DOM/CSS，也不在 MCP 内生成/改写项目代码。若要求代码完全一致，必须把生成也固定到同一个模型、版本、提示词和生成参数。

视觉模型只看原图和实现截图构成的标注并排图，描述可见差异，不读取 DOM、WXML/WXSS 或字体文件。并排图顶部标注左侧为设计原图、右侧为实现截图，并附上 OpenCV 检出的变化区域。原图和实现图仍以原始字节分别计算 SHA-256 和像素差异，合成图不替代任何原始来源。视觉模型只能增加 `needs-review`，不能清除 `failed`、覆盖硬性错误或单独宣布通过。

## 统一输入和评审合同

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

2026-12-05 本机 Windows x64、Ollama 0.40.21、`llava:7b` 真实生产 stdio 结果：176 项回归通过，3 项外部 live 测试按默认配置跳过；构建成功，`git diff --check` 通过。端到端本机评审器传输成功，OpenCV 对故障页面判为 80.17% 并失败，但 LLaVA 只返回泛化/重复 findings，已由质量门识别为 `invalid-response`，报告整体仍为 `failed`。产物 `.lanhu/acceptance/local-visual-judge-2026-12-05T04-34-30-195Z/report.json`。验证详情及运行命令见 `.lanhu/acceptance/visual-judge-2026-12-05/`。

因此当前证据只证明跨平台统一报告字段、可配置调用视觉服务、并且低质量评审不会伪装通过；**本机 `llava:7b` 的视觉判断不达标，不能把它作为生产验收模型**。下一步应选择另一个视觉模型或 OpenAI 兼容视觉服务，用固定基准页核验方向、背景、文字和裁切判断后，才可将它设为团队固定评审器。本地 LLaVA 可保持关闭。`accepted` 只代表真实 stdio/Ollama 请求成功且确定性比较仍正确报错；不代表模型判断准确。
