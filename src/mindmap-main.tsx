import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './index.css';
import MindmapApp from './MindmapApp';

createRoot(document.getElementById('mindmap')!).render(
  <StrictMode>
    <ReactFlowProvider>
      <MindmapApp />
    </ReactFlowProvider>
  </StrictMode>,
);
