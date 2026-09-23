import { createContext, useContext } from 'react';
import type { ElementRef, DiagramNode } from '../types';

/**
 * Options a host passes to `SpecyDiagramEngine.mount()`; made available to
 * every renderer / node / edge component through context, since React Flow
 * instantiates node and edge components itself and cannot pass props.
 */
export type EngineOptions = {
  /** Fit the viewport to the diagram on mount (default true). */
  fitView?: boolean;
  /** localStorage namespace for persisted edits. Defaults to the metamodel name. */
  storagePrefix?: string;
  /**
   * Called when the user activates a node (double-click). Receives the node's
   * `data.modelRef` when present. The engine also dispatches a
   * `specy-diagram:navigate` CustomEvent (detail: { modelRef, nodeId }) on the
   * mount container, for hosts that prefer DOM events.
   */
  onNavigate?: (_ref: ElementRef | undefined, _node: DiagramNode) => void;
  /**
   * Called when the node selection changes: the most recently selected node
   * (with its `data.modelRef`), or `undefined` once nothing is selected. The
   * engine also dispatches a `specy-diagram:select` CustomEvent (detail:
   * { modelRef, nodeId }, both undefined when cleared) on the mount container.
   * Fired for user clicks and for `handle.focus()` alike.
   */
  onSelect?: (_ref: ElementRef | undefined, _node: DiagramNode | undefined) => void;
  /**
   * `false` disables editing affordances (drag, resize, reconnect, delete,
   * undo/redo, selection menu) for read-only embeds. Default true.
   */
  interactive?: boolean;
  /**
   * Wheel behaviour. `'pan'` (default for standalone embeds) pans the canvas
   * on scroll; `'page'` lets the wheel scroll the surrounding page instead —
   * use it when the diagram is one island inside a scrolling document.
   */
  wheel?: 'pan' | 'page';
  /**
   * When true, the renderer sets the container's height to the laid-out
   * diagram height (plus chrome). Meant for islands inside a scrolling page
   * whose host cannot know the diagram size up front. The host may still cap
   * it with CSS `max-height`. Default false.
   */
  autoHeight?: boolean;
  /** Show the specy.ai logo panel in the canvas corner. Default true; hosts
   *  that already carry the brand (e.g. the Navigator) pass false. */
  logo?: boolean;
  /** Internal — set by `mount()` for `handle.focus()`. */
  focusChannel?: FocusChannel;
};

/** What `handle.focus()` accepts: a node id, or the element a node's `data.modelRef` points to. */
export type FocusTarget = string | { elementId: string };

/**
 * Internal link between a mount handle and its renderer (set by `mount()`,
 * never by hosts): `focus()` calls the renderer's listener, or parks the
 * target until the renderer has mounted.
 */
export type FocusChannel = {
  /** Register the renderer's focus handler (replays a parked target); returns the unregister function. */
  attach: (_listener: (_target: FocusTarget) => boolean) => () => void;
  /** Focus now, or park the target until a renderer attaches. */
  focus: (_target: FocusTarget) => boolean;
};

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  fitView: true,
  interactive: true,
  wheel: 'pan',
};

export const EngineOptionsContext = createContext<EngineOptions>(DEFAULT_ENGINE_OPTIONS);

export function useEngineOptions(): EngineOptions {
  return useContext(EngineOptionsContext);
}
