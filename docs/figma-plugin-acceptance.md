# Figma 本地插件桥接验收

此实现采用 southleft/figma-console-mcp 的本地 WebSocket 命令/响应关联及 Plugin API 导出方式，来源与修改见 THIRD_PARTY_NOTICES.md。网页版通过社区 Scripter 的文档化 `createWindow`/worker 接口运行同一个只读桥接，无需桌面版；真实网页版的插件权限、网络策略仍需用户目标文件联测。默认 `FIGMA_TRANSPORT=plugin`，不自动切换到 REST 或已停用的网页通道。

## 验收矩阵（测试前定义）

2026-11-24 新分类验收：完整 selectedNode 图层不修改/不裁剪；每层记录自身与祖先的 visible=false 原因；assets 只包含当前使用素材，hiddenAssets 完整列出隐藏备用资源及原因；同图不同填充/父级隐藏准确区分；直接读取隐藏节点仍可取得完整上下文且不自动导出；可见页面原图必须下载校验；显式导出隐藏节点及带图的完整页面列表仍保持明确失败；大节点落盘保留全部图层和分类元信息。测试覆盖模拟 Plugin API 与真实生产 stdio，两类证据分开。

| 要求 | 本地证据 | 真实 Figma 证据 | 通过条件 |
| --- | --- | --- | --- |
| 桌面插件初始化不静默卡住 | 真实 Chromium iframe 的主线程消息中继测试（含 source 为 null、启动时序、错误会话消息）；受限 fileKey getter 测试 | Figma 桌面插件实际出现文件身份/连接状态 | 接收当前初始化会话的消息，不依赖 Figma 未保证的 event.source；初始化超时给出原因/重试入口，fileKey 不可读时允许明确确认链接 |
| 开发插件 manifest 本机地址合法 | 生成模板/安装包检查、自定义端口 localhost WebSocket 实际握手 | Figma 桌面端重新导入 | allowedDomains 为 none；本机端点仅在 devAllowedDomains，使用 localhost；UI 地址与允许项一致。桌面导入未验证时不得宣称通过 |
| 默认不调用 403 网页和 REST | 浏览器管理器路由测试 | 目标链接实测的 transport | 无浏览器/API 请求；插件返回实际文件 |
| 文件/节点/会话/版本准确 | 真 WebSocket/HTTP 协议测试、插件沙箱测试 | fileKey、node ID、revision 记录 | 错文件、错节点、断线旧资源、文件变化均明确失败 |
| 目录完整，分组与隐藏节点保留 | 分组、隐藏节点目录测试 | 与 Figma 左侧目录逐项核对 | 缺图不删除页面、不返回带图部分成功列表 |
| 单节点官方原图 | 插件调用断言 + 实际字节传输、签名/MIME/大小/SHA-256 | 实际 exportAsync 导出文件/散列 | PNG 原始 1x；不截图、不替换、不缩放、不改可见性 |
| 字体、布局及叠层完整 | 混合文字分段、零间距、父子关系沙箱测试 | 目标画板全量图层 JSON | 完整递归，混合字体保留，读取错误显式标明 |
| 独立图标和图片填充 | SVG 与 getImageByHash/getBytesAsync 测试 | 目标页真实 SVG/填充文件 | 原始字节可下载且确属该节点 |
| 连线保存失败不破坏文件 | 统一工具回归：任一缺图时文件不变 | 全部节点原图校验的真实流程 | 所有节点校验成功才保存 |
| 常驻服务/热更新 | 两个独立客户端共用服务、断线无重放 | 插件维持连接时 MCP 重连/重载 | 同一服务 PID、同一插件会话；不反复开浏览器 |
| 嵌套实例节点重复读取 | 异步 ID 查找失败的回归、设计变化清除节点引用 | 实际嵌套 VECTOR 节点读取耗时和原图导出 | 复用目录/完整图层读取时发现的真实节点对象；不替换 ID 或重建图形；变化后旧引用失效 |
| 原生中继心跳 | 禁止自动 control pong 的真实 WebSocket 回归、Chromium UI PONG 测试 | status 的 control/applicationPongs 与 recentDisconnects | 有效数据和应用心跳均证明连接存活，保留最近断线代码和心跳状态，不记录配对密钥 |
| 状态检查不触发插件重载 | 对全部 5 个安装文件比较重复准备前后的 mtime，损坏 manifest 仍可修复 | 状态工具后连续逐页导出且插件会话保持 | 文件内容未变时不写入，避免开发插件监听文件变化时重新载入；仅真正更新模板时才改安装文件 |
| 不泄露本机配对信息 | status 输出与安装目录检查 | 用户自行导入本机插件 | 配对密钥仅在本机私有配置与忽略的生成目录 |

本地模拟/构建通过只证明代码和协议边界，不能标记真实 Figma 全量验收完成。真实验证需在目标文件运行生成的网页脚本或桌面插件。模拟 Scripter 窗口环境不是已发布 Scripter 的浏览器实测。

## 运行与验证

插件源模板位于 `figma-plugin/design-context/`，与主工作树原有的其他开发插件模板分开；生成安装目录仍为 `.lanhu/figma-plugin/`，已导入 manifest 路径不变。`npm run figma:plugin-setup` 是本通道的明确初始化入口，兼容已有的 `figma:setup` 命名。显式 `FIGMA_TRANSPORT=plugin` 用于选择此通道；`figmaTransportConfigured` 记录是否明确指定，便于与本机其他通道配置共存。

1. `npm install`、`npm run build`、`npm run figma:setup -- "目标 Figma 链接"`。也可调用 MCP 的 `design_figma_bridge_status({url})`。
2. **网页版**：打开输出的 `web.setupPath`，点击复制完整脚本。在目标文件运行社区 [Scripter](https://www.figma.com/community/plugin/757836922707087381/scripter)，新建脚本、粘贴、运行。弹出的桥接窗口确认当前文件链接；浏览器提示本地网络访问时允许。**桌面版可选入口**：导入 `manifestPath` 并运行 **Design Context Bridge**。
3. 脚本/插件保持打开。若 Figma 不提供 fileKey，在桥接窗口确认当前文件链接；结果标注 `identitySource: user-confirmed`。Scripter 脚本没有调用 `figma.showUI` 或覆盖 Scripter 自身消息处理；关闭脚本窗口停止连接，断线重连不会重放先前命令。
4. 用 `design_list_pages(includeThumbnails: false)` 检查真实目录；`design_read_page` 读取准确画板的完整图层和资源；`design_export_page` 单独下载所选画板。`design_list_pages(includeThumbnails: true)` 才执行全量原图校验，任一隐藏/缺图失败会明确报错。
5. SVG 图标和原始图片填充由 `design_read_page` / `design_list_assets` 返回的 `figma-plugin:` 内部资源标识交给 `design_download_asset`；它们不是公开网页 URL，必须经过已配对本机插件读取。
6. 使用真实页面建立流程、读取上下文，记录全部节点 SHA-256。文件内容变化后旧资源标识会失败，需要重新读取页面。

桥接只监听本机环回地址 `127.0.0.1` 和 `::1`（可用时），不绑定外部网卡。插件通过 `ws://localhost:<port>` 连接，manifest 的 `allowedDomains` 为 `["none"]`，仅 `devAllowedDomains` 允许该开发地址，符合 [Figma manifest 文档](https://developers.figma.com/docs/plugins/manifest/) 的本地开发配置。两个环回地址共享同一个服务和配对认证，避免 Windows 将 localhost 优先解析为 IPv6 导致连接失败。可跨 MCP 进程共用；worker 热更新不会终止服务。只有读取与官方导出命令，没有任意 JavaScript 执行或设计修改接口。原始模板在 `figma-plugin/`，已配对文件在 `.lanhu/figma-plugin/`，不要把生成文件分享或提交。

## 当前结果

状态 B：2026-11-24 本地 147 项测试通过，3 项 live 测试未启用，构建和 diff 检查通过。用户截图已证实桌面插件导入并打开，启动修复后真实文件已连接；真实全量验收仍未完成。保留功能分支，不以编译/模拟成功作为合并验收。`scripts/verify-figma-plugin.mjs <URL>` 通过生产 stdio 入口检查真实连接、全量页面原图、图层上下文及原图流程；无连接时报告失败，不调用 REST/网页 fallback。

本次启动修复的本地证据在 `.lanhu/acceptance/plugin-startup-2026-11-24/`：RED 为旧 UI 的 3 项失败；GREEN 为 18 项连接/协议测试（其中 4 项使用真实 Chromium iframe 和模拟 Plugin API）。修复移除对 `event.source === parent` 的依赖，使用每次 UI 初始化的随机会话标识关联消息，重发首次身份请求，并在 3 秒无响应时显示错误/重试入口；受限 fileKey getter 改为明确确认当前文件链接。它们覆盖了可能导致静默等待的代码路径，尚不能断言其中某一条就是原生 Figma 卡住的唯一原因。

已在原路径重新生成安装文件。用户须关闭已运行的插件，再从 Development 重新运行，以加载新 code.js/ui.html；MCP worker 热更新无法替换 Figma 已加载的插件代码。若仍出现旧文案“正在连接本机 MCP…”且无初始化阶段变化，需移除旧的开发插件登记并从同一 manifest 重新导入。不重启其他 MCP 或浏览器。回滚可恢复先前提交的模板后重新运行 `npm run figma:setup`；不改设计文件、认证配置或现有流程。

后续真实证据：读取文件 `emgYTUUESf6YZRi5MqOJrS` 的 19 个画板；指定 `638:2082` 包含 179 个图层、13 个文字图层，混合文字段保留 PingFang SC/HYQiHei，属性读取错误为 0。生产 stdio 下载了该页官方 PNG（452647 字节，SHA-256 `b911bab51d58f99a6049edbd76912e24c284d3b9dc68ace90b92aad82a1549ff`），首次导出耗时约 49.8 秒，另一次导出字节散列一致。此原图已打开检查，不是浏览器截图。证据见 `.lanhu/acceptance/plugin-target-2026-11-24/`。

实际嵌套节点 `I638:2088;7:556;1:268` 的异步 ID 查询曾报 Figma 10 秒连接错误；改为复用读取时的真实对象后，目标节点读取耗时 18ms。继续导出时明确发现它的父级隐藏，仍按规则报错，没有隐藏过滤、改可见性或 SVG 替换。对应 RED/GREEN 回归证明引用在 documentchange 后清除。`instance-cache-live.json` 记录实际结果。

常驻连接增加应用层 PING/PONG 和最近 5 次断线诊断；这不是已证实的原生断线根因。新诊断显示前两次关闭代码为 1001，missedHeartbeat 为 false，不能归因于本机心跳主动终止。修改服务代码后仅重启确认属于此功能工作树的旧桥接 PID 42392，新 PID 为 31156；未重启其他 MCP。真实心跳计数和连续文件信息读取保存到启动验收目录的 `live-stability.json`。隐藏画板 `609:1575` 及隐藏图标仍是原图验收失败项，不视为通过。

随后确认并修复了独立的本地问题：`design_figma_bridge_status` 调用 preparePlugin 时每次覆盖全部安装文件，即使内容相同。RED 证实重复准备会改变全部 5 个文件的时间戳；修改为内容相同时跳过写入后 GREEN 通过。旧版本多次在状态调用后发生 1001 关闭；修改后通过同一生产 stdio 路径连续导出画板，不再在状态工具后中断。仅只读 HTTP status 的 28 次检查全部成功且会话保持，进一步区分了安装文件重写与普通状态读取。此前对心跳的排查不能代替这一修复。

完整逐页原图联测已执行，证据为 `.lanhu/acceptance/figma-live-2026-11-24T09-19-11-518Z/report.json`：18/19 张原图成功下载并验证，唯一失败页面是隐藏画板 609:1575。目标页 179 图层/13 文字层、字体和布局读取无属性错误；2 个原图节点的连线及上下文通过，加入隐藏节点失败且已有流程文件逐字节不变。整轮保持同一个插件会话，control/application 心跳均收到回复，调用清单不含截图工具。一次冷导出耗时约 99.6 秒，其余页面导出约 0.4–28.2 秒，不能用最快耗时代表全量耗时。

原始 110 个素材候选中有布尔图标的内部构造路径；Figma 对其中 15 个返回“may not have any visible layers”。已修正分类：布尔图标用其自身 ID 官方导出，内部路径完整留在原始 JSON，并通过 `designContext.assetExclusions` 明确列出所属图标和原因；内部图片填充仍按自身节点提取。不把父图作为失败子路径的替代下载，不删隐藏图层，也不把失败项伪装成通过。对应 RED/GREEN 回归覆盖构造路径、原始填充及完整子图层。

修正后的新实时复测在 `.lanhu/acceptance/figma-assets-2026-11-24T09-34-23-745Z/report.json`：86 个独立素材候选逐个实际下载，73 个成功并逐文件核对 SHA-256；13 个因节点或父级隐藏明确失败；24 条布尔构造路径均明确记录在 assetExclusions，全部 179 个原图层仍保留。前后两次实际状态工具调用均不触发插件重载，同一插件会话保持。隐藏画板/素材仍须在设计源中明确处理后才能全量验收，本次未修改设计、未合并 master、未推送远程。

## 用户批准的本地 master 合并（2026-11-24）

用户随后明确要求“先合并 master”。master 已快进合入全部功能提交，包含修复 `7b255a6` 和插件模板隔离 `9c08266`；这次批准不代表隐藏源图验收通过。主目录保留既有未提交改动，重叠部分做三方合并；原开发插件模板留在 `figma-plugin/`，本通道模板在 `figma-plugin/design-context/`。原初始化脚本保持可用，本通道的明确入口为 `npm run figma:plugin-setup`。本机明确设置 `FIGMA_TRANSPORT=plugin`，优先使用已验证的常驻桥，不覆盖配对凭据。

主目录构建成功、185 项测试通过（3 项 live 测试未启用）、diff 检查通过；生产 stdio 实际读取 19 个画板并下载指定页 638:2082 官方 PNG，452673 字节，SHA-256 `3d33e103c9fbab2b9f37bd76edf0de8b82ba74576cc2237ed19e06220c6c19b0`，状态调用前后插件会话相同。证据在 `.lanhu/acceptance/master-merge-2026-11-24T09-52-00-197Z/report.json`。

合并保护快照和暂存快照保留在本机；136 个非重叠原有文件哈希一致，包含原插件模板与 output，重叠改动保持未提交。保留功能工作树以支持当前已导入的插件路径。本次仅本地合并，没有推送。完整原图验收仍有 1 张隐藏画板、13 个隐藏素材失败，保持未通过状态。回退时使用保护快照和明确的逆向补丁，不能对有本地改动的主目录执行强制重置。

查阅的公开社区插件 `sonnylazuardi/cursor-talk-to-figma-mcp`（`ddd90f3a6d454ea0b2fc29f1b084f50fd062b880`）在 `filterFigmaNode` 明确过滤 VECTOR，并删减节点属性，因此未把其输出用作完整节点提取。Scripter 的脚本直接使用真实 Plugin API，避免这个过滤器。Scripter 参考提交为 `2e0444a5976c28fee0f112356f144cfe4113bcb6`，见其 `src/common/scripter-env.d.ts`、`src/app/example-scripts.ts` 的窗口 worker 接口；公开插件当前版本仍需实测核对。

## 完整图层与隐藏备用内容（2026-11-24）

用户确认新的提取方式后，`design_read_page` / `design_list_assets` 在插件通道返回 `assets`（当前素材）、`hiddenAssets`（隐藏备用内容）及 `assetCounts`。图层树保留全部原始节点和父子顺序，另附 `designContext.layerVisibility`，每层都记录 `ownVisible`（平台提供时）、`effectiveVisible`、`usage` 和 `hiddenReasons`。`selectedVisibility` 包含所选子树之外的隐藏父级。原因记录对应图层 ID、名称、类型，区分 `self-hidden`、`ancestor-hidden` 和资源的 `fill-hidden`，不根据名称或导出是否成功猜测分类。

例如目标页的 `638:2094 Union` 自身开启，但父级 `638:2093 放大镜` 隐藏，因此完整节点和资源标识仍保留，资源归 `hiddenAssets`，原因是 `ancestor-hidden` 并指向 `638:2093`。直接按 Union 的链接读取也返回同一原因，不自动导出。隐藏的 SVG/PNG 标明 `downloadable: false`，显式导出返回 `ASSET_NOT_ALLOWED`，详情说明 `stage: before-export`、`exportAttempted: false`。隐藏填充的原始字节仍可按明确请求读取；能下载不代表当前正在使用。同图在同一节点存在启用填充时按资源去重为当前素材，原始 fills 记录不变。

`includeAssets: false` 仍提供完整图层及可见性，但不列素材、不导图。大节点的全部原始 JSON 落盘时继续保留分类信息。隐藏画板仍保留在目录中；带图全量列表及流程保存的严格原图检查继续生效。本次分类的验收与全文件所有内容导出分开记录，不将保留但未导出的隐藏内容计为下载通过。

本地回归 152 项通过，3 项 live 测试未启用；新增用例验证自身/多级祖先/填充隐藏、去重、隐藏原始图片下载、直接子节点父级信息、旧插件缺祖先时明确失败、大节点原文保留，以及全量带图/流程失败仍不写文件。真实验证脚本为 `node scripts/verify-figma-visibility.mjs "准确画板 URL"`，通过生产 stdio 检查全部当前素材的下载散列、完整原始树不变、直接隐藏子节点原因、隐藏画板上下文和同会话稳定性，不调用 REST 或截图通道。

真实分类验收通过，证据在功能工作树 `.lanhu/acceptance/figma-visibility-2026-11-24T10-33-08-997Z/report.json`：638:2082 的 179 个图层全部保留，其中 35 层有隐藏原因；86 项资源分为 69 项当前素材和 17 项隐藏备用内容，69 项当前素材逐张下载并核对 SHA-256。此前下载成功的 4 张隐藏原始填充本次正确归入备用内容，所以当前素材数量从旧报告的 73 变为 69，并非丢失资源。直接读取 `I638:2088;7:560;1:209` 保留自身开启且父级 Battery 关闭的准确原因；显式导出在 exportAsync 前拒绝。19 个画板含隐藏画板 609:1575，隐藏画板上下文可正常读取；对照读取的完整原始 JSON 相同。整轮 78 次调用、约 133 秒，插件会话保持，无 REST/截图工具调用。此报告的 `accepted: true` 仅指上述分类范围，`fullFileImageAcceptance: false` 明确保留，不把隐藏内容计为导出通过。

功能提交 `a65c581` 已快进合入本地 master，主目录构建及 190 项测试通过（3 项 live 测试未启用）。主目录生产 stdio 复测同样返回 179 层、69/17 项分类；读取隐藏子节点不导出、官方页面原图实际下载及 SHA-256、前后插件会话一致均通过。主目录证据为 `.lanhu/acceptance/hidden-assets-master-2026-11-24T10-37-33-119Z/report.json`，全量当前素材下载证据仍引用上述功能工作树实时报告。主目录原有改动中仅 README/browser/server 与本次重叠，已三方合并保留；其余 142 个已有修改/未跟踪文件逐个散列一致，保护快照和 stash 留在本机，未推送远程。
