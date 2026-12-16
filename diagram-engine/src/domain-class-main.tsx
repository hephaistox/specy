import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles/ds-tokens.css';
import './index.css';
import DomainClassApp from './DomainClassApp';
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext';
import { domainClassSample } from './domain-class-data';

const options = {
  ...DEFAULT_ENGINE_OPTIONS,
  storagePrefix: domainClassSample.model.id,
  onNavigate: (ref: { modelId: string; elementId: string } | undefined) => {
    console.info('[domain-class] navigate', ref);
  },
};

createRoot(document.getElementById('domain-class-root')!).render(
  <StrictMode>
    <EngineOptionsContext.Provider value={options}>
      <ReactFlowProvider>
        <DomainClassApp
          diagram={domainClassSample.diagram}
          model={domainClassSample.model}
          containerId="domain-class-root"
          storagePrefix={domainClassSample.model.id}
          fitView
        />
      </ReactFlowProvider>
    </EngineOptionsContext.Provider>
  </StrictMode>,
);
