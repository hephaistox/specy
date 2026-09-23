import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import { assertDiagramFile, toAppState, loadDiagramFile } from './data-loader'
import { getRenderer, knownMetamodels } from './renderer-registry'
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext'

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

/** Link between a mount handle's `focus()` and its renderer (EngineOptionsContext FocusChannel). */
function createFocusChannel() {
  let listener = null;
  let pending = null;
  return {
    attach(fn) {
      listener = fn;
      if (pending !== null) {
        const target = pending;
        pending = null;
        fn(target);
      }
      return () => { if (listener === fn) listener = null; };
    },
    focus(target) {
      if (listener) return listener(target);
      pending = target;
      return true;
    },
  };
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
 * @returns {{ unmount(): void, focus(target: string | { elementId: string }): boolean }}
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

  const focusChannel = createFocusChannel();
  const engineOptions = { ...mergeOptions(opts), focusChannel };
  const root = createRoot(el);
  root.render(
    <StrictMode>
      <ReactFlowProvider>
        <EngineOptionsContext.Provider value={engineOptions}>
          <App
            diagram={diagram}
            model={model}
            containerId={el.id}
            fitView={engineOptions.fitView ?? true}
            storagePrefix={engineOptions.storagePrefix ?? model.metamodel}
          />
        </EngineOptionsContext.Provider>
      </ReactFlowProvider>
    </StrictMode>,
  );
  return {
    unmount: () => root.unmount(),
    /**
     * Select one node and frame it, opening the groups that fold it away.
     * `target` is a node id or `{ elementId }` (the node whose
     * `data.modelRef.elementId` matches). Safe to call right after mount.
     * Returns false when no such node exists (once mounted).
     */
    focus: (target) => focusChannel.focus(target),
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
