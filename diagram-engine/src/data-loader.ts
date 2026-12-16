import type { AppState, DiagramFile } from './types';
import { mindmapAppState } from './mindmap-data';

declare global {
  interface Window {
    SPECY_DIAGRAM?: {
      height?: string;
      minHeight?: string;
      fitView?: boolean;
      data?: unknown;
      dataUrl?: string;
      dataElementId?: string;
      containerId?: string;
    };
  }
}

/** Validates the minimal DiagramFile contract: model.id, model.metamodel, diagram.nodes/edges. */
export function assertDiagramFile(value: unknown): asserts value is DiagramFile {
  if (!value || typeof value !== 'object') {
    throw new Error('Diagram data must be an object.');
  }
  const v = value as Record<string, unknown>;
  const model = v.model as Record<string, unknown> | undefined;
  const diagram = v.diagram as Record<string, unknown> | undefined;
  if (!model || typeof model.id !== 'string') {
    throw new Error('Diagram data: model.id is required.');
  }
  if (typeof model.metamodel !== 'string' || model.metamodel.length === 0) {
    throw new Error('Diagram data: model.metamodel must be a non-empty string (e.g. "mindmap", "entity-relation").');
  }
  if (!diagram || !Array.isArray(diagram.nodes) || !Array.isArray(diagram.edges)) {
    throw new Error('Diagram data: diagram.nodes and diagram.edges must be arrays.');
  }
}

export function toAppState(file: DiagramFile): AppState {
  // The full-vocabulary `metamodel` object is optional. When the file omits
  // it, synthesize an empty-vocabulary stub named after model.metamodel so
  // downstream code that reads `appState.metamodels[0].name` still works.
  const metamodel = file.metamodel ?? {
    name: file.model.metamodel,
    elementTypes: [],
    relationTypes: [],
  };
  return {
    metamodels: [metamodel],
    models: [file.model],
    diagrams: [file.diagram],
  };
}

function readInlineScriptBlock(elementId: string): unknown | null {
  const el = document.getElementById(elementId);
  if (!el || el.tagName !== 'SCRIPT') return null;
  const raw = el.textContent?.trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

/**
 * Resolves the legacy `window.SPECY_DIAGRAM` data sources, in order:
 * inline `data` object → inline `<script type="application/json">` block →
 * `dataUrl` fetch → built-in mindmap fallback (dev only). Returns a validated
 * DiagramFile ready for `mount()`.
 */
export async function loadDiagramFile(): Promise<DiagramFile> {
  const cfg = typeof window !== 'undefined' ? window.SPECY_DIAGRAM : undefined;

  if (cfg?.data !== undefined) {
    assertDiagramFile(cfg.data);
    return cfg.data;
  }

  const elementId = cfg?.dataElementId ?? 'diagram-data';
  const inline = readInlineScriptBlock(elementId);
  if (inline !== null) {
    assertDiagramFile(inline);
    return inline;
  }

  if (cfg?.dataUrl) {
    const res = await fetch(cfg.dataUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch diagram data from ${cfg.dataUrl}: ${res.status}`);
    }
    const fetched: unknown = await res.json();
    assertDiagramFile(fetched);
    return fetched;
  }

  return {
    metamodel: mindmapAppState.metamodels[0],
    model: mindmapAppState.models[0],
    diagram: mindmapAppState.diagrams[0],
  };
}

export async function loadAppState(): Promise<AppState> {
  return toAppState(await loadDiagramFile());
}
