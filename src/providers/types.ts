import type { LoadedPage } from "../browser.js";

export type DesignProviderId = "lanhu" | "figma" | "mockplus";

export interface DesignProject {
  provider: DesignProviderId;
  id: string;
  name?: string;
  thumbnailUrl?: string;
  teamId?: string;
  sourceUrl: string;
}

export interface DesignPage {
  provider: DesignProviderId;
  projectId: string;
  id: string;
  name: string;
  pageUrl: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  groupPath: string[];
  selected: boolean;
  visible?: boolean;
  warnings?: string[];
}

export interface DesignGroup {
  id: string;
  name: string;
  parentId: string | null;
  pageIds: string[];
  children: DesignGroup[];
}

export interface DesignSidebar {
  provider: DesignProviderId;
  sourceUrl: string;
  project: DesignProject;
  activePageId: string | null;
  groups: DesignGroup[];
  pages: DesignPage[];
  warnings: string[];
}

export interface DesignProvider {
  readonly id: DesignProviderId;
  matchesUrl(rawUrl: string): boolean;
  extractSidebar(input: { page: LoadedPage; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar;
}
