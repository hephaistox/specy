import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import EntityRelationApp from './EntityRelationApp';
import { prdAppState } from './prd-data';

createRoot(document.getElementById('prd-root')!).render(
  <StrictMode>
    <ReactFlowProvider>
      <EntityRelationApp
        diagram={prdAppState.diagrams[0]}
        model={prdAppState.models[0]}
        containerId="prd-root"
        storagePrefix="prd"
        fitView
      />
    </ReactFlowProvider>
  </StrictMode>,
);
