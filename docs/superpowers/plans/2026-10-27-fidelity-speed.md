# 设计还原准确度与速度改进 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不降低原图完整性验收标准的前提下，减少重复下载、避免把内部组件误识别为页面，并为 Figma API 限流提供已登录浏览器回退。

**Architecture:** 图片校验器增加进程级共享请求缓存和可选磁盘缓存，缓存条目只在完整校验成功后写入；Figma 适配器只从 Canvas 下的顶层画板提取页面，指定 node 仍可精确补充。Figma API 客户端保留官方令牌路径，遇到可回退错误时由 provider 路由选择本机已登录浏览器会话，所有回退结果继续经过同样的原图校验。

**Tech Stack:** TypeScript 5、Node.js、Playwright、Vitest、MCP SDK。

**Spec:** `docs/superpowers/specs/2026-10-17-multi-design-provider-design.md`

## Global Constraints

- 页面图片必须是平台对应页面或 node 自身的官方原图/导出图；禁止截图、封面、其他节点图片、生成图或空占位替代。
- 每张图片必须通过 HTTP、非空、大小、MIME、文件头和 SHA-256 校验；任一失败不返回部分成功列表。
- 429 严格遵守服务端 `Retry-After`，不循环重试；API 令牌只发往 Figma 官方 API。
- 缓存只复用已完成校验的字节和结构响应，不缓存失败结果，不改变已有流程文件失败保护。
- 现有蓝湖和摹客行为保持兼容；不宣称墨刀支持。

---

### Task 1: 图片下载共享请求池和持久缓存

**Files:**
- Modify: `src/flow-images.ts`
- Modify: `src/config.ts`
- Modify: `tests/flow-editor.test.ts`
- Create: `tests/flow-images.test.ts`

**Interfaces:**
- `createThumbnailCache(root, options)`：返回按 URL 去重的已验证图片缓存。
- `flowThumbnailContent` 和 `verifyExtractedThumbnails` 共享同一个缓存实例，返回值和错误码保持不变。

- [ ] 为同一 URL 并发下载只调用一次资源请求、缓存命中仍重新计算返回元数据写测试。
- [ ] 为失败响应不写入缓存、超大文件不写入缓存写测试。
- [ ] 运行聚焦测试确认先失败。
- [ ] 实现进程级进行中请求去重和单次工具调用内的已验证字节复用；跨调用重新校验源站，避免旧图遮蔽资源撤销或变更。
- [ ] 运行 `npm test -- --run tests/flow-images.test.ts tests/flow-editor.test.ts` 和构建。

### Task 2: Figma 只提取左侧真实顶层画板

**Files:**
- Modify: `src/providers/figma.ts`
- Modify: `src/providers/figma-api.ts`
- Modify: `tests/figma-provider.test.ts`
- Modify: `tests/figma-api.test.ts`

**Interfaces:**
- `extractFigmaSidebar` 保持现有返回类型；页面只包含 Canvas 直接子级中可作为画板的顶层节点。
- Figma 文件读取先使用低深度结构；指定 node 使用 `/nodes` 精确读取；导出只请求确认的页面节点 ID。

- [ ] 添加嵌套组件/实例夹在顶层画板内部时不出现在页面列表的失败测试。
- [ ] 添加多 Canvas、多顶层画板和指定嵌套 node 精确返回的测试。
- [ ] 运行聚焦测试确认先失败。
- [ ] 收窄提取规则并将默认文件读取深度降到 2；指定 node 缺失子节点时调用 `/nodes`，图片导出只覆盖真实页面集合。
- [ ] 运行 Figma 聚焦测试和构建；不触发真实 API。

### Task 3: Figma API 429 的浏览器登录回退

**Files:**
- Modify: `src/providers/figma-api.ts`
- Modify: `src/providers/registry.ts`
- Modify: `src/server.ts`
- Modify: `src/browser.ts`
- Modify: `tests/figma-api.test.ts`
- Modify: `tests/providers.test.ts`

**Interfaces:**
- API client 暴露 `lastFailure()` 或等价状态，不泄露令牌。
- provider 路由在 API 返回限流、不可用或令牌缺失时，使用 `figmaStorageStatePath` 的常驻浏览器上下文读取页面；若两者都不可用返回原始可操作错误。

- [ ] 测试 API 429 后不会再次请求 API，并会选择浏览器回退；没有 storage state 时仍返回 `AUTH_REQUIRED`/`PROVIDER_UNAVAILABLE`。
- [ ] 测试浏览器回退复用同一 manager/context/page，并不将 API token 注入 CDN 请求。
- [ ] 运行聚焦测试确认先失败。
- [ ] 实现回退路由；API 429 冷却期间不重试 API；浏览器返回的每张图仍走统一校验器。
- [ ] 运行聚焦测试和构建。

### Task 4: 结构完整度与性能诊断

**Files:**
- Modify: `src/providers/types.ts`
- Modify: `src/providers/figma.ts`
- Modify: `src/server.ts`
- Modify: `README.md`
- Create: `tests/design-quality.test.ts`

**Interfaces:**
- 页面可选 `structureCompleteness`，列出已获取和缺失的布局字段，不把缺失字段猜成默认值。
- 工具返回 `diagnostics`，包含缓存命中、请求数、耗时和结构缺失 warning，不包含令牌、Cookie、完整响应或截图。

- [ ] 写测试验证缺失字体/间距时返回 warning，缓存命中时请求数下降。
- [ ] 运行测试确认先失败。
- [ ] 添加最小结构完整度计算和诊断字段，保持旧调用字段兼容。
- [ ] 运行全量单测、构建、`git diff --check`。

### Task 5: 实时验证和交付

- [ ] 在 Figma 冷却期结束后运行官方 API 真实验证：左侧分组、指定 `338:4885`、全量页面图片下载、SHA-256、节点流程和上下文。
- [ ] 若 API 仍限流，使用已登录浏览器回退做真实验证，并记录 API 状态。
- [ ] 运行蓝湖/摹客回归验收，确认 0 次截图、图片逐张下载校验通过。
- [ ] 仅在所有标准满足后提交并本地合并到 `master`；不推送远程。

