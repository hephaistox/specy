import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import MindmapApp from './MindmapApp'

import '@xyflow/react/dist/style.css';

import './index.css'

const mountEl = document.getElementById('mindmap');

if (window.MINDMAP?.height)    mountEl.style.height    = window.MINDMAP.height;
if (window.MINDMAP?.minHeight) mountEl.style.minHeight = window.MINDMAP.minHeight;

const fitView = window.MINDMAP?.fitView ?? true;

createRoot(mountEl).render(
  <StrictMode>
    <ReactFlowProvider>
      <MindmapApp fitView={fitView} />
    </ReactFlowProvider>
  </StrictMode>,
)
