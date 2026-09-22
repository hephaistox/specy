import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './index.css';
import './styles/ds-tokens.css';
import StateChartApp from './StateChartApp';
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext';
import { statechartSample } from './statechart-data';

const containerId = 'statechart-root';

createRoot(document.getElementById(containerId)!).render(
  <StrictMode>
    <ReactFlowProvider>
      <EngineOptionsContext.Provider value={{ ...DEFAULT_ENGINE_OPTIONS, storagePrefix: statechartSample.model.id }}>
        <StateChartApp
          diagram={statechartSample.diagram}
          model={statechartSample.model}
          containerId={containerId}
          storagePrefix={statechartSample.model.id}
          fitView
        />
      </EngineOptionsContext.Provider>
    </ReactFlowProvider>
  </StrictMode>,
);
