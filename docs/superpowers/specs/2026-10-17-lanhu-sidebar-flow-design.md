# 蓝湖页面树与开发流程连线设计规范

**日期：** 2026-10-17
**状态：** 蓝湖原图提取与缩略图连线已实测，独立合入 master

## 2026-10-20 补充要求

用户明确要求：原图、可下载、不截图替代等约束同时作为实际提取规则和验收规则。提取含缩略图的页面列表时，必须在返回前下载每页自身原图，检查 HTTP、非空、MIME、图片文件头和大小限制，并返回 URL/字节数/SHA-256 对照。任何一张缺失或失败均明确报错，不返回部分成功列表，不以截图、封面、其他页面图片、生成图或空白占位补齐。流程及上下文读取同样校验实际返回的图片；失败不得改写已有流程文件。

流程画布以页面原图作节点，添加连线后保留全部已连接节点和边，文字说明记录在本地流程文件中。当前只合并已验收的蓝湖功能，Figma、摹客保留在功能分支，等 Figma 配额恢复后完成联测再合并。

常驻 MCP 服务进程复用同一个浏览器、登录上下文和工作标签页。页面读取持有标签页期间串行排队，防止并发工具操作互相导航；资源下载复用同一上下文，不创建标签页。登录流程和独立启动的服务进程各自管理浏览器；浏览器意外退出后按需重建。

## 目标

在现有只读蓝湖 MCP 上增加两类能力：

1. 读取蓝湖设计页左侧的分组和页面树，让 AI 或用户能从重复名称的页面中按唯一 ID、缩略图和直接链接选择要开发的页面；
2. 在本地保存页面之间的开发流程连线和自然语言说明，让 AI 在实现模块时理解页面跳转、触发条件和业务上下文。

蓝湖仍只读。新增写入只发生在 MCP 配置的本地流程目录，不评论、上传、删除或修改蓝湖内容。

## 真实数据来源

蓝湖设计页加载时会请求以下同会话接口：

- `/api/project/project_sectors?project_id=<projectId>`：返回分组树及每个分组包含的页面 ID 顺序；
- `/api/project/images?...`：返回页面 ID、名称、缩略图 URL、宽高、版本 ID 等页面元数据；
- `/api/project/multi_info?...`：返回项目名称、项目 ID 和团队 ID。

浏览器监听器只保存这三个项目导航接口的 JSON 响应，用于当前工具调用；不保存其他接口的 response body，也不把 Cookie、Token 或 API body 写入日志。

页面直接链接采用蓝湖现有路由：

```text
https://lanhuapp.com/web/#/item/project/detailDetach?
  tid=<teamId>&pid=<projectId>&project_id=<projectId>&image_id=<pageId>&version_id=<versionId>
```

其中 `version_id` 在页面数据可用时加入，输入 URL 中的 hash query 和普通 query 都能解析。

## MCP 工具契约

### `lanhu_list_sidebar`

输入：

- `url: string`：蓝湖项目设计页、具体页面或分享 URL；
- `includeThumbnails?: boolean`：默认 `true`，是否返回页面缩略图 URL；
- `includeEmptyGroups?: boolean`：默认 `true`，是否保留没有页面的分组。

输出 JSON：

```ts
interface SidebarPage {
  id: string;
  name: string;
  pageUrl: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  versionId?: string;
  groupId: string;
  groupPath: string[];
  selected: boolean;
}

interface SidebarGroup {
  id: string;
  name: string;
  parentId: string | null;
  pageIds: string[];
  children: SidebarGroup[];
}

interface SidebarSummary {
  sourceUrl: string;
  stageUrl: string;
  project: { id: string; teamId?: string; name?: string };
  activePageId: string | null;
  groups: SidebarGroup[];
  pages: SidebarPage[];
  warnings: string[];
}
```

`groups` 保留左侧树的层级，`pages` 提供扁平选择列表。`pageIds` 保留蓝湖接口给出的页面顺序。页面缺少缩略图或尺寸时仍返回页面，其余字段使用 warnings 说明。

### `lanhu_connect_pages`

输入：

- `projectUrl: string`：用于刷新左侧树和确定流程文件；
- `fromPageId: string`；
- `toPageId: string`；
- `label?: string`：短标签，例如“提交”；
- `description?: string`：自然语言流程说明；
- `condition?: string`：进入目标页的条件；
- `replace?: boolean`：默认 `false`。为 `true` 时替换相同起点、终点和标签的已有边。

行为：

1. 读取当前页面树并验证两个页面 ID 属于该项目；
2. 将两个页面的最新名称、链接、缩略图和分组路径写入或更新为流程节点；
3. 创建一条本地边，重复调用保持幂等；`replace` 只替换相同端点和标签的边；
4. 原子写入流程 JSON，返回边、节点和文件绝对路径。

### `lanhu_get_flow`

输入：

- `projectUrl: string`；
- `includeSidebar?: boolean`：默认 `true`。为 `true` 时刷新页面树并把节点元数据更新到返回结果；
- `pageIds?: string[]`：可选，只返回指定页面相关的节点和边。

输出本地流程文档以及 `warnings`。流程文件不存在时返回空文档，不视为错误。

### `lanhu_get_flow_context`

输入与 `lanhu_get_flow` 相同，默认包含页面树和流程数据。

输出：

- `project`、`pages`、`groups`、`edges`；
- `mermaid`：`flowchart LR` 文本，节点标签经过 Mermaid 字符转义；
- `developmentContext`：按页面整理的简洁文本，包含页面链接、页面所属分组和入/出边的 label、description、condition；
- `warnings`。

该工具不调用模型、不猜测未声明的跳转，只把用户保存的自然语言描述整理成 AI 可读上下文。

## 本地文件格式与安全

默认目录为 `.lanhu/flows`，可通过 `LANHU_FLOW_DIR` 覆盖。文件名使用项目 ID：`.lanhu/flows/<projectId>.json`。项目 ID 只允许字母、数字、下划线和短横线；无法满足时使用稳定 SHA-256 短哈希，禁止用户输入直接形成路径。

文件格式版本为 `1`：

```ts
interface FlowDocument {
  version: 1;
  project: { id: string; teamId?: string; name?: string };
  sourceUrl: string;
  updatedAt: string;
  nodes: Array<{
    pageId: string;
    name: string;
    pageUrl: string;
    thumbnailUrl?: string;
    groupPath: string[];
  }>;
  edges: Array<{
    id: string;
    fromPageId: string;
    toPageId: string;
    label?: string;
    description?: string;
    condition?: string;
  }>;
}
```

写入流程：在同一目录创建随机临时文件，写入 UTF-8 JSON，再使用 rename 替换目标文件。读取 JSON 失败返回 `FLOW_INVALID`，并保留原文件；目录和目标文件必须经过 `assertInsideDirectory` 校验。

## 模块边界

- `src/sidebar.ts`：解析项目接口 JSON，构建分组、页面、页面链接和警告；纯函数可单测；
- `src/flow-store.ts`：流程文档类型、路径推导、读取、原子写入、节点/边幂等更新；不依赖 Playwright；
- `src/flow-context.ts`：页面过滤、边整理、Mermaid 和开发上下文文本生成；纯函数可单测；
- `src/browser.ts`：在 `LoadedPage` 内提供受限项目导航 JSON 响应；
- `src/config.ts`：增加 `LANHU_FLOW_DIR`；
- `src/server.ts`：注册四个新工具，保持现有工具行为不变；
- `.gitignore`：忽略默认 `.lanhu/` 本地运行数据；
- `README.md`：记录左侧页面选择、流程文件、连线和 AI 上下文调用示例。

## 错误模型

沿用现有结构化错误 JSON，新增：

- `SIDEBAR_UNAVAILABLE`：项目导航接口没有返回可解析数据；恢复建议是确认 URL 和权限，或重新登录；
- `PAGE_NOT_FOUND`：连线引用的页面 ID 不属于当前项目；恢复建议是先调用 `lanhu_list_sidebar` 选择页面；
- `FLOW_INVALID`：本地流程 JSON 无法解析或版本不支持；恢复建议是修复/移走该文件后重试；
- `FLOW_WRITE_FAILED`：流程文件无法原子写入；恢复建议是检查目录权限和磁盘空间。

认证缺失、页面加载失败、URL 不可信仍使用现有错误码。

## 测试与验收

单元测试覆盖：

- 解析分组层级、空分组、页面顺序和缺失页面引用；
- 从 hash query 生成 `stageUrl` 和 `detailDetach` 页面链接；
- 缩略图、尺寸和版本 ID 映射；
- 页面选择过滤、重复边幂等、`replace` 行为；
- Mermaid 转义和开发上下文文本；
- 流程目录路径安全、原子写入、无文件时的空文档和坏 JSON 错误；
- MCP 工具注册和错误返回。

真实验收使用已保存的蓝湖登录态和项目 URL：

1. `lanhu_list_sidebar` 返回左侧分组“人工智能政策”及其页面 `10`、`切图`、`9`，每项有唯一 ID、缩略图和直接页面链接；
2. 使用两个真实页面 ID 调用 `lanhu_connect_pages`，确认 `.lanhu/flows/<projectId>.json` 生成；
3. 调用 `lanhu_get_flow_context`，确认返回页面信息、自然语言边说明和 Mermaid；
4. `npm test`、`npm run build`、`git diff --check` 全部通过。
