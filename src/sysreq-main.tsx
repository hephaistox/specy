import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import EntityRelationApp from './EntityRelationApp';
import { sysreqAppState } from './sysreq-data';

createRoot(document.getElementById('sysreq-root')!).render(
  <StrictMode>
    <ReactFlowProvider>
      <EntityRelationApp
        diagram={sysreqAppState.diagrams[0]}
        model={sysreqAppState.models[0]}
        containerId="sysreq-root"
        storagePrefix="sysreq"
        fitView
      />
    </ReactFlowProvider>
  </StrictMode>,
);
