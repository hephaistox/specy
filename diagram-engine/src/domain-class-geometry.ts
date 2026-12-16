import type { DiagramNode } from './types';

/**
 * Geometry of the `domain-class` renderer (docs/DERIVED-DIAGRAMS.md §3).
 * Kept in sync with the `.specy-node` / `.cc-*` / `.specy-ghost` CSS in
 * DomainClassApp.css. Non-component module so the node components stay
 * react-refresh friendly.
 */
export const CLASS_HEAD = 40;
export const CLASS_ROW = 18;
export const CLASS_SECPAD = 10;
export const GHOST_W = 190;
export const GHOST_H = 44;

/** Card width by kind category: entities/services 260, interfaces 250, values/enums 220. */
export const WIDTH_BY_KIND: Record<string, number> = {
  'entity': 260,
  'readonly-entity': 260,
  'aggregate': 260,
  'domain-service': 260,
  'application-service': 260,
  'infrastructure-service': 260,
  'interface': 250,
  'value': 220,
  'enum': 220,
};
export const DEFAULT_CARD_WIDTH = 240;

/** Compact eyebrow titles — a 260px card can't afford "Infrastructure Service". */
export const KIND_SHORT: Record<string, string> = {
  'domain-service': 'Domain svc',
  'application-service': 'App svc',
  'infrastructure-service': 'Infra svc',
  'readonly-entity': 'Read-only',
};

export type CompartmentRow = {
  left: string;
  right?: string;
  /** id | lit | op | inv | more */
  cls?: string;
  title?: string;
};

export type Compartment = { rows: CompartmentRow[] };

export type ClassCardData = {
  modelRef?: { modelId: string; elementId: string };
  name: string;
  kind: string;
  kindLabel: string;
  kindTitle: string;
  kindShort?: string;
  color: string;
  description?: string;
  compartments?: Compartment[];
  width?: number;
  [key: string]: unknown;
};

export type GhostCardData = {
  modelRef?: { modelId: string; elementId: string };
  name: string;
  kind: string;
  kindLabel: string;
  kindTitle: string;
  color: string;
  module: string;
  /** Tooltip of the card; default "Defined in module <module>". */
  title?: string;
  /** domain-instance at a timeline step (docs §12): an instance not created yet, or removed at or before the step. */
  notYet?: boolean;
  gone?: boolean;
  /** Its tag, in the generation's language (from `diagram.texts`). */
  whenTag?: string;
  [key: string]: unknown;
};

export type ClassEdgeData = {
  modelRef?: { modelId: string; relationId: string };
  label?: string;
  strong?: boolean;
  quiet?: boolean;
  [key: string]: unknown;
};

/** Card height: HEAD + Σ(SECPAD + rows × ROW) + 2 (card borders). */
export function classCardHeight(compartments: Compartment[] | undefined): number {
  const secs = compartments ?? [];
  return CLASS_HEAD + secs.reduce((a, s) => a + CLASS_SECPAD + s.rows.length * CLASS_ROW, 0) + 2;
}

export function classCardWidth(kind: string | undefined): number {
  return (kind && WIDTH_BY_KIND[kind]) || DEFAULT_CARD_WIDTH;
}

/** Size a `class-card` / `ghost-card` node from its data, per the contract. */
export function measureDomainClassNode(node: DiagramNode): { width: number; height: number } {
  if (node.type === 'ghost-card') return { width: GHOST_W, height: GHOST_H };
  const data = node.data as Partial<ClassCardData>;
  const width = typeof data.width === 'number' ? data.width : classCardWidth(data.kind);
  return { width, height: classCardHeight(data.compartments) };
}
