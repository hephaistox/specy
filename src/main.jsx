import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import { assertDiagramFile, toAppState, loadDiagramFile } from './data-loader'
import { getRenderer, knownMetamodels } from './renderer-registry'
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext'
import { applyLevelChanges, groupLevelsKey, isGroupLevel, levelsOf, readGroupLevels, validLevels } from './utils/group-projection'
import { layoutDeltaKeys } from './utils/auto-layout'
import { browserStore, memoryStore, readRecord, writeRecord } from './utils/view-store'

import '@xyflow/react/dist/style.css';
import './styles/ds-tokens.css';

import './index.css'

function showError(mountEl, msg) {
  mountEl.textContent = `[specy-diagram-engine] ${msg}`;
  mountEl.style.padding = '1rem';
  mountEl.style.color = '#c0392b';
  mountEl.style.fontFamily = 'ui-monospace, "Fira Code", monospace';
  mountEl.style.fontSize = '0.875rem';
  mountEl.style.lineHeight = '1.5';
  mountEl.style.background = '#fdf2f2';
  mountEl.style.border = '1px solid #f5c6c6';
  mountEl.style.borderRadius = '6px';
  mountEl.style.whiteSpace = 'pre-wrap';
}

// -- Programmatic mount API ---------------------------------------------------
// Named exports of this module become `window.SpecyDiagramEngine.*` (Vite lib
// build, IIFE named `SpecyDiagramEngine`). See docs/DERIVED-DIAGRAMS.md §1.

let instanceCounter = 0;

function resolveContainer(container) {
  const el = typeof container === 'string' ? document.getElementById(container) : container;
  if (!el || typeof el !== 'object' || el.nodeType !== 1) {
    throw new Error(
      typeof container === 'string'
        ? `container #${container} not found`
        : 'container must be an HTMLElement or an element id',
    );
  }
  return el;
}

/**
 * Link between a mount handle and its renderer (EngineOptionsContext
 * HostChannel). Until the renderer has mounted, `focus` / `setLevels` /
 * `fitView` are parked and replayed in order on `attach`; `getLevels` and
 * `getView` answer from the file, the stored view and the parked `setLevels`.
 */
function createHostChannel(initialNodes, store, storagePrefix) {
  let renderer = null;
  let parked = [];
  let nodes = initialNodes;
  const chosenBeforeMount = () => {
    let levels = readGroupLevels(store, storagePrefix);
    for (const call of parked) {
      if (call.kind === 'setLevels') levels = applyLevelChanges(nodes, levels, Object.entries(call.levels ?? {}));
    }
    return levels;
  };
  const levelsBeforeMount = () => levelsOf(nodes, chosenBeforeMount());
  const viewBeforeMount = () => {
    const ids = new Set(nodes.map((n) => n.id));
    const groups = levelsOf(nodes, {});
    const pick = (record) => Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
    return {
      positions: pick(readRecord(store, `${storagePrefix}-node-positions`)),
      sizes: pick(readRecord(store, `${storagePrefix}-node-sizes`)),
      levels: Object.fromEntries(Object.entries(chosenBeforeMount()).filter(([id]) => Object.hasOwn(groups, id))),
    };
  };
  return {
    /** `update()`: the nodes of the new version, for the answers given before mount. */
    setNodes(next) { nodes = next; },
    getView() {
      return renderer ? renderer.getView() : viewBeforeMount();
    },
    answer(id, result) {
      return renderer ? renderer.answer(id, result) : false;
    },
    markChanged(changed, flash) {
      if (renderer && changed && typeof changed === 'object') renderer.markChanged(changed, flash);
    },
    attach(next) {
      renderer = next;
      const calls = parked;
      parked = [];
      for (const call of calls) {
        if (call.kind === 'focus') next.focus(call.target);
        else if (call.kind === 'setLevels') next.setLevels(call.levels);
        else next.fitView();
      }
      return () => { if (renderer === next) renderer = null; };
    },
    focus(target) {
      if (renderer) return renderer.focus(target);
      parked.push({ kind: 'focus', target });
      return true;
    },
    setLevels(levels) {
      if (renderer) return renderer.setLevels(levels);
      parked.push({ kind: 'setLevels', levels: { ...(levels ?? {}) } });
      const groups = levelsOf(nodes, {});
      return Object.entries(levels ?? {}).some(([id, level]) => Object.hasOwn(groups, id) && isGroupLevel(level));
    },
    getLevels() {
      return renderer ? renderer.getLevels() : levelsBeforeMount();
    },
    fitView() {
      if (renderer) renderer.fitView();
      else parked.push({ kind: 'fitView' });
    },
  };
}

/**
 * The `view` mount option (docs §10), written into the mount's store instead
 * of what it held for this prefix: positions, sizes, chosen levels; edge
 * edits are dropped. Entries that are not numbers or levels are ignored.
 */
function seedView(store, storagePrefix, view) {
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const positions = {};
  for (const [id, p] of Object.entries(view?.positions ?? {})) {
    if (p && finite(p.x) && finite(p.y)) positions[id] = { x: p.x, y: p.y };
  }
  const sizes = {};
  for (const [id, s] of Object.entries(view?.sizes ?? {})) {
    if (s && finite(s.width) && finite(s.height) && s.width > 0 && s.height > 0) sizes[id] = { width: s.width, height: s.height };
  }
  const levels = validLevels(view?.levels);
  for (const key of [...layoutDeltaKeys(storagePrefix), groupLevelsKey(storagePrefix)]) store.removeItem(key);
  if (Object.keys(positions).length > 0) writeRecord(store, `${storagePrefix}-node-positions`, positions);
  if (Object.keys(sizes).length > 0) writeRecord(store, `${storagePrefix}-node-sizes`, sizes);
  if (Object.keys(levels).length > 0) writeRecord(store, groupLevelsKey(storagePrefix), levels);
}

/** `{ ...defaults, ...opts }` but an explicit `undefined` in opts keeps the default. */
function mergeOptions(opts) {
  const merged = { ...DEFAULT_ENGINE_OPTIONS };
  for (const [k, v] of Object.entries(opts ?? {})) {
    if (v !== undefined) merged[k] = v;
  }
  return merged;
}

/**
 * Mount a diagram into `container` (an element or an element id).
 *
 * @param {HTMLElement | string} container
 * @param {import('./types').DiagramFile} file
 * @param {import('./components/EngineOptionsContext').EngineOptions} [opts]
 * @returns {{ unmount(): void, focus(target: string | { elementId: string }): boolean,
 *   setLevels(levels: Record<string, 1 | 2 | 3>): boolean, getLevels(): Record<string, 1 | 2 | 3>, fitView(): void,
 *   update(file: import('./types').DiagramFile, opts?: { changed?: Record<string, true | string[]> }): void,
 *   getView(): import('./components/EngineOptionsContext').DiagramView,
 *   answer(id: string, answer: import('./editing').EditAnswer): boolean, setEdit(on: boolean): void }}
 *
 * Throws (after rendering the error block into the container) when the file
 * is invalid or `file.model.metamodel` has no registered renderer.
 */
export function mount(container, file, opts = {}) {
  const el = resolveContainer(container);
  if (!el.id) el.id = `specy-diagram-${++instanceCounter}`;

  let appState;
  try {
    assertDiagramFile(file);
    appState = toAppState(file);
  } catch (e) {
    console.error('[specy-diagram-engine] invalid diagram file:', e);
    showError(el, (e && e.message) || String(e));
    throw e;
  }

  const model = appState.models[0];
  const diagram = appState.diagrams[0];
  const App = getRenderer(model.metamodel);
  if (!App) {
    const msg = `Unknown metamodel "${model.metamodel}". Known: ${knownMetamodels().join(', ')}`;
    console.error(`[specy-diagram-engine] ${msg}`);
    showError(el, msg);
    throw new Error(msg);
  }

  const merged = mergeOptions(opts);
  const storagePrefix = merged.storagePrefix ?? model.metamodel;
  // Where the reader's edits live (docs §10): localStorage, or memory with
  // `persist: false` — and for a read-only embed given a view, which must not
  // write it into the browser.
  const store = merged.persist === false || (merged.view && merged.interactive === false) ? memoryStore() : browserStore;
  if (merged.view) seedView(store, storagePrefix, merged.view);
  const hostChannel = createHostChannel(diagram.nodes, store, storagePrefix);
  let engineOptions = { ...merged, hostChannel, viewStore: store };
  const root = createRoot(el);
  let current = { model, diagram };
  let alive = true;
  const render = () => root.render(
    <StrictMode>
      <ReactFlowProvider>
        <EngineOptionsContext.Provider value={engineOptions}>
          <App
            diagram={current.diagram}
            model={current.model}
            containerId={el.id}
            fitView={engineOptions.fitView ?? true}
            storagePrefix={storagePrefix}
          />
        </EngineOptionsContext.Provider>
      </ReactFlowProvider>
    </StrictMode>,
  );
  render();
  // Every method is safe to call right after mount (see createHostChannel).
  return {
    unmount: () => {
      alive = false;
      root.unmount();
    },
    /**
     * Redraw a new version of the same diagram in place (docs §10): nodes and
     * edges are matched by id and keep their placement, selection and fold
     * level; the viewport does not move. `file.model.id` and `metamodel` must
     * be the mounted ones — another model is a remount — else it throws, as it
     * does for an invalid file, and nothing changes. `opts.changed`
     * (`{ [nodeId]: true | rowKeys[] }`, row keys = row paths) is marked for a moment.
     */
    // `opts.changed` (`{ [nodeId]: true | rowKeys[] }`): what this version changed, marked for a moment (docs §11).
    update: (next, updateOpts) => {
      if (!alive) throw new Error('[specy-diagram-engine] update() after unmount(): mount the diagram again');
      assertDiagramFile(next);
      const state = toAppState(next);
      const nextModel = state.models[0];
      const nextDiagram = state.diagrams[0];
      if (nextModel.id !== current.model.id || nextModel.metamodel !== current.model.metamodel) {
        throw new Error(
          `[specy-diagram-engine] update() redraws the same diagram: this mount draws model "${current.model.id}" ` +
            `(${current.model.metamodel}), the file is "${nextModel.id}" (${nextModel.metamodel}). ` +
            'Another model is a remount: unmount() then mount().',
        );
      }
      current = { model: nextModel, diagram: nextDiagram };
      hostChannel.setNodes(nextDiagram.nodes);
      // Before the render: the changed nodes are also what the update keeps on screen (docs §10);
      // a file at a timeline step marks its own changes, lastingly (docs §12), so they do not flash.
      hostChannel.markChanged((updateOpts && updateOpts.changed) || {}, !nextDiagram.step);
      render();
    },
    /**
     * The host's answer to an edit request (docs §11): `{ done: true }` (an
     * update follows), `{ refused: 'a sentence' }`, shown in place, or
     * `{ cancelled: true }` (nothing to do: back to rest, no sentence). False
     * when no request of that id waits.
     */
    answer: (id, result) => hostChannel.answer(id, result),
    /**
     * Turn editing on or off on the mounted diagram, as the `edit` option
     * (docs §12: a timeline shows its earlier steps with editing off). Off
     * closes the open editor and drops the waiting requests.
     */
    setEdit: (on) => {
      if (!alive || !!engineOptions.edit === !!on) return;
      engineOptions = { ...engineOptions, edit: !!on };
      render();
    },
    /** The reader's arrangement — positions, sizes, chosen levels (docs §10). */
    getView: () => hostChannel.getView(),
    /**
     * Select one node and frame it, opening the groups that fold it away.
     * `target` is a node id or `{ elementId }` (the node whose
     * `data.modelRef.elementId` matches). Returns false when no such node
     * exists (once mounted).
     */
    focus: (target) => hostChannel.focus(target),
    /**
     * Set the fold level (1 | 2 | 3) of one or several groups, `{ [nodeId]: level }`:
     * each entry does what that group's control does, but the call is one fold
     * change, so one re-layout; a level the call sets wins over the opening an
     * entry implies for its enclosing groups. Unknown ids and invalid levels
     * are ignored; returns false when none of the ids is a group.
     */
    setLevels: (levels) => hostChannel.setLevels(levels),
    /** The level every group is set to, `{ [nodeId]: 1 | 2 | 3 }`. */
    getLevels: () => hostChannel.getLevels(),
    /** Frame the whole diagram (also after a re-layout still under way). */
    fitView: () => hostChannel.fitView(),
  };
}

export { knownMetamodels };

// -- Legacy auto-bootstrap ----------------------------------------------------
// `window.SPECY_DIAGRAM` + `#diagram` (or `containerId`) keeps working; it is
// just `mount()` called at load time with the data-loader's resolved file.

async function bootstrap() {
  const cfg = window.SPECY_DIAGRAM;
  const containerId = cfg?.containerId ?? 'diagram';
  const mountEl = document.getElementById(containerId);
  if (!mountEl) {
    console.error(`[specy-diagram-engine] container #${containerId} not found`);
    return;
  }

  if (cfg?.height)    mountEl.style.height    = cfg.height;
  if (cfg?.minHeight) mountEl.style.minHeight = cfg.minHeight;

  let file;
  try {
    file = await loadDiagramFile();
  } catch (e) {
    console.error('[specy-diagram-engine] data load failed:', e);
    showError(mountEl, (e && e.message) || String(e));
    return;
  }

  try {
    mount(mountEl, file, { fitView: cfg?.fitView ?? true });
  } catch {
    // mount() has already rendered the error block and logged it.
  }
}

function shouldAutoBootstrap() {
  return window.SPECY_DIAGRAM !== undefined || document.getElementById('diagram') !== null;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { if (shouldAutoBootstrap()) bootstrap(); }, { once: true });
  } else if (shouldAutoBootstrap()) {
    bootstrap();
  }
}
