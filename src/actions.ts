import type { DeclaredNodeAction, DiagramNodeData } from './types';

/**
 * Node actions shown in a node's action menu. Two sources compose:
 *
 *   - built-in actions the renderer provides per node kind (highlight
 *     incoming / outgoing, isolate, group level) — see
 *     `components/builtinActions.ts`;
 *   - actions the host declares on the node's `data.actions` (links to the
 *     domain module page, the requirement, …) — `DeclaredNodeAction` in
 *     `types.ts` is the JSON-safe contract; this module turns them into
 *     runtime `NodeAction`s.
 */

export type NodeAction = {
  id: string;
  label: string;
  /** `link` renders an anchor (`href`), `command` a button (`run`). Default `command`. */
  kind?: 'link' | 'command';
  href?: string;
  target?: '_blank' | '_self';
  run?: () => void;
  disabled?: boolean;
  /** Rendered as a radio item with a check mark when true (e.g. the current level). */
  checked?: boolean;
  /** Menu section; sections keep first-seen order and are separated by a rule. */
  group?: string;
  title?: string;
};

export type ActionNodeRef = { id: string; type?: string; data: DiagramNodeData };

export type ActionHelpers = {
  /** Same effect as double-clicking the node: `onNavigate` + the `specy-diagram:navigate` event. */
  navigate: (_nodeId: string) => void;
};

export type NodeActionsResolver = (_node: ActionNodeRef, _helpers: ActionHelpers) => NodeAction[];

/** Tolerant read of `data.actions`: entries need a `label` and either `href` or `navigate: true`. */
export function readDeclaredActions(data: DiagramNodeData | undefined): DeclaredNodeAction[] {
  const raw = data?.actions;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (a): a is DeclaredNodeAction =>
      !!a && typeof a === 'object' && typeof a.label === 'string' && (typeof a.href === 'string' || a.navigate === true),
  );
}

const ABSOLUTE_URL = /^https?:\/\//i;

export const declaredActionsResolver: NodeActionsResolver = (node, { navigate }) =>
  readDeclaredActions(node.data).map((a, i): NodeAction => {
    const base = { id: a.id ?? `declared-${i}`, label: a.label, group: a.group ?? 'links', title: a.title };
    if (a.href) {
      return { ...base, kind: 'link', href: a.href, target: a.target ?? (ABSOLUTE_URL.test(a.href) ? '_blank' : '_self') };
    }
    return { ...base, kind: 'command', run: () => navigate(node.id) };
  });

export function composeResolvers(...resolvers: NodeActionsResolver[]): NodeActionsResolver {
  return (node, helpers) => resolvers.flatMap((r) => r(node, helpers));
}
