# 蓝湖页面树与开发流程连线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从蓝湖设计页提取左侧分组/页面树，并在本地保存页面连线和自然语言开发上下文。

**Architecture:** Playwright 在同一登录会话中只捕获蓝湖项目导航接口的 JSON 响应；纯 sidebar 模块把分组和页面元数据转换为稳定的选择模型。纯 flow-store 模块以项目 ID 为键原子读写本地流程 JSON，flow-context 生成页面过滤结果、Mermaid 和开发说明；MCP server 只负责参数校验、浏览器调用和错误转换。

**Tech Stack:** TypeScript 5、Node.js 20+、Playwright、MCP SDK、Zod、Vitest。

**Spec:** docs/superpowers/specs/2026-10-17-lanhu-sidebar-flow-design.md

## Global Constraints

- 蓝湖内容仍只读；新增持久化只写本地 .lanhu/flows 流程文件。
- 页面输入只接受 HTTPS 蓝湖主域或子域 URL；不记录 Cookie、Token 或其他接口 response body。
- 只保存 /api/project/project_sectors、/api/project/images、/api/project/multi_info 的 JSON 响应用于当前调用。
- 流程文件必须使用项目 ID 派生文件名并通过 assertInsideDirectory 校验。
- 兼容 Node.js 20+、Windows/macOS/Linux；默认目录可通过 LANHU_FLOW_DIR 覆盖。
- 每个任务都先写失败测试，再做最小实现，任务结束运行测试和构建。

---

### Task 1: 定义页面树和受限 API 响应类型

**Files:**
- Modify: src/types.ts
- Test: tests/sidebar.test.ts

**Interfaces:**
- Produces ApiJsonResponse, SidebarPage, SidebarGroup, SidebarSummary types for browser.ts, sidebar.ts and server.ts.

- [ ] **Step 1: Write the failing test**

Add a fixture-shaped test that imports extractSidebar before it exists:

~~~ts
import { extractSidebar } from "../src/sidebar.js";

it("maps project sectors and images into the left sidebar model", () => {
  const result = extractSidebar({
    pageUrl: "https://lanhuapp.com/web/#/item/project/stage?pid=project-1&tid=team-1&see=all",
    responses: [
      { url: "https://lanhuapp.com/api/project/project_sectors?project_id=project-1", status: 200, json: {
        code: "00000", data: { sectors: [{ id: "group-1", parent_id: "", name: "人工智能政策", order: 1, images: ["page-1"] }] },
      } },
      { url: "https://lanhuapp.com/api/project/images?project_id=project-1", status: 200, json: {
        code: "00000", data: { name: "企业主页", images: [{ id: "page-1", name: "10", url: "https://alipic.lanhuapp.com/10.png", width: 480, height: 270, latest_version: "version-1" }] },
      } },
      { url: "https://lanhuapp.com/api/project/multi_info?project_id=project-1&team_id=team-1", status: 200, json: {
        code: "00000", result: { id: "project-1", team_id: "team-1", name: "企业主页" },
      } },
    ],
  });

  expect(result.project).toEqual({ id: "project-1", teamId: "team-1", name: "企业主页" });
  expect(result.groups[0].pageIds).toEqual(["page-1"]);
  expect(result.pages[0]).toMatchObject({ id: "page-1", name: "10", groupId: "group-1", thumbnailUrl: "https://alipic.lanhuapp.com/10.png" });
  expect(result.pages[0].pageUrl).toContain("detailDetach");
});
~~~

- [ ] **Step 2: Run the test to verify it fails**

Run: npm test -- --run tests/sidebar.test.ts

Expected: FAIL because src/sidebar.ts and the new sidebar types are not defined.

- [ ] **Step 3: Add the shared types**

In src/types.ts add these interfaces:

~~~ts
export interface ApiJsonResponse { url: string; status: number; contentType?: string; json: unknown; }
export interface SidebarPage { id: string; name: string; pageUrl: string; thumbnailUrl?: string; width?: number; height?: number; versionId?: string; groupId: string; groupPath: string[]; selected: boolean; }
export interface SidebarGroup { id: string; name: string; parentId: string | null; pageIds: string[]; children: SidebarGroup[]; }
export interface SidebarSummary { sourceUrl: string; stageUrl: string; project: { id: string; teamId?: string; name?: string }; activePageId: string | null; groups: SidebarGroup[]; pages: SidebarPage[]; warnings: string[]; }
~~~

- [ ] **Step 4: Run the focused test again**

Run: npm test -- --run tests/sidebar.test.ts

Expected: still FAIL only because parsing is not implemented; the test compiles against the shared interfaces.

- [ ] **Step 5: Commit**

~~~powershell
git add src/types.ts tests/sidebar.test.ts
git commit -m "test: define Lanhu sidebar response contract"
~~~

### Task 2: Parse the Lanhu left sidebar

**Files:**
- Create: src/sidebar.ts
- Modify: tests/sidebar.test.ts

**Interfaces:**
- Produces extractSidebar(input: { pageUrl: string; responses: ApiJsonResponse[]; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): SidebarSummary.

- [ ] **Step 1: Add failure cases**

Extend tests/sidebar.test.ts with nested groups, empty groups, hash-query selection, missing image references, and the following assertions:

~~~ts
expect(result.groups[0].children[0].name).toBe("子分组");
expect(result.groups[1].pageIds).toEqual([]);
expect(result.activePageId).toBe("page-1");
expect(result.pages[0].selected).toBe(true);
expect(result.pages[0].pageUrl).toContain("image_id=page-1");
expect(result.warnings.join(" ")).toContain("missing");
~~~

- [ ] **Step 2: Run the focused test to verify failure**

Run: npm test -- --run tests/sidebar.test.ts

Expected: FAIL with missing extractSidebar behavior.

- [ ] **Step 3: Implement route parsing and URL builders**

Implement routeQuery by merging normal URL search parameters with the query after the hash ?. Use pid/project_id and tid/team_id aliases. Export or internally test buildStageUrl and buildPageUrl. Both use URLSearchParams and return the trusted origin with /web/#/item/project/stage or /web/#/item/project/detailDetach routes.

- [ ] **Step 4: Implement response parsing**

Find responses by URL pathname. Guard each JSON value with object/array checks. Read sectors from data.sectors, images from data.images, and project metadata from result or data. Build a parent-to-children map, recursively construct SidebarGroup.children, and add pages in each sector images order. Add unassigned pages to a synthetic unassigned group only when absent from every sector. Respect includeThumbnails and includeEmptyGroups.

- [ ] **Step 5: Implement warnings and page selection**

Use warnings for absent project APIs, duplicate IDs, missing image references, and unavailable team ID. Mark selected from image_id, focusItem, or imgId. Missing optional image fields must not remove a page.

- [ ] **Step 6: Run focused and type checks**

Run: npm test -- --run tests/sidebar.test.ts and npm run build.

Expected: all sidebar tests pass and TypeScript compiles.

- [ ] **Step 7: Commit**

~~~powershell
git add src/sidebar.ts tests/sidebar.test.ts
git commit -m "feat: parse Lanhu project sidebar"
~~~

### Task 3: Capture only project navigation JSON in the browser layer

**Files:**
- Modify: src/browser.ts
- Modify: tests/browser.test.ts

**Interfaces:**
- LoadedPage gains apiResponses: ApiJsonResponse[].
- Existing metadata response collection remains unchanged.

- [ ] **Step 1: Add a browser contract test**

Add an endpoint predicate test:

~~~ts
expect(isProjectNavigationApi("https://lanhuapp.com/api/project/images?project_id=p")).toBe(true);
expect(isProjectNavigationApi("https://lanhuapp.com/api/account/user_profile")).toBe(false);
~~~

- [ ] **Step 2: Run the focused test to verify failure**

Run: npm test -- --run tests/browser.test.ts

Expected: FAIL because the predicate and apiResponses field are missing.

- [ ] **Step 3: Capture restricted JSON bodies**

Define isProjectNavigationApi using the URL pathname and register a response listener before page.goto. For matching 2xx responses, enqueue response.json() promises; await them after the existing network-idle wait and filter failed parses. Return the resulting array from readPageData. Never print or attach these bodies to generic asset response output.

- [ ] **Step 4: Run browser and server tests**

Run: npm test -- --run tests/browser.test.ts tests/server.test.ts

Expected: focused tests pass and existing fake pages remain valid after making apiResponses optional in fixtures.

- [ ] **Step 5: Commit**

~~~powershell
git add src/browser.ts tests/browser.test.ts
git commit -m "feat: capture Lanhu navigation responses"
~~~

### Task 4: Add secure local flow storage

**Files:**
- Create: src/flow-store.ts
- Modify: src/config.ts
- Modify: src/errors.ts
- Modify: .gitignore
- Create: tests/flow-store.test.ts

**Interfaces:**
- Produces FlowDocument, createEmptyFlow, flowFilePath, readFlow, writeFlow, and upsertFlowConnection.
- Consumes AppConfig.flowDir and existing path-security helpers.

- [ ] **Step 1: Write failing storage tests**

Create tests covering safe paths and idempotent edges:

~~~ts
it("creates a project-scoped flow file and does not duplicate the same edge", async () => {
  const flow = createEmptyFlow({ id: "project-1", teamId: "team-1", name: "Demo" }, projectUrl);
  const once = upsertFlowConnection(flow, pageA, pageB, { label: "提交", description: "通过校验后进入审核" });
  const twice = upsertFlowConnection(once, pageA, pageB, { label: "提交", description: "通过校验后进入审核" });
  expect(twice.edges).toHaveLength(1);
  expect(flowFilePath(tempDir, "project-1")).toBe(join(tempDir, "project-1.json"));
});

it("returns FLOW_INVALID for malformed JSON and keeps the file", async () => {
  await writeFile(join(tempDir, "project-1.json"), "{bad", "utf8");
  await expect(readFlow(tempDir, "project-1")).rejects.toMatchObject({ code: "FLOW_INVALID" });
  expect(await readFile(join(tempDir, "project-1.json"), "utf8")).toBe("{bad");
});
~~~

- [ ] **Step 2: Run the focused tests to verify failure**

Run: npm test -- --run tests/flow-store.test.ts

Expected: FAIL because the flow store module and new errors do not exist.

- [ ] **Step 3: Add configuration and error codes**

Add flowDir to AppConfig, resolving LANHU_FLOW_DIR relative to projectRoot with default .lanhu/flows. Add SIDEBAR_UNAVAILABLE, PAGE_NOT_FOUND, FLOW_INVALID, and FLOW_WRITE_FAILED to the existing error model with Chinese messages and recovery text. Add .lanhu/ to .gitignore.

- [ ] **Step 4: Implement path and document helpers**

Derive a filename from [A-Za-z0-9_-]+ project IDs; otherwise use a 12-character SHA-256 hash. Resolve the candidate inside flowDir. readFlow returns a version-1 empty document only when the file is absent, and validates the version and arrays when present.

- [ ] **Step 5: Implement atomic write and edge upsert**

writeFlow creates the directory, writes to .<filename>.<uuid>.tmp with flag wx, then renames it. Wrap filesystem failures in FLOW_WRITE_FAILED. upsertFlowConnection upserts page nodes by pageId and computes a stable edge ID from fromPageId, toPageId, and label; update the matching edge only when replace is true.

- [ ] **Step 6: Run focused tests and commit**

Run: npm test -- --run tests/flow-store.test.ts tests/config.test.ts

Expected: all focused tests pass.

~~~powershell
git add src/flow-store.ts src/config.ts src/errors.ts .gitignore tests/flow-store.test.ts
git commit -m "feat: persist local Lanhu flow documents"
~~~

### Task 5: Generate flow context and Mermaid output

**Files:**
- Create: src/flow-context.ts
- Create: tests/flow-context.test.ts

**Interfaces:**
- Produces selectFlow, buildMermaid, and buildDevelopmentContext pure functions.

- [ ] **Step 1: Write failing context tests**

~~~ts
it("filters pages and edges and escapes Mermaid labels", () => {
  const context = buildFlowContext(document, sidebar, ["page-a", "page-b"]);
  expect(context.mermaid).toContain("flowchart LR");
  expect(context.mermaid).toContain("提交");
  expect(context.developmentContext).toContain("通过校验后进入审核");
  expect(context.mermaid).not.toContain("page-c");
});
~~~

- [ ] **Step 2: Run the focused test to verify failure**

Run: npm test -- --run tests/flow-context.test.ts

Expected: FAIL because context functions are absent.

- [ ] **Step 3: Implement filtering and Mermaid**

Filter by selected page IDs, retaining only edges whose endpoints are selected. Use stable p_<sha256> node IDs, escape backslash, double quote, close bracket, and newlines, and emit flowchart LR plus labeled edges when labels or descriptions exist.

- [ ] **Step 4: Implement development context text**

For each page emit name, ID, group path, direct URL, incoming transitions, outgoing transitions, conditions, and descriptions. Keep output deterministic by sidebar order and document edge order.

- [ ] **Step 5: Run focused tests and commit**

Run: npm test -- --run tests/flow-context.test.ts

Expected: PASS.

~~~powershell
git add src/flow-context.ts tests/flow-context.test.ts
git commit -m "feat: generate Lanhu flow context"
~~~

### Task 6: Register sidebar and flow MCP tools

**Files:**
- Modify: src/server.ts
- Modify: tests/server.test.ts

**Interfaces:**
- Registers lanhu_list_sidebar, lanhu_connect_pages, lanhu_get_flow, and lanhu_get_flow_context.
- Uses LoadedPage.apiResponses, extractSidebar, flow-store helpers, and context helpers.

- [ ] **Step 1: Extend MCP registration tests**

Add the four names to the existing registration assertion and a fake page with apiResponses containing minimal sidebar responses. Assert lanhu_list_sidebar returns a pages array and lanhu_connect_pages returns a path and one edge.

- [ ] **Step 2: Run server tests to verify failure**

Run: npm test -- --run tests/server.test.ts

Expected: FAIL because the four tools are not registered.

- [ ] **Step 3: Add shared sidebar loading helper**

Implement a private readSidebar(page, options) helper that calls extractSidebar using page.url and page.apiResponses; if no project response is parseable, throw SIDEBAR_UNAVAILABLE with the existing structured error path.

- [ ] **Step 4: Register lanhu_list_sidebar**

Use schemas url, includeThumbnails boolean default true, and includeEmptyGroups boolean default true. Return one text JSON block containing the sidebar summary.

- [ ] **Step 5: Register lanhu_connect_pages**

Load the sidebar, find both page IDs, throw PAGE_NOT_FOUND with the available page count when either is absent, read the project flow, upsert the two nodes and edge, write the file, and return path, edge, nodes, warnings.

- [ ] **Step 6: Register lanhu_get_flow and lanhu_get_flow_context**

For includeSidebar false, read only local storage. For default true, load the page and refresh sidebar metadata. Apply optional page ID filtering. lanhu_get_flow_context returns filtered sidebar fields, flow edges, Mermaid, and development context.

- [ ] **Step 7: Run server and full unit tests**

Run: npm test and npm run build.

Expected: all existing and new tests pass; TypeScript emits dist/index.js.

- [ ] **Step 8: Commit**

~~~powershell
git add src/server.ts tests/server.test.ts
git commit -m "feat: expose Lanhu sidebar and flow tools"
~~~

### Task 7: Document usage and run real Lanhu verification

**Files:**
- Modify: README.md
- Modify: .env.example
- Modify: mcp-config.example.json
- Modify: tests/live.test.ts

**Interfaces:**
- Documents LANHU_FLOW_DIR, sidebar selection, local flow JSON and tool calls.

- [ ] **Step 1: Add a live smoke test harness**

When LANHU_LIVE_TEST=1, call the MCP handlers with LANHU_TEST_PAGE_URL; keep the default test skipped. Assert the sidebar has at least one page and the context includes flowchart LR after creating a temporary flow edge between the first two pages when available.

- [ ] **Step 2: Run the live test before documentation changes**

Run:

~~~powershell
$env:LANHU_LIVE_TEST = "1"
$env:LANHU_TEST_PAGE_URL = "https://lanhuapp.com/web/#/item/project/stage?pid=a37875cd-4283-4aaf-831a-a9b7f9fce158&tid=d35a1a1e-29e9-4214-9d35-ca097ef69f9c&see=all"
$env:LANHU_STORAGE_STATE = "D:\MCP\lanhu-mcp\.auth\storage-state.json"
npm test -- --run tests/live.test.ts
~~~

Expected: authenticated live test passes; if the account session is invalid, report AUTH_REQUIRED and stop live verification for user re-login.

- [ ] **Step 3: Document the workflow**

Add examples for lanhu_list_sidebar, selecting a page by id, connecting pages with a natural-language description, and retrieving lanhu_get_flow_context. Document that .lanhu/ is local and the new tools never write to Lanhu.

- [ ] **Step 4: Run repository checks**

Run: npm test, npm run build, and git diff --check.

Expected: all non-live tests pass, live test passes when enabled, build succeeds, and no whitespace errors appear.

- [ ] **Step 5: Commit documentation and live test**

~~~powershell
git add README.md .env.example mcp-config.example.json tests/live.test.ts
git commit -m "docs: document Lanhu sidebar and flow workflow"
~~~

### Task 8: Final branch verification

**Files:**
- Modify: only files required by failed verification.

- [ ] **Step 1: Run fresh verification**

Run: npm test, npm run build, git diff --check, and git status --short --branch.

Expected: all tests pass except the intentionally skipped live test when disabled, build exits 0, diff check is clean, and the branch is feature/lanhu-page-flow.

- [ ] **Step 2: Run the real MCP smoke calls**

Using the saved auth state, call lanhu_list_sidebar on the target URL, then lanhu_connect_pages with two returned page IDs and lanhu_get_flow_context. Confirm the result contains the real “人工智能政策” group, page links with image_id, an on-disk flow file, and Mermaid output.

- [ ] **Step 3: Review the final diff**

Run git diff master...HEAD --stat and inspect all changed files for secrets, response bodies, generated binaries, or untracked runtime data. Leave the branch ready for the user’s merge decision; do not merge it automatically.

