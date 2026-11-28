import type { AssetSummary, LayerVisibility } from "./types.js";

export interface BackgroundImageLayer {
  nodeId: string;
  fillIndex: number;
  imageHash?: string;
  sourceUrl?: string;
  scaleMode?: string;
  opacity?: number;
  sha256?: string;
  origin: "node-fill" | "backmost-covering-child";
}
export interface CardBackground {
  priority: "image";
  images: BackgroundImageLayer[];
  fallbackColor?: string;
  replacementAllowed: false;
  layerOrder: "original-node-and-fill-order";
}
export function cardBackground(node: any, visibility: Map<string, LayerVisibility>, assets: AssetSummary[] = []): CardBackground | undefined {
  if (visibility.get(node.id)?.usage !== "current-page" || node.opacity === 0 || !["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE", "COMPONENT_SET"].includes(node.type)) return;
  const enabled = (fill: any) => fill.visible !== false && fill.opacity !== 0;
  const imagesFor = (owner: any, origin: BackgroundImageLayer["origin"]) => (Array.isArray(owner.fills) ? owner.fills : []).flatMap((fill: any, fillIndex: number) => {
    if (!enabled(fill) || fill.type !== "IMAGE") return [];
    const imageHash = typeof fill.imageHash === "string" ? fill.imageHash : typeof fill.imageRef === "string" ? fill.imageRef : undefined;
    const source = assets.find(asset => {
      if (asset.nodeId !== owner.id || asset.resourceRole !== "image-fill" || asset.usage === "hidden-reserve") return false;
      try { return imageHash && new URL(asset.url).searchParams.get("hash") === imageHash; } catch { return false; }
    });
    return [{ nodeId: owner.id, fillIndex, imageHash, sourceUrl: source?.url, scaleMode: fill.scaleMode, opacity: fill.opacity, origin }];
  });
  const images = imagesFor(node, "node-fill");
  // Only an actual first-painted full-size child is a background candidate.
  // Names such as "background" and nearby thumbnails are not evidence.
  const child = node.itemReverseZIndex !== true && node.children?.find((child: any) => visibility.get(child.id)?.usage === "current-page" && child.opacity !== 0);
  const covers = child && node.width > 0 && node.height > 0 && ["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE"].includes(child.type) && (!child.rotation || Math.abs(child.rotation) < 0.01) && [child.x, child.y, child.width, child.height].every(Number.isFinite) && Math.abs(child.x) < 1 && Math.abs(child.y) < 1 && Math.abs(child.width - node.width) < 1 && Math.abs(child.height - node.height) < 1;
  if (covers) images.push(...imagesFor(child, "backmost-covering-child"));
  if (!images.length) return;
  const solid = (Array.isArray(node.fills) ? node.fills : []).filter((fill: any) => enabled(fill) && fill.type === "SOLID" && (fill.opacity === undefined || fill.opacity === 1));
  const color = solid[0]?.color;
  const fallbackColor = color && [color.r, color.g, color.b].every(Number.isFinite) ? `rgb(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)})` : undefined;
  return { priority: "image", images, ...(fallbackColor ? { fallbackColor } : {}), replacementAllowed: false, layerOrder: "original-node-and-fill-order" };
}
