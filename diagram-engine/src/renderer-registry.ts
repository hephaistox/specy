import type { ComponentType } from 'react';
import MindmapApp from './MindmapApp';
import EntityRelationApp from './EntityRelationApp';
import DomainClassApp from './DomainClassApp';
import DomainInstanceApp from './DomainInstanceApp';
import StateChartApp from './StateChartApp';
import StateTimelineApp from './StateTimelineApp';
import type { Diagram, Model } from './types';

/**
 * Uniform prop contract every metamodel renderer must accept.
 *
 * Engine flow:
 *   1. `data-loader` parses the diagram file → { metamodels, models, diagrams }.
 *   2. `main.jsx` looks up the renderer by `model.metamodel` in the registry.
 *   3. The selected renderer receives the props below and renders into #containerId.
 */
export type RendererProps = {
  diagram: Diagram;
  model: Model;
  containerId: string;
  fitView: boolean;
  /** localStorage namespace — the metamodel name, so renderers shared across metamodels don't collide. */
  storagePrefix: string;
};

/**
 * Metamodel-name → renderer map.
 *
 * To add a new metamodel:
 *   1. Implement an App component that accepts `RendererProps`.
 *   2. Import it here and add one entry to this object. No other changes needed.
 */
export const renderers: Record<string, ComponentType<RendererProps>> = {
  'mindmap': MindmapApp as ComponentType<RendererProps>,
  'entity-relation': EntityRelationApp as ComponentType<RendererProps>,
  'product-req': EntityRelationApp as ComponentType<RendererProps>,
  'system-req': EntityRelationApp as ComponentType<RendererProps>,
  'software-architecture': EntityRelationApp as ComponentType<RendererProps>,
  'domain-class': DomainClassApp as ComponentType<RendererProps>,
  'domain-instance': DomainInstanceApp as ComponentType<RendererProps>,
  'state-machine': StateChartApp,
  'state-timeline': StateTimelineApp as ComponentType<RendererProps>,
};

export function getRenderer(name: string): ComponentType<RendererProps> | null {
  return renderers[name] ?? null;
}

export function knownMetamodels(): string[] {
  return Object.keys(renderers);
}
