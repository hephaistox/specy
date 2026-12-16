import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import EntityRelationApp from './EntityRelationApp';

createRoot(document.getElementById('er-root')!).render(
  <StrictMode>
    <ReactFlowProvider>
      <EntityRelationApp />
    </ReactFlowProvider>
  </StrictMode>,
);
