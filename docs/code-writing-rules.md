# 页面写法规则

不同生成模型先读取相同页面资料包、原图和规则，再以同一规则检查源码。视觉分数与代码结构分别记录：视觉分数高不能清除源码错误；通过源码检查也不能证明达到95%还原度。

## 配置与使用

将仓库 `design-code-rules.example.json` 复制到**实现项目**根目录，命名 `design-code-rules.json`。配置是严格 JSON，可只覆盖部分字段；未知字段、错误类型和项目外扫描目录直接报错。示例扫描 `src`；原生小程序可改为 `["pages", "components", "services"]` 等实际存在的目录，入口 `app.json`/`pages.json` 同时检查。

```json
{ "projectPath": "D:/projects/my-app", "target": "wechat-miniprogram" }
```

将参数传给 `design_get_code_rules` 取得完整规则、SHA-256 和生成提示词；传给 `design_audit_code` 取得 `status`、`issues`、`files`、覆盖范围及报告路径。问题有文件、行列、依据和修复建议；源码记录 SHA-256，便于核对检查版本。工具不自动改源码，不强制重排已有项目。

`design_prepare_page` 新增 `sourceProjectPath`：

```json
{
  "url": "<设计页面链接>", "pageId": "<对应页面ID>",
  "target": "wechat-miniprogram", "sourceProjectPath": "D:/projects/my-app"
}
```

规则快照及 SHA-256 进入 `page-package.json` 与 packageId，`implementation-contract.md` 附上对应平台提示词。不同模型使用同一 packageId；规则变更需要准备新包。旧包仍按其规则检查，当前项目规则不同会出现 `RULES_DRIFT`，不静默换标准。旧版无规则快照的包仍可读，但按当前规则检查，不声称复用了旧规则。

```json
{ "projectPath": "D:/projects/my-app", "pagePackagePath": "<包内 manifestPath>" }
```

`design_audit_code` 收到包路径时先重验原图、完整节点和所有素材，再用规则快照。显式传不同 target 会报错。

`design_compare_implementation` 传 `sourceProjectPath` 可同时检查源码，结果保存在 `codeAudit`；有页面包时自动继承包内 target 与规则，没有包可传 `sourceTarget`，默认为 web。源码错误使整体 `failed`，警告或扫描不完整使整体至少 `needs-review`，原像素分数保持不变。不传源码目录则 `codeAudit.status=not-checked`，只提供视觉/已映射样式范围内的结论。

## 卡片内容与装饰定位

卡片内容使用文档流、Flex/Grid；背景保留节点原图，真实叠层可定位。不仅凭类名 `card` 猜角色，通过 `data-design-role` 或 CSS 备注判断。

```jsx
<article className="stats-card" data-design-node-id="809:848" data-design-role="card">
  <h2>标题</h2><p>内容</p>
  <img className="stats-card__art" src="/assets/original-art.png"
    data-design-role="decoration" data-position-reason="装饰原图覆盖卡片边缘" alt="" />
</article>
```

```css
/* design-node: 809:848; role: card; layout: grid */
.stats-card { position: relative; display: grid; gap: var(--space-md); }
/* design-node: 809:849; role: decoration; reason: 装饰原图覆盖卡片边缘 */
.stats-card__art { position: absolute; inset: 0; pointer-events: none; }
```

`card/card-content/title/body/button/list/list-item/content` 使用 `absolute/fixed` 默认报 `CONTENT_ABSOLUTE`；未说明的定位产生 `POSITION_UNEXPLAINED` 警告，允许的角色有用途说明后放行。浏览器 DOM 检查也读取角色和原因，不再对所有有依据的叠层报警。此检查只核对**用途说明**，不证明说明真实或图片裁切正确，仍需视觉对比。

独立 CSS 无法关联跨文件模板，需要在规则旁写 `role/reason`；JSX 内联定位使用相同规则。相对定位容器不会因此报错。比例指标为“未说明 absolute/fixed 声明数/全部 absolute/fixed 声明数”，不是整个 DOM 的绝对定位占比。

## 规则与边界

| 检查 | 默认处理 |
| --- | --- |
| 明确卡片主体/正文等内容角色使用定位 | 错误 |
| absolute/fixed 缺少角色或原因 | 警告 |
| 模板超过8层；选择器超过4层 | 警告 |
| 至少5个元素的相同结构重复2次 | 警告，建议组件/数据循环 |
| pages/views、App入口或app/page文件超过220行 | 警告；工具/服务子目录除外 |
| 目录超过8个脚本 | 警告，不机械拆目录 |
| 同一条件内选择器定义3次 | 警告，媒体条件分别计算 |
| 同个样式文件相同设计值重复3次 | 警告，建议token复用 |
| 模板内已映射节点的简单CSS选择器缺少对应备注 | 警告 |
| 多路由同步导入多个pages/views页面 | 警告，实际chunk需构建检查 |
| 多页面app.json/pages.json无有效分包 | 警告，实际包体积需构建检查 |
| 语法解析错误 | 错误，不把未解析当通过 |

JS/TS/JSX 使用 TypeScript AST；HTML/Vue/WXML 使用模板解析器并保留自闭合标签；CSS/WXSS 使用 PostCSS 和选择器解析器。SCSS/Less/Sass 标未验证，不假装处理预处理器语义。动态绑定、CSS-in-JS、运行时样式、模板编译转换、跨文件组件依赖图及业务分层合理性不在本轮覆盖内。本工具不替代 ESLint/Stylelint/框架编译器。

默认忽略依赖、构建产物、隐藏目录、测试与声明文件；跳过符号链接/目录联接，扫描限制或不支持内容会标未完整检查。空项目为 `not-checked`。报告写入 MCP 仓库 `.lanhu/code-reports`，实现项目只读。结构阈值只是审查提示，不等于架构质量结论。

## 验证

定向测试：`npx vitest run tests/code-audit.test.ts tests/page-package.test.ts --maxWorkers=1 --minWorkers=1`。生产 stdio 样例：`node scripts/verify-code-rules.mjs`。样例只验证规则工具，不冒充真实页面95%还原证据。

2026-12-08：完整回归194项通过，3项外部实时测试跳过；最后的目录整理及角色冲突保护后，源码/资料包/真实Chromium定向23项通过，构建及 `git diff --check` 通过。生产stdio验证了故障源码失败、修正源码通过，以及同一输入图像为100%时源码错误仍使整体失败，证据 `.lanhu/acceptance/code-rules-2026-12-08T09-09-15-449Z.json`。此100%只证明两张测试输入相同，不是业务页面还原通过。

旧版Figma资料包及现有样例源码经生产stdio读取，原图/素材合同校验通过，无新增平台请求；2个源码文件检出5处缺少角色/原因的定位，状态为待复核，未擅自把装饰定位判错或改写页面。证据 `.lanhu/acceptance/code-rules-real-preview-2026-12-08.json`。本轮没有重新测量此前业务页的还原分数，也没有验证新的业务页面或小程序真机；此前90.03%的实测不会因规则通过变成95%达标。
