# Figma 本地插件桥接验收

此实现采用 southleft/figma-console-mcp 的本地 WebSocket 命令/响应关联及 Plugin API 导出方式，来源与修改见 THIRD_PARTY_NOTICES.md。网页版通过社区 Scripter 的文档化 `createWindow`/worker 接口运行同一个只读桥接，无需桌面版；真实网页版的插件权限、网络策略仍需用户目标文件联测。默认 `FIGMA_TRANSPORT=plugin`，不自动切换到 REST 或已停用的网页通道。

## 验收矩阵（测试前定义）

| 要求 | 本地证据 | 真实 Figma 证据 | 通过条件 |
| --- | --- | --- | --- |
| 开发插件 manifest 本机地址合法 | 生成模板/安装包检查、自定义端口 localhost WebSocket 实际握手 | Figma 桌面端重新导入 | allowedDomains 为 none；本机端点仅在 devAllowedDomains，使用 localhost；UI 地址与允许项一致。桌面导入未验证时不得宣称通过 |
| 默认不调用 403 网页和 REST | 浏览器管理器路由测试 | 目标链接实测的 transport | 无浏览器/API 请求；插件返回实际文件 |
| 文件/节点/会话/版本准确 | 真 WebSocket/HTTP 协议测试、插件沙箱测试 | fileKey、node ID、revision 记录 | 错文件、错节点、断线旧资源、文件变化均明确失败 |
| 目录完整，分组与隐藏节点保留 | 分组、隐藏节点目录测试 | 与 Figma 左侧目录逐项核对 | 缺图不删除页面、不返回带图部分成功列表 |
| 单节点官方原图 | 插件调用断言 + 实际字节传输、签名/MIME/大小/SHA-256 | 实际 exportAsync 导出文件/散列 | PNG 原始 1x；不截图、不替换、不缩放、不改可见性 |
| 字体、布局及叠层完整 | 混合文字分段、零间距、父子关系沙箱测试 | 目标画板全量图层 JSON | 完整递归，混合字体保留，读取错误显式标明 |
| 独立图标和图片填充 | SVG 与 getImageByHash/getBytesAsync 测试 | 目标页真实 SVG/填充文件 | 原始字节可下载且确属该节点 |
| 连线保存失败不破坏文件 | 统一工具回归：任一缺图时文件不变 | 全部节点原图校验的真实流程 | 所有节点校验成功才保存 |
| 常驻服务/热更新 | 两个独立客户端共用服务、断线无重放 | 插件维持连接时 MCP 重连/重载 | 同一服务 PID、同一插件会话；不反复开浏览器 |
| 不泄露本机配对信息 | status 输出与安装目录检查 | 用户自行导入本机插件 | 配对密钥仅在本机私有配置与忽略的生成目录 |

本地模拟/构建通过只证明代码和协议边界，不能标记真实 Figma 全量验收完成。真实验证需在目标文件运行生成的网页脚本或桌面插件。模拟 Scripter 窗口环境不是已发布 Scripter 的浏览器实测。

## 运行与验证

1. `npm install`、`npm run build`、`npm run figma:setup -- "目标 Figma 链接"`。也可调用 MCP 的 `design_figma_bridge_status({url})`。
2. **网页版**：打开输出的 `web.setupPath`，点击复制完整脚本。在目标文件运行社区 [Scripter](https://www.figma.com/community/plugin/757836922707087381/scripter)，新建脚本、粘贴、运行。弹出的桥接窗口确认当前文件链接；浏览器提示本地网络访问时允许。**桌面版可选入口**：导入 `manifestPath` 并运行 **Design Context Bridge**。
3. 脚本/插件保持打开。若 Figma 不提供 fileKey，在桥接窗口确认当前文件链接；结果标注 `identitySource: user-confirmed`。Scripter 脚本没有调用 `figma.showUI` 或覆盖 Scripter 自身消息处理；关闭脚本窗口停止连接，断线重连不会重放先前命令。
4. 用 `design_list_pages(includeThumbnails: false)` 检查真实目录；`design_read_page` 读取准确画板的完整图层和资源；`design_export_page` 单独下载所选画板。`design_list_pages(includeThumbnails: true)` 才执行全量原图校验，任一隐藏/缺图失败会明确报错。
5. SVG 图标和原始图片填充由 `design_read_page` / `design_list_assets` 返回的 `figma-plugin:` 内部资源标识交给 `design_download_asset`；它们不是公开网页 URL，必须经过已配对本机插件读取。
6. 使用真实页面建立流程、读取上下文，记录全部节点 SHA-256。文件内容变化后旧资源标识会失败，需要重新读取页面。

桥接只监听本机环回地址 `127.0.0.1` 和 `::1`（可用时），不绑定外部网卡。插件通过 `ws://localhost:<port>` 连接，manifest 的 `allowedDomains` 为 `["none"]`，仅 `devAllowedDomains` 允许该开发地址，符合 [Figma manifest 文档](https://developers.figma.com/docs/plugins/manifest/) 的本地开发配置。两个环回地址共享同一个服务和配对认证，避免 Windows 将 localhost 优先解析为 IPv6 导致连接失败。可跨 MCP 进程共用；worker 热更新不会终止服务。只有读取与官方导出命令，没有任意 JavaScript 执行或设计修改接口。原始模板在 `figma-plugin/`，已配对文件在 `.lanhu/figma-plugin/`，不要把生成文件分享或提交。

## 当前结果

状态 B：本地回归/协议/脚本环境验证通过，目标 Figma 网页文件未连接，真实全量验收未完成。保留功能分支，不以编译/模拟成功作为合并验收。`scripts/verify-figma-plugin.mjs <URL>` 通过生产 stdio 入口检查真实连接、全量页面原图、图层上下文及原图流程；无连接时报告失败，不调用 REST/网页 fallback。

查阅的公开社区插件 `sonnylazuardi/cursor-talk-to-figma-mcp`（`ddd90f3a6d454ea0b2fc29f1b084f50fd062b880`）在 `filterFigmaNode` 明确过滤 VECTOR，并删减节点属性，因此未把其输出用作完整节点提取。Scripter 的脚本直接使用真实 Plugin API，避免这个过滤器。Scripter 参考提交为 `2e0444a5976c28fee0f112356f144cfe4113bcb6`，见其 `src/common/scripter-env.d.ts`、`src/app/example-scripts.ts` 的窗口 worker 接口；公开插件当前版本仍需实测核对。
