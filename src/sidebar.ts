import type { ApiJsonResponse, SidebarGroup, SidebarPage, SidebarSummary } from "./types.js";

interface SidebarInput {
  pageUrl: string;
  responses: ApiJsonResponse[];
  includeThumbnails?: boolean;
  includeEmptyGroups?: boolean;
}

interface RawSector {
  id: string;
  parent_id?: string | null;
  name?: string;
  order?: number;
  images?: string[];
}

interface RawImage {
  id: string;
  name?: string;
  url?: string;
  width?: number;
  height?: number;
  latest_version?: string;
}

const PROJECT_SECTORS_PATH = "/api/project/project_sectors";
const PROJECT_IMAGES_PATH = "/api/project/images";
const PROJECT_INFO_PATH = "/api/project/multi_info";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function pathname(value: string): string | undefined {
  try {
    return new URL(value).pathname;
  } catch {
    return undefined;
  }
}

function responseFor(responses: ApiJsonResponse[], path: string): unknown {
  return responses.find((response) => response.status >= 200 && response.status < 300 && pathname(response.url) === path)?.json;
}

function routeQuery(rawUrl: string): URLSearchParams {
  const url = new URL(rawUrl);
  const result = new URLSearchParams(url.search);
  const hashQuery = url.hash.split("?")[1];
  if (hashQuery) {
    for (const [key, value] of new URLSearchParams(hashQuery)) result.set(key, value);
  }
  return result;
}

function routeOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return "https://lanhuapp.com";
  }
}

function queryAlias(query: URLSearchParams, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = stringValue(query.get(key));
    if (value) return value;
  }
  return undefined;
}

export function buildStageUrl(rawUrl: string, projectId: string, teamId?: string): string {
  const sourceQuery = routeQuery(rawUrl);
  const query = new URLSearchParams();
  query.set("pid", projectId);
  if (teamId) query.set("tid", teamId);
  const see = stringValue(sourceQuery.get("see"));
  if (see) query.set("see", see);
  return `${routeOrigin(rawUrl)}/web/#/item/project/stage?${query.toString()}`;
}

export function buildPageUrl(rawUrl: string, projectId: string, teamId: string | undefined, pageId: string, versionId?: string): string {
  const query = new URLSearchParams();
  if (teamId) query.set("tid", teamId);
  query.set("pid", projectId);
  query.set("project_id", projectId);
  query.set("image_id", pageId);
  if (versionId) query.set("version_id", versionId);
  return `${routeOrigin(rawUrl)}/web/#/item/project/detailDetach?${query.toString()}`;
}

function sectorsFrom(value: unknown): RawSector[] {
  if (!isRecord(value) || !isRecord(value.data) || !Array.isArray(value.data.sectors)) return [];
  return value.data.sectors.flatMap((item) => {
    if (!isRecord(item) || !stringValue(item.id)) return [];
    return [{
      id: stringValue(item.id)!,
      parent_id: stringValue(item.parent_id) || null,
      name: stringValue(item.name) || stringValue(item.id),
      order: numberValue(item.order) ?? 0,
      images: Array.isArray(item.images) ? item.images.filter((id): id is string => typeof id === "string") : [],
    }];
  });
}

function imagesFrom(value: unknown): RawImage[] {
  if (!isRecord(value) || !isRecord(value.data) || !Array.isArray(value.data.images)) return [];
  return value.data.images.flatMap((item) => {
    if (!isRecord(item) || !stringValue(item.id)) return [];
    return [{
      id: stringValue(item.id)!,
      name: stringValue(item.name) || stringValue(item.id),
      url: stringValue(item.url),
      width: numberValue(item.width),
      height: numberValue(item.height),
      latest_version: stringValue(item.latest_version),
    }];
  });
}

function projectFrom(values: { pageUrl: string; query: URLSearchParams; info: unknown; images: unknown }): { id: string; teamId?: string; name?: string } {
  const info = isRecord(values.info) && isRecord(values.info.result) ? values.info.result : isRecord(values.info) && isRecord(values.info.data) ? values.info.data : {};
  const imageData = isRecord(values.images) && isRecord(values.images.data) ? values.images.data : {};
  const id = stringValue(info.id) || stringValue(imageData.id) || queryAlias(values.query, "pid", "project_id") || "";
  const teamId = stringValue(info.team_id) || queryAlias(values.query, "tid", "team_id");
  const name = stringValue(info.name) || stringValue(imageData.name);
  return { id, ...(teamId ? { teamId } : {}), ...(name ? { name } : {}) };
}

export function extractSidebar(input: SidebarInput): SidebarSummary {
  const query = routeQuery(input.pageUrl);
  const sectorsJson = responseFor(input.responses, PROJECT_SECTORS_PATH);
  const imagesJson = responseFor(input.responses, PROJECT_IMAGES_PATH);
  const infoJson = responseFor(input.responses, PROJECT_INFO_PATH);
  const project = projectFrom({ pageUrl: input.pageUrl, query, info: infoJson, images: imagesJson });
  const warnings: string[] = [];
  if (!sectorsJson) warnings.push("project_sectors response missing");
  if (!imagesJson) warnings.push("project images response missing");
  if (!project.id) warnings.push("project ID missing");
  if (!project.teamId) warnings.push("team ID missing");

  const rawSectors = sectorsFrom(sectorsJson);
  const rawImages = imagesFrom(imagesJson);
  const imageMap = new Map(rawImages.map((image) => [image.id, image]));
  const assigned = new Map<string, string>();
  const duplicateIds = new Set<string>();
  for (const sector of rawSectors) {
    for (const imageId of sector.images || []) {
      if (!imageMap.has(imageId)) warnings.push(`sector ${sector.id} references missing page ${imageId}`);
      if (assigned.has(imageId)) duplicateIds.add(imageId);
      else assigned.set(imageId, sector.id);
    }
  }
  for (const id of duplicateIds) warnings.push(`page ${id} appears in multiple groups`);

  const activePageId = queryAlias(query, "image_id", "focusItem", "imgId") || null;
  const includeThumbnails = input.includeThumbnails !== false;
  const includeEmptyGroups = input.includeEmptyGroups !== false;
  const sectorMap = new Map(rawSectors.map((sector) => [sector.id, sector]));
  const childrenByParent = new Map<string, RawSector[]>();
  for (const sector of rawSectors) {
    const parent = sector.parent_id || "";
    const children = childrenByParent.get(parent) || [];
    children.push(sector);
    childrenByParent.set(parent, children);
  }
  for (const children of childrenByParent.values()) children.sort((a, b) => (a.order || 0) - (b.order || 0));

  const groupsById = new Map<string, SidebarGroup>();
  const makeGroup = (sector: RawSector): SidebarGroup => {
    const children = (childrenByParent.get(sector.id) || []).map(makeGroup);
    const pageIds = (sector.images || []).filter((id) => imageMap.has(id));
    const group: SidebarGroup = { id: sector.id, name: sector.name || sector.id, parentId: sector.parent_id || null, pageIds, children };
    groupsById.set(group.id, group);
    return group;
  };
  const groups = (childrenByParent.get("") || []).map(makeGroup);
  const unassignedIds = rawImages.map((image) => image.id).filter((id) => !assigned.has(id));
  if (unassignedIds.length || (includeEmptyGroups && rawSectors.length === 0)) {
    const unassigned: SidebarGroup = { id: "unassigned", name: "未分组", parentId: null, pageIds: unassignedIds, children: [] };
    groups.push(unassigned);
    groupsById.set(unassigned.id, unassigned);
  }
  if (!includeEmptyGroups) {
    const keep = (group: SidebarGroup): boolean => {
      group.children = group.children.filter(keep);
      return group.pageIds.length > 0 || group.children.length > 0;
    };
    for (let index = groups.length - 1; index >= 0; index -= 1) if (!keep(groups[index])) groups.splice(index, 1);
  }

  const groupPath = new Map<string, string[]>();
  const visit = (group: SidebarGroup, path: string[]) => {
    groupPath.set(group.id, [...path, group.name]);
    for (const child of group.children) visit(child, [...path, group.name]);
  };
  for (const group of groups) visit(group, []);
  const pages: SidebarPage[] = rawImages.map((image) => {
    const groupId = assigned.get(image.id) || "unassigned";
    const group = groupsById.get(groupId);
    const pagePath = groupPath.get(groupId) || [group?.name || "未分组"];
    const pageUrl = project.id ? buildPageUrl(input.pageUrl, project.id, project.teamId, image.id, image.latest_version) : input.pageUrl;
    return {
      id: image.id,
      name: image.name || image.id,
      pageUrl,
      ...(includeThumbnails && image.url ? { thumbnailUrl: image.url } : {}),
      ...(image.width === undefined ? {} : { width: image.width }),
      ...(image.height === undefined ? {} : { height: image.height }),
      ...(image.latest_version ? { versionId: image.latest_version } : {}),
      groupId,
      groupPath: pagePath,
      selected: image.id === activePageId,
    };
  });
  return {
    sourceUrl: input.pageUrl,
    stageUrl: project.id ? buildStageUrl(input.pageUrl, project.id, project.teamId) : input.pageUrl,
    project,
    activePageId,
    groups,
    pages,
    warnings,
  };
}

export function isProjectNavigationApi(rawUrl: string): boolean {
  const path = pathname(rawUrl);
  return path === PROJECT_SECTORS_PATH || path === PROJECT_IMAGES_PATH || path === PROJECT_INFO_PATH;
}
