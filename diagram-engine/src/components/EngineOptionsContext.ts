import { createContext, useContext } from 'react';
import type { ElementRef, DiagramNode, GroupLevel } from '../types';
import { browserStore, type ViewStore } from '../utils/view-store';
import type { EditAnswer, EditRequest } from '../editing';
import type { InjectRequest, InvokeRequest, MenuAnswer, MenuRequest, RunAnswer, StepRequest } from '../running';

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
   * Called when the fold level of one or more groups changes, whoever changed
   * it: a group's `1 | 2 | 3` control or menu, the top-right `Groups` panel,
   * `handle.focus()` opening the groups around its target, `handle.setLevels()`.
   * Receives the level every group is now set to (as `handle.getLevels()`)
   * and the ids of the groups whose level changed. The engine also dispatches
   * a `specy-diagram:levels` CustomEvent (detail: { levels, changed }) on the
   * mount container. The initial levels are not reported.
   */
  onLevelsChange?: (_levels: Record<string, GroupLevel>, _changed: string[]) => void;
  /**
   * `false` disables editing affordances (drag, resize, reconnect, delete,
   * undo/redo, selection menu) for read-only embeds. Default true.
   */
  interactive?: boolean;
  /**
   * Whether nodes and edges can be selected by click (`onSelect`, the
   * `specy-diagram:select` event, the selected outline). Defaults to
   * `interactive`; `true` on a read-only embed gives the host a selection
   * without any edit gesture, and nothing is persisted.
   */
  selectable?: boolean;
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
  /** Draw the overview minimap, in the renderers that have one (domain-class,
   *  domain-instance). Default true; false for hosts that give their own map. */
  minimap?: boolean;
  /** Draw the edge legend panel, in the renderers that have one (domain-class,
   *  domain-instance). Default true; false for hosts that give their own or
   *  have no room (a narrow pane). */
  legend?: boolean;
  /**
   * `false`: the engine never reads or writes the browser's localStorage; it
   * keeps the reader's edits in memory for the life of the mount, and the
   * host stores the view (`view`, `onViewChange`, docs §10). Default true.
   */
  persist?: boolean;
  /** The initial view, applied instead of what localStorage holds (docs §10). Read by `mount()`. */
  view?: DiagramView;
  /** Called, debounced (once per gesture), when the view changes (docs §10). */
  onViewChange?: (_view: DiagramView) => void;
  /**
   * `true`: the reader edits the instances (docs §11): row editors, a
   * reference's end dragged onto another card, declared edit actions, the
   * Delete key — every one a request to the host, nothing changed locally.
   * Default false (the reader arranges only). Ignored when not interactive.
   */
  edit?: boolean;
  /** Receives every edit request (docs §11); may return or resolve to the answer. */
  onEdit?: (_request: EditRequest) => void | EditAnswer | Promise<EditAnswer | void>;
  /**
   * Running the model from the diagram (docs §13), when the file carries
   * `diagram.run`: an operation invoked on a card (or a creating one), the
   * next step due, a run until nothing is due. Each may return or resolve to
   * the answer, or be answered later with `handle.answer(id, answer)`.
   */
  onInvoke?: (_request: InvokeRequest) => void | RunAnswer | Promise<RunAnswer | void>;
  onStep?: (_request: StepRequest) => void | RunAnswer | Promise<RunAnswer | void>;
  onRunUntilQuiet?: (_request: StepRequest) => void | RunAnswer | Promise<RunAnswer | void>;
  /** Run what the generator's history left undone (docs §13, `run.undone`), by the reader's choice. */
  onRunUndone?: (_request: StepRequest) => void | RunAnswer | Promise<RunAnswer | void>;
  /** An external event the reader injects (docs §13, `diagram.run.inject`). */
  onInject?: (_request: InjectRequest) => void | RunAnswer | Promise<RunAnswer | void>;
  /** A card's operation menu, asked when the reader opens it (docs §13, `data.askOperations`). */
  onMenu?: (_request: MenuRequest) => void | MenuAnswer | Promise<MenuAnswer | void>;
  /** Internal — set by `mount()`: where the reader's edits are kept (localStorage or memory). */
  viewStore?: ViewStore;
  /** Internal — set by `mount()` for the handle's `focus` / `setLevels` / `getLevels` / `fitView`. */
  hostChannel?: HostChannel;
};

/** What `handle.focus()` accepts: a node id, or the element a node's `data.modelRef` points to. */
export type FocusTarget = string | { elementId: string };

/** What the renderer answers to the mount handle (docs/DERIVED-DIAGRAMS.md §1). */
export type HostRenderer = {
  /** Select one node and frame it, opening the groups that fold it away; false when no such node. */
  focus: (_target: FocusTarget) => boolean;
  /** Set the level of several groups as one fold change; false when none of the ids is a group. */
  setLevels: (_levels: Record<string, GroupLevel>) => boolean;
  /** The level every group is set to. */
  getLevels: () => Record<string, GroupLevel>;
  /** Frame the whole diagram; re-layouts keep framing it until the user moves the view. */
  fitView: () => void;
  /** The reader's arrangement: positions, sizes, chosen levels (docs §10). */
  getView: () => DiagramView;
  /** The host's answer to an edit request (docs §11); false when none of that id waits. */
  answer: (_id: string, _answer: EditAnswer | RunAnswer | MenuAnswer) => boolean;
  /** What the coming update changed (docs §10–§12): kept on screen first, and marked for a moment unless `flash` is false. */
  markChanged: (_changed: Record<string, true | string[]>, _flash?: boolean) => void;
};

/** How the reader arranged a diagram (docs §10) — a generation's `view` positions / sizes / levels. */
export type DiagramView = {
  positions: Record<string, { x: number; y: number }>;
  sizes: Record<string, { width: number; height: number }>;
  levels: Record<string, GroupLevel>;
};

/**
 * Internal link between a mount handle and its renderer (set by `mount()`,
 * never by hosts): the handle calls the attached renderer, or parks its calls
 * until the renderer has mounted and replays them, in order, on `attach`.
 */
export type HostChannel = {
  /** Register the renderer (replays the parked calls); returns the unregister function. */
  attach: (_renderer: HostRenderer) => () => void;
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

/** Where this diagram keeps the reader's edits: the mount's store, else localStorage (dev pages). */
export function useViewStore(): ViewStore {
  return useContext(EngineOptionsContext).viewStore ?? browserStore;
}
