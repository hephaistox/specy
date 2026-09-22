import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles/ds-tokens.css';
import './index.css';
import EntityRelationApp from './EntityRelationApp';
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext';
import { architectureAppState } from './architecture-data';

// `onNavigate` is logged so the `navigate: true` declared actions and node
// double-click can be observed on this page.
const options = {
  ...DEFAULT_ENGINE_OPTIONS,
  storagePrefix: 'architecture',
  onNavigate: (ref: { modelId: string; elementId: string } | undefined) => {
    console.info('[architecture] navigate', ref);
  },
};

createRoot(document.getElementById('architecture-root')!).render(
  <StrictMode>
    <EngineOptionsContext.Provider value={options}>
      <ReactFlowProvider>
        <EntityRelationApp
          diagram={architectureAppState.diagrams[0]}
          model={architectureAppState.models[0]}
          containerId="architecture-root"
          storagePrefix="architecture"
          fitView
        />
      </ReactFlowProvider>
    </EngineOptionsContext.Provider>
  </StrictMode>,
);
