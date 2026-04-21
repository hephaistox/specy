import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import MindmapApp from './MindmapApp'
import { loadAppState } from './data-loader'

import '@xyflow/react/dist/style.css';

import './index.css'

async function bootstrap() {
  const containerId = window.MINDMAP?.containerId ?? 'mindmap';
  const mountEl = document.getElementById(containerId);
  if (!mountEl) {
    console.error(`[specy-diagram-engine] container #${containerId} not found`);
    return;
  }

  if (window.MINDMAP?.height)    mountEl.style.height    = window.MINDMAP.height;
  if (window.MINDMAP?.minHeight) mountEl.style.minHeight = window.MINDMAP.minHeight;

  const fitView = window.MINDMAP?.fitView ?? true;

  const appState = await loadAppState();
  const diagram = appState.diagrams[0];

  createRoot(mountEl).render(
    <StrictMode>
      <ReactFlowProvider>
        <MindmapApp diagram={diagram} containerId={containerId} fitView={fitView} />
      </ReactFlowProvider>
    </StrictMode>,
  )
}

bootstrap();
