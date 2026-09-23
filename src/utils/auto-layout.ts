import { layoutDiagram, type LayoutHint, type Measure } from '../layout';
import type { Diagram, DiagramNode } from '../types';
import { collectGroups, displayStateOf, projectNodes, withSize, type LevelMap } from './group-projection';

/**
 * Auto layout of derived diagrams (a `layout` hint, nodes without positions),
 * the half of it that is pure data; `DiagramRenderer` owns the lifecycle.
 *
 * - `seedLayout` runs before React Flow has measured anything: every group
 *   open (so every node gets a position and every group an open size), then
 *   again at the current fold levels. Leaves keep no height: React Flow
 *   measures them from their content.
 * - `relayoutBase` runs after measurement and on every fold-level change: it
 *   lays out the *projected* graph (folded boxes, compact members, hidden
 *   members skipped) with the measured leaf sizes and writes positions and
 *   open group sizes back into the base nodes. A folded group keeps its open
 *   size in the base state (the projection draws it folded).
 */

export function seedLayout(diagram: Diagram, levels: LevelMap): DiagramNode[] {
  const hint: LayoutHint = diagram.layout ?? {};
  const open = layoutDiagram(diagram, hint, undefined, { writeLeafSizes: false }).diagram.nodes;
  const display = displayStateOf(open, levels);
  const allOpen = [...display.values()].every((d) => d === 'full');
  return allOpen ? open : relayoutBase(open, diagram, levels);
}

export function relayoutBase(
  base: DiagramNode[],
  diagram: Diagram,
  levels: LevelMap,
  measure?: Measure,
): DiagramNode[] {
  const hint: LayoutHint = diagram.layout ?? {};
  const projected = projectNodes(base, levels);
  const laid = layoutDiagram(
    { ...diagram, nodes: projected },
    hint,
    measure,
    { writeLeafSizes: false, ignorePositions: true },
  ).diagram.nodes;
  const laidById = new Map(laid.map((n) => [n.id, n]));
  const display = displayStateOf(base, levels);
  const { childrenOf } = collectGroups(base);

  let changed = false;
  const next = base.map((n) => {
    const l = laidById.get(n.id);
    if (!l) return n;
    const d = display.get(n.id);
    if (d === 'hidden') {
      if (n.position) return n;
      changed = true;
      return { ...n, position: l.position };
    }
    let out = n;
    if (!n.position || Math.abs(n.position.x - l.position.x) > 0.5 || Math.abs(n.position.y - l.position.y) > 0.5) {
      out = { ...out, position: l.position };
    }
    if (d === 'full' && childrenOf.has(n.id) && typeof l.width === 'number' && typeof l.height === 'number') {
      const w = typeof n.width === 'number' ? n.width : undefined;
      const h = typeof n.height === 'number' ? n.height : undefined;
      if (w === undefined || h === undefined || Math.abs(w - l.width) > 0.5 || Math.abs(h - l.height) > 0.5) {
        out = withSize(out, l.width, l.height);
      }
    }
    if (out !== n) changed = true;
    return out;
  });
  return changed ? next : base;
}

/** Keys of the user's layout edits (see `DiagramRenderer` persistence). */
export function layoutDeltaKeys(storagePrefix: string): string[] {
  return ['node-positions', 'node-sizes', 'edge-points', 'edge-connections'].map((k) => `${storagePrefix}-${k}`);
}

export function hasSavedPositions(storagePrefix: string): boolean {
  try {
    const raw = JSON.parse(localStorage.getItem(`${storagePrefix}-node-positions`) || '{}') as Record<string, unknown>;
    return Object.keys(raw).length > 0;
  } catch {
    return false;
  }
}

/**
 * Freeze an auto-laid-out diagram once the user edits it by hand: persist the
 * position of every node and the size of every group, so a reload reproduces
 * exactly what was on screen (the measured layout is not otherwise stored).
 */
export function persistLayout(storagePrefix: string, nodes: DiagramNode[]): void {
  const posKey = `${storagePrefix}-node-positions`;
  const sizeKey = `${storagePrefix}-node-sizes`;
  const positions = JSON.parse(localStorage.getItem(posKey) || '{}') as Record<string, { x: number; y: number }>;
  const sizes = JSON.parse(localStorage.getItem(sizeKey) || '{}') as Record<string, { width: number; height: number }>;
  const { childrenOf } = collectGroups(nodes);
  for (const n of nodes) {
    if (!n.position) continue;
    positions[n.id] = { x: n.position.x, y: n.position.y };
    if (childrenOf.has(n.id) && typeof n.width === 'number' && typeof n.height === 'number' && !sizes[n.id]) {
      sizes[n.id] = { width: n.width, height: n.height };
    }
  }
  localStorage.setItem(posKey, JSON.stringify(positions));
  localStorage.setItem(sizeKey, JSON.stringify(sizes));
}
