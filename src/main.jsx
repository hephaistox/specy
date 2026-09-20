import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import { loadAppState } from './data-loader'
import { getRenderer, knownMetamodels } from './renderer-registry'

import '@xyflow/react/dist/style.css';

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

async function bootstrap() {
  const containerId = window.SPECY_DIAGRAM?.containerId ?? 'diagram';
  const mountEl = document.getElementById(containerId);
  if (!mountEl) {
    console.error(`[specy-diagram-engine] container #${containerId} not found`);
    return;
  }

  if (window.SPECY_DIAGRAM?.height)    mountEl.style.height    = window.SPECY_DIAGRAM.height;
  if (window.SPECY_DIAGRAM?.minHeight) mountEl.style.minHeight = window.SPECY_DIAGRAM.minHeight;

  const fitView = window.SPECY_DIAGRAM?.fitView ?? true;

  let appState;
  try {
    appState = await loadAppState();
  } catch (e) {
    console.error('[specy-diagram-engine] data load failed:', e);
    showError(mountEl, (e && e.message) || String(e));
    return;
  }

  const model = appState.models[0];
  const diagram = appState.diagrams[0];
  const metamodelName = model?.metamodel;

  const App = metamodelName ? getRenderer(metamodelName) : null;
  if (!App) {
    const known = knownMetamodels().join(', ');
    const msg = `Unknown metamodel "${metamodelName ?? '(undefined)'}". Known: ${known}`;
    console.error(`[specy-diagram-engine] ${msg}`);
    showError(mountEl, msg);
    return;
  }

  createRoot(mountEl).render(
    <StrictMode>
      <ReactFlowProvider>
        <App
          diagram={diagram}
          model={model}
          containerId={containerId}
          fitView={fitView}
          storagePrefix={metamodelName}
        />
      </ReactFlowProvider>
    </StrictMode>,
  )
}

bootstrap();
