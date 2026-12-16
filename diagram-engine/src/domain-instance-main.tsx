import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles/ds-tokens.css';
import './index.css';
import DomainInstanceApp from './DomainInstanceApp';
import { DEFAULT_ENGINE_OPTIONS, EngineOptionsContext } from './components/EngineOptionsContext';
import { assertDiagramFile } from './data-loader';
import { domainInstanceSample } from './domain-instance-data';
import type { DiagramFile, DiagramNode, ElementRef } from './types';

/**
 * The hand-written sample by default; `?fixture=navigator` loads the
 * converter's output (examples/diagrams/navigator-domain-instance.json,
 * written by `node scripts/check-instance-export.mjs` in the app repo) to check
 * the renderer against a real generated lens.
 */
async function loadFixture(): Promise<DiagramFile> {
  const which = new URLSearchParams(window.location.search).get('fixture');
  if (which === 'navigator') {
    const res = await fetch('/examples/diagrams/navigator-domain-instance.json');
    if (!res.ok) throw new Error(`fixture fetch failed: ${res.status}`);
    const file: unknown = await res.json();
    assertDiagramFile(file);
    return file;
  }
  return domainInstanceSample;
}

// `onNavigate` / `onSelect` are logged so double-click and the `classRef` a
// host would use to focus the class card can be observed on this page.
loadFixture().then((file) => {
  const options = {
    ...DEFAULT_ENGINE_OPTIONS,
    storagePrefix: file.model.id,
    onNavigate: (ref: ElementRef | undefined) => {
      console.info('[domain-instance] navigate', ref);
    },
    onSelect: (ref: ElementRef | undefined, node: DiagramNode | undefined) => {
      console.info('[domain-instance] select', ref, 'classRef:', node?.data?.classRef);
    },
  };

  createRoot(document.getElementById('domain-instance-root')!).render(
    <StrictMode>
      <EngineOptionsContext.Provider value={options}>
        <ReactFlowProvider>
          <DomainInstanceApp
            diagram={file.diagram}
            model={file.model}
            containerId="domain-instance-root"
            storagePrefix={file.model.id}
            fitView
          />
        </ReactFlowProvider>
      </EngineOptionsContext.Provider>
    </StrictMode>,
  );
});
