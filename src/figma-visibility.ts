import type { HiddenReason, LayerVisibility } from "./types.js";

export interface VisibilityNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  children?: VisibilityNode[];
}

export function findFigmaPath(root: VisibilityNode, id: string): VisibilityNode[] | undefined {
  if (root.id === id) return [root];
  for (const child of root.children || []) {
    const path = findFigmaPath(child, id);
    if (path) return [root, ...path];
  }
}

// Keep original node JSON untouched. The index explains inherited visibility
// separately, including the exact ancestor which hides an otherwise visible node.
export function classifyFigmaLayers(root: VisibilityNode, ancestors: VisibilityNode[] = []): Map<string, LayerVisibility> {
  const layers = new Map<string, LayerVisibility>();
  const reason = (node: VisibilityNode, code: HiddenReason["code"]): HiddenReason => ({ code, nodeId: node.id, nodeName: node.name, nodeType: node.type });
  const walk = (node: VisibilityNode, parents: HiddenReason[]) => {
    const hiddenReasons = [...parents, ...(node.visible === false ? [reason(node, "self-hidden")] : [])];
    layers.set(node.id, {
      nodeId: node.id, nodeName: node.name, nodeType: node.type,
      ...(typeof node.visible === "boolean" ? { ownVisible: node.visible } : {}),
      effectiveVisible: hiddenReasons.length === 0,
      usage: hiddenReasons.length ? "hidden-reserve" : "current-page", hiddenReasons,
    });
    const inherited = hiddenReasons.map(item => ({ ...item, code: "ancestor-hidden" as const }));
    for (const child of node.children || []) walk(child, inherited);
  };
  walk(root, ancestors.filter(node => node.visible === false).map(node => reason(node, "ancestor-hidden")));
  return layers;
}
