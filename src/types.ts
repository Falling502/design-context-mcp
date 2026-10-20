export type AssetKind = "image" | "svg" | "font" | "background" | "other";
export type AssetSource = "img" | "svg" | "css-background" | "link" | "network";

export interface AssetResponseRecord {
  url: string;
  status: number;
  contentType?: string;
  bytes?: number;
}

export interface AssetSummary {
  id: string;
  url: string;
  kind: AssetKind;
  mimeType?: string;
  width?: number;
  height?: number;
  bytes?: number;
  source: AssetSource;
  downloadable: boolean;
  warnings?: string[];
}

export interface AssetExtractionInput {
  html: string;
  performanceUrls: string[];
  responses: AssetResponseRecord[];
  assetMimeTypes?: Record<string, string>;
}

export interface PageLink {
  href: string;
  text: string;
}

export interface PageDomInput {
  url: string;
  title: string;
  text: string;
  links: PageLink[];
  viewport: { width: number; height: number };
  assets: AssetSummary[];
  maxTextLength?: number;
  warnings?: string[];
}

export interface PageSummary {
  url: string;
  title: string;
  pageId: string | null;
  viewport: { width: number; height: number };
  text: string;
  links: PageLink[];
  assets: AssetSummary[];
  warnings: string[];
}

export interface ApiJsonResponse {
  url: string;
  status: number;
  contentType?: string;
  json: unknown;
}

export interface SidebarPage {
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

export interface SidebarGroup {
  id: string;
  name: string;
  parentId: string | null;
  pageIds: string[];
  children: SidebarGroup[];
}

export interface SidebarSummary {
  sourceUrl: string;
  stageUrl: string;
  project: { id: string; teamId?: string; name?: string };
  activePageId: string | null;
  groups: SidebarGroup[];
  pages: SidebarPage[];
  warnings: string[];
}
