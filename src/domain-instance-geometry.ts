import type { DiagramNode, ElementRef, RelationRef } from './types';
import { GHOST_H, GHOST_W, classCardHeight, type CompartmentRow } from './domain-class-geometry';
import { GROUP_FOLDED_HEIGHT, GROUP_FOLDED_WIDTH } from './utils/group-projection';

/**
 * Geometry of the `domain-instance` renderer (docs/DERIVED-DIAGRAMS.md §9):
 * the object diagram in the visual language of §3. An instance card is a
 * class card filled in — same head, same compartments, same height formula —
 * so the sizes here build on `domain-class-geometry.ts`. Non-component
 * module so the node / edge components stay react-refresh friendly.
 */

export const INSTANCE_CARD_NODE = 'instance-card';
export const AGGREGATE_BOUNDARY_NODE = 'aggregate-boundary';
export const INSTANCE_LINK_EDGE = 'instance-link';

/** Instance cards are wider than class cards: values are longer than type names. */
export const INSTANCE_CARD_WIDTH = 320;
/** An exploded value instance (`kind: "value"`) is a narrower card. */
export const VALUE_INSTANCE_CARD_WIDTH = 240;

/** How a row's value is drawn (`.cc-row .cc-type.val-<val>`); `ok | ko` are for check rows. */
export type InstanceValueKind =
  | 'id'
  | 'str'
  | 'num'
  | 'bool'
  | 'date'
  | 'enum'
  | 'ref'
  | 'owned'
  | 'value'
  | 'null'
  | 'state'
  | 'ok'
  | 'ko';

/** Relation drawn by an `instance-link` edge (`data.rel`). */
/** `caused-by`: a timeline step's cause (docs §12), drawn by the engine from `diagram.step.cause`. */
export type InstanceRel = 'owns' | 'references' | 'value-of' | 'same-value' | 'caused-by';

/**
 * A compartment row of an instance card: the §3 `CompartmentRow` (`left`,
 * `right`, `cls`, `title`) plus `val`, the kind of value in `right`, and —
 * for `ref` rows — `target`, the node id of the instance the value names.
 */
export type InstanceRow = CompartmentRow & {
  val?: InstanceValueKind;
  target?: string;
  /** The slot path from the instance the card edits (docs §11). */
  path?: string;
  /** What an editor offers for this row (docs §11 `RowSlot`); absent: read-only. */
  slot?: unknown;
  /** A check row: what the model does when the rule breaks. */
  enforcement?: 'rejection' | 'compensation' | 'alert';
  /** false: the value is not exact at the step drawn (docs §12), it is the one at the end of the log. */
  exact?: boolean;
  /**
   * false: after a fork from a past step of an inexact log, a value the fork keeps with its final value
   * but does not know as of that step (docs §12, R12.7). Wins over `exact: false`.
   */
  known?: boolean;
};

export type InstanceCompartment = { rows: InstanceRow[] };

/** The ◌ tooltip of a row not known as of this step (`known: false`) when the file gives no words (docs §12). */
export const NOT_KNOWN_TITLE = 'Not known as of this step: the value at the end of the log';

/** `ClassCardData` plus `of` (the class name), `classRef` and `state`. */
export type InstanceCardData = {
  modelRef?: ElementRef;
  /** The class element in the `domain-class` model, for a host that shows both side by side. */
  classRef?: ElementRef;
  /** Short human handle of the instance (`order #7f3d`). */
  name: string;
  /** The class's name, as the ubiquitous language says it (`Order`). */
  of: string;
  /** entity | aggregate | readonly-entity | value */
  kind: string;
  kindLabel: string;
  kindTitle: string;
  color: string;
  /** Current state of the class's first machine; drawn as a chip in the head. */
  state?: string;
  description?: string;
  compartments?: InstanceCompartment[];
  width?: number;
  /** Set by the group projection on members of a level-2 boundary; never authored. */
  compact?: boolean;
  [key: string]: unknown;
};

export type InstanceEdgeData = {
  modelRef?: RelationRef;
  label?: string;
  rel?: InstanceRel;
  [key: string]: unknown;
};

export function instanceCardWidth(kind: string | undefined): number {
  return kind === 'value' ? VALUE_INSTANCE_CARD_WIDTH : INSTANCE_CARD_WIDTH;
}

function numeric(v: unknown): number | undefined {
  return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
}

/**
 * Size an `instance-card` / `ghost-card` node from its data, per the
 * contract (§3 height formula, §9 widths). An `aggregate-boundary` is sized
 * by the group-aware layout from its members; the size returned for it here
 * is its folded box, which only matters for a boundary without members.
 */
export function measureDomainInstanceNode(node: DiagramNode): { width: number; height: number } {
  if (node.type === 'ghost-card') return { width: GHOST_W, height: GHOST_H };
  if (node.type === AGGREGATE_BOUNDARY_NODE) {
    return { width: numeric(node.data?.foldedWidth) ?? GROUP_FOLDED_WIDTH, height: GROUP_FOLDED_HEIGHT };
  }
  const data = node.data as Partial<InstanceCardData>;
  const width = numeric(data.width) ?? instanceCardWidth(data.kind);
  return { width, height: classCardHeight(data.compartments) };
}
