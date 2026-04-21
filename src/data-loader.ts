import type { AppState, Diagram, Model, Metamodel } from './types';
import { mindmapAppState } from './mindmap-data';

declare global {
  interface Window {
    MINDMAP?: {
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

type DiagramFile = {
  metamodel: Metamodel;
  model: Model;
  diagram: Diagram;
};

function assertDiagramFile(value: unknown): asserts value is DiagramFile {
  if (!value || typeof value !== 'object') {
    throw new Error('Diagram data must be an object with metamodel, model, diagram.');
  }
  const v = value as Record<string, unknown>;
  const metamodel = v.metamodel as Record<string, unknown> | undefined;
  const model = v.model as Record<string, unknown> | undefined;
  const diagram = v.diagram as Record<string, unknown> | undefined;
  if (!metamodel || typeof metamodel.name !== 'string') {
    throw new Error('Diagram data: metamodel.name is required.');
  }
  if (!model || typeof model.id !== 'string') {
    throw new Error('Diagram data: model.id is required.');
  }
  if (!diagram || !Array.isArray(diagram.nodes) || !Array.isArray(diagram.edges)) {
    throw new Error('Diagram data: diagram.nodes and diagram.edges must be arrays.');
  }
}

function toAppState(file: DiagramFile): AppState {
  return {
    metamodels: [file.metamodel],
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

export async function loadAppState(): Promise<AppState> {
  const cfg = typeof window !== 'undefined' ? window.MINDMAP : undefined;

  if (cfg?.data !== undefined) {
    assertDiagramFile(cfg.data);
    return toAppState(cfg.data);
  }

  const elementId = cfg?.dataElementId ?? 'mindmap-data';
  const inline = readInlineScriptBlock(elementId);
  if (inline !== null) {
    assertDiagramFile(inline);
    return toAppState(inline);
  }

  if (cfg?.dataUrl) {
    const res = await fetch(cfg.dataUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch diagram data from ${cfg.dataUrl}: ${res.status}`);
    }
    const fetched: unknown = await res.json();
    assertDiagramFile(fetched);
    return toAppState(fetched);
  }

  return mindmapAppState;
}
