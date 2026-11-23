import { createContext, useContext } from 'react';
import type { EditDraft } from '../editing';

/** The edge whose reference end the reader is dragging (docs §11), in flow coordinates. */
export type RelinkDrag = {
  edgeId: string;
  sourceId: string;
  instance: string;
  path: string;
  accepts: string[];
  /** Where the dragged end is now. */
  x: number;
  y: number;
  /** The accepting card under the pointer, if any. */
  over: string | null;
  /** The cards the reference accepts (set by the renderer when the drag starts). */
  targets?: string[];
};

/**
 * Editing state shared with the node and edge components (docs §11),
 * provided by `DiagramRenderer`. Off (`enabled: false`) unless the host
 * mounted with `edit: true` on an interactive diagram.
 */
export type EditContextValue = {
  enabled: boolean;
  /** Send a request to the host; returns its id. */
  request: (_draft: EditDraft) => string;
  /** The row (or the whole card, key undefined) waits for the host's answer. */
  isPending: (_nodeId: string, _key?: string) => boolean;
  /** The sentence of the host's refusal for that row (or the card), with the value the reader had typed. */
  refusalOf: (_nodeId: string, _key?: string) => { message: string; value?: unknown } | undefined;
  /** Forget a refusal once its row's editor is closed again. */
  clearRefusal: (_nodeId: string, _key?: string) => void;
  /** Marked as changed by the last `update` (docs §11), while the mark lasts. */
  isChanged: (_nodeId: string, _key?: string) => boolean;
  /** Bumped by every mark, so a mark that repeats restarts its animation. */
  changedVersion: number;
  /** The one open row editor. */
  openRow: { nodeId: string; key: string } | null;
  setOpenRow: (_row: { nodeId: string; key: string } | null) => void;
  /** Dragging a reference's end. */
  relink: RelinkDrag | null;
  startRelink: (_drag: Omit<RelinkDrag, 'over'>, _pointerId: number, _el: Element) => void;
  /** Changes whenever pending requests, refusals or marks change (consumers re-render). */
  version?: number;
};

export const NO_EDITING: EditContextValue = {
  enabled: false,
  request: () => '',
  isPending: () => false,
  refusalOf: () => undefined,
  clearRefusal: () => {},
  isChanged: () => false,
  changedVersion: 0,
  openRow: null,
  setOpenRow: () => {},
  relink: null,
  startRelink: () => {},
};

export const EditContext = createContext<EditContextValue>(NO_EDITING);

export function useEditing(): EditContextValue {
  return useContext(EditContext);
}
