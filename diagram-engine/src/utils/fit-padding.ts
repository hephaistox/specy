import type { FitViewOptions } from '@xyflow/react';

/**
 * A fit padding given as a ratio (0.3), as the percentage of the pane React
 * Flow 13 reads: it takes a bare number as pixels, where 12 framed the bounds
 * grown by that ratio. Any other padding is left as it is.
 */
export function ratioPadding(options: FitViewOptions): FitViewOptions {
  const p = options.padding;
  return typeof p === 'number' ? { ...options, padding: percentOf(p) } : options;
}

/** The side a ratio `p` leaves, in percent of the pane: 0.1 is 4.55%, 1 is 25%. */
export const percentOf = (p: number): `${number}%` => `${Number(((1 - 1 / (1 + p)) * 50).toFixed(4))}%`;
