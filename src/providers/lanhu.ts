import { extractSidebar } from "../sidebar.js";
import type { DesignGroup, DesignPage, DesignSidebar } from "./types.js";
import type { LoadedPage } from "../browser.js";

function groupFrom(value: { id: string; name: string; parentId: string | null; pageIds: string[]; children: Array<{ id: string; name: string; parentId: string | null; pageIds: string[]; children: any[] }> }): DesignGroup {
  return { id: value.id, name: value.name, parentId: value.parentId, pageIds: [...value.pageIds], children: value.children.map(groupFrom) };
}

export function extractLanhuSidebar(input: { page: LoadedPage; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar {
  const summary = extractSidebar({ pageUrl: input.page.url, responses: input.page.apiResponses || [], includeThumbnails: input.includeThumbnails, includeEmptyGroups: input.includeEmptyGroups });
  const pages: DesignPage[] = summary.pages.map((page) => ({
    provider: "lanhu",
    projectId: summary.project.id,
    id: page.id,
    name: page.name,
    pageUrl: page.pageUrl,
    ...(page.thumbnailUrl ? { thumbnailUrl: page.thumbnailUrl } : {}),
    ...(page.width === undefined ? {} : { width: page.width }),
    ...(page.height === undefined ? {} : { height: page.height }),
    groupPath: [...page.groupPath],
    selected: page.selected,
  }));
  return {
    provider: "lanhu",
    sourceUrl: summary.sourceUrl,
    project: { provider: "lanhu", id: summary.project.id, ...(summary.project.name ? { name: summary.project.name } : {}), ...(summary.project.teamId ? { teamId: summary.project.teamId } : {}), sourceUrl: summary.sourceUrl },
    activePageId: summary.activePageId,
    groups: summary.groups.map(groupFrom),
    pages,
    warnings: [...summary.warnings],
  };
}
