# 多设计平台适配器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保持现有 Lanhu MCP 兼容的同时，增加 Figma 和 Mockplus 的统一页面、截图、资源与流程上下文能力。

**Architecture:** 增加平台无关的 provider registry 和统一设计模型。浏览器层继续复用登录态、截图和资源发现，并按 provider 白名单收集结构化 JSON；Lanhu、Figma、Mockplus 适配器分别把平台数据转换成统一页面模型。MCP 层保留 `lanhu_*` 工具，增加 `design_*` 工具并通过 `provider=auto` 路由；流程文件版本 2 扩展 provider/projectId，同时在读取时兼容版本 1。

**Tech Stack:** TypeScript 5、Node.js 20+、Playwright、MCP SDK、Zod、Vitest。

**Spec:** `docs/superpowers/specs/2026-10-17-multi-design-provider-design.md`

## Global Constraints

- 三个平台只读；新增写入仍只发生在本地流程目录。
- 现有 Lanhu 工具输入和输出保持兼容，旧流程文件可读取。
- 页面 URL 必须是对应平台 HTTPS 主域/子域；资源下载使用平台 allowlist。
- 不记录 Cookie、Token、截图或完整 response body；结构化响应只按平台白名单捕获。
- 结构化数据不可用时返回可操作 warning 或 `PROVIDER_UNAVAILABLE`，不猜测页面树。
- 所有新增行为先写失败测试，再实现最小代码；每个任务结束运行相关测试和构建。
- 不合并到 `master`，直到 Lanhu、Figma、Mockplus 验收完成并得到用户确认。

---

### Task 1: 定义统一设计模型与 provider 路由

**Files:**
- Create: `src/providers/types.ts`
- Create: `src/providers/registry.ts`
- Create: `tests/providers.test.ts`
- Modify: `src/errors.ts`

**Interfaces:**
- `DesignProviderId`, `DesignPage`, `DesignProject`, `DesignProvider`, `ProviderRoute`。
- `detectProvider(url)`、`getProvider(id)`、`assertProviderUrl(provider, url)`。

- [ ] Write failing tests for Lanhu/Figma/Mockplus URL detection, explicit provider mismatch, unknown provider, and stable page identity.
- [ ] Run `npm test -- --run tests/providers.test.ts` and confirm failure because provider modules do not exist.
- [ ] Implement URL host matching and structured `PROVIDER_UNAVAILABLE` / invalid-provider errors.
- [ ] Run focused tests and `npm run build`.
- [ ] Commit `feat: add design provider routing`.

### Task 2: Capture provider-scoped browser data

**Files:**
- Modify: `src/browser.ts`
- Modify: `src/config.ts`
- Modify: `tests/browser.test.ts`

- [ ] Add tests proving Lanhu captures only its three navigation endpoints and that provider JSON is bounded by content type, host, path predicate, and response size.
- [ ] Run focused browser tests and verify the new tests fail.
- [ ] Add provider response metadata to `LoadedPage` without exposing generic response bodies to existing asset output.
- [ ] Add per-provider storage state resolution with current `LANHU_STORAGE_STATE` as the fallback.
- [ ] Run browser/server tests and build.
- [ ] Commit `feat: capture provider navigation data`.

### Task 3: Extract Lanhu into the unified provider contract

**Files:**
- Create: `src/providers/lanhu.ts`
- Modify: `src/sidebar.ts`
- Modify: `src/flow-store.ts`
- Modify: `tests/sidebar.test.ts`
- Modify: `tests/flow-store.test.ts`

- [ ] Add failing tests for mapping the current Lanhu sidebar to `DesignProject`/`DesignPage`, retaining old `SidebarSummary`, and migrating version-1 flow nodes.
- [ ] Implement the Lanhu adapter by delegating the existing parser and preserving direct page URLs, thumbnails, dimensions, and group paths.
- [ ] Upgrade flow document types to version 2 with provider/projectId fields and provider-aware edge IDs; read version 1 as Lanhu in memory.
- [ ] Verify idempotent edges and malformed-file errors remain unchanged.
- [ ] Commit `refactor: fit Lanhu into provider model`.

### Task 4: Implement Figma adapter

**Files:**
- Create: `src/providers/figma.ts`
- Create: `tests/figma-provider.test.ts`
- Modify: `src/security.ts`

- [ ] Add fixture-driven failing tests for the supplied Figma URL, file ID/node ID extraction, page tree mapping, node thumbnail/export URL mapping, and unavailable structured data warnings.
- [ ] Implement Figma URL parsing for `/design/:fileKey/:fileName?node-id=...`, response allowlists for same-origin Figma JSON, and DOM/screenshot fallback.
- [ ] Add Figma asset host allowlist and provider-specific download validation.
- [ ] Run focused tests and build.
- [ ] Commit `feat: support Figma design pages`.

### Task 5: Implement Mockplus adapter

**Files:**
- Create: `src/providers/mockplus.ts`
- Create: `tests/mockplus-provider.test.ts`
- Modify: `src/security.ts`

- [ ] Add fixture-driven failing tests for the supplied Mockplus URL, app ID extraction, group/page mapping, asset URL mapping, and graceful DOM fallback.
- [ ] Implement Mockplus URL parsing for `/app/:appId/design`, provider response allowlists discovered from the live page, and rendered page fallback when structured API data is unavailable.
- [ ] Add Mockplus CDN/resource allowlists and preserve download size/path protections.
- [ ] Run focused tests and build.
- [ ] Commit `feat: support Mockplus design pages`.

### Task 6: Add unified design MCP tools

**Files:**
- Modify: `src/server.ts`
- Modify: `tests/server.test.ts`

- [ ] Extend registration tests with `design_list_pages`, `design_read_page`, `design_capture_page`, `design_list_assets`, and `design_download_asset`.
- [ ] Add provider routing helper that opens the page once, dispatches to the selected adapter, and returns provider/project/page warnings.
- [ ] Keep existing Lanhu tools as compatibility wrappers with their current schemas and result shapes.
- [ ] Add provider-aware `design_connect_pages`, `design_get_flow`, and `design_get_flow_context` aliases or shared handlers.
- [ ] Add tests for auto detection, explicit provider selection, provider mismatch, and cross-provider edge IDs.
- [ ] Run all unit tests and build.
- [ ] Commit `feat: expose unified design MCP tools`.

### Task 7: Documentation, configuration, and live fixtures

**Files:**
- Modify: `README.md`
- Modify: `.env.example`
- Modify: `mcp-config.example.json`
- Modify: `tests/live.test.ts`
- Create: `tests/fixtures/figma.json`
- Create: `tests/fixtures/mockplus.json`

- [ ] Document provider selection, browser login reuse, provider-specific storage state, unified tools, and flow version migration.
- [ ] Add optional `FIGMA_STORAGE_STATE`, `MOCKPLUS_STORAGE_STATE`, and provider flow settings with safe defaults.
- [ ] Add live smoke configuration for the supplied Figma and Mockplus URLs; keep live tests skipped unless explicitly enabled.
- [ ] Run fixture tests before live calls.
- [ ] Commit `docs: document multi-design provider support`.

### Task 8: Real-link verification and final branch review

- [ ] Run Lanhu live smoke with the existing authenticated state and confirm the left sidebar and local flow edge still work.
- [ ] Run Figma live smoke using the supplied URL; record whether structured page data, screenshot, assets, and warnings are available.
- [ ] Run Mockplus live smoke using the supplied URL; record whether structured page data, screenshot, assets, and warnings are available.
- [ ] Run `npm test`, `npm run build`, `git diff --check`, and `git status --short --branch`.
- [ ] Inspect `git diff master...HEAD` for credentials, response bodies, screenshots, generated files, and ignored runtime data.
- [ ] Report exact limitations if either platform requires an authenticated session or cannot expose structured page data; do not merge automatically.
