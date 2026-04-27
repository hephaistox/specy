import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './index.css';
import MindmapApp from './MindmapApp';
import { loadAppState } from './data-loader';

async function bootstrap() {
  const containerId = window.SPECY_DIAGRAM?.containerId ?? 'diagram';
  const mountEl = document.getElementById(containerId);
  if (!mountEl) {
    console.error(`[specy-diagram-engine] container #${containerId} not found`);
    return;
  }

  if (window.SPECY_DIAGRAM?.height) mountEl.style.height = window.SPECY_DIAGRAM.height;
  if (window.SPECY_DIAGRAM?.minHeight) mountEl.style.minHeight = window.SPECY_DIAGRAM.minHeight;
  const fitView = window.SPECY_DIAGRAM?.fitView ?? true;

  const appState = await loadAppState();
  const diagram = appState.diagrams[0];

  createRoot(mountEl).render(
    <StrictMode>
      <ReactFlowProvider>
        <MindmapApp diagram={diagram} containerId={containerId} fitView={fitView} />
      </ReactFlowProvider>
    </StrictMode>,
  );
}

bootstrap();
