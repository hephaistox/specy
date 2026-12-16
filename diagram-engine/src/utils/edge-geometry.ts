import type { CanvasSide } from '../types';

export type Rect = { x: number; y: number; width: number; height: number };
export type SidePair = { fromSide: CanvasSide; toSide: CanvasSide };

/**
 * Pick the handle sides of an edge between two rectangles from the vector
 * between their centres: mostly horizontal → right→left (or left→right),
 * mostly vertical → bottom→top (or top→bottom). Shared by the hand-authored
 * data files and by the aggregated edges the group projection synthesizes.
 */
export function pickSides(src: Rect, tgt: Rect): SidePair {
  const dx = tgt.x + tgt.width / 2 - (src.x + src.width / 2);
  const dy = tgt.y + tgt.height / 2 - (src.y + src.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  }
  return dy > 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}
