import type { DeclaredNodeAction, DiagramNodeData } from './types';
import type { RunAct, RunContextValue } from './components/RunContext';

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
  /** A mark before the label (an operation's `▶` / `⊘` / `⊝`, docs §13). */
  mark?: string;
  /** A second line under the label (a refusal's reason). */
  detail?: string;
  /** Drawn indented under the entry before it (an offer under its refusal). */
  indent?: boolean;
  /** `refused`: the refusal's colour; `muted`: greyed (not executable). */
  tone?: 'refused' | 'muted' | 'quiet';
  /** A heading row naming the section, not an action. */
  heading?: boolean;
  /** A line that says something (a broken agreement), not an action. */
  note?: boolean;
  /** Menu section; sections keep first-seen order and are separated by a rule. */
  group?: string;
  title?: string;
};

export type ActionNodeRef = { id: string; type?: string; data: DiagramNodeData };

export type ActionHelpers = {
  /** Same effect as double-clicking the node: `onNavigate` + the `specy-diagram:navigate` event. */
  navigate: (_nodeId: string) => void;
  /** Editing is on (`edit: true`, docs §11): declared `edit` actions are offered. */
  editing?: boolean;
  /** Send a declared action's edit request (docs §11). */
  requestEdit?: (_nodeId: string, _edit: { op: string; [key: string]: unknown }) => void;
  /** The host runs the model from this diagram (docs §13): an operation's entry asks for its act. */
  running?: boolean;
  act?: (_act: RunAct) => void;
  /** The operation menus asked of the host (docs §13): per card, waiting or what it gave. */
  menus?: RunContextValue['menus'];
};

export type NodeActionsResolver = (_node: ActionNodeRef, _helpers: ActionHelpers) => NodeAction[];

/** Tolerant read of `data.actions`: entries need a `label` and an `href`, `navigate: true` or an `edit` with its `op`. */
export function readDeclaredActions(data: DiagramNodeData | undefined): DeclaredNodeAction[] {
  const raw = data?.actions;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (a): a is DeclaredNodeAction =>
      !!a && typeof a === 'object' && typeof a.label === 'string' &&
      (typeof a.href === 'string' || a.navigate === true || (!!a.edit && typeof a.edit === 'object' && typeof a.edit.op === 'string')),
  );
}

const ABSOLUTE_URL = /^https?:\/\//i;

export const declaredActionsResolver: NodeActionsResolver = (node, { navigate, editing, requestEdit }) =>
  readDeclaredActions(node.data).flatMap((a, i): NodeAction[] => {
    const base = { id: a.id ?? `declared-${i}`, label: a.label, group: a.group ?? 'links', title: a.title };
    if (a.edit) {
      // An edit request: offered only while editing is on (docs §11).
      if (!editing || !requestEdit || node.data?.inert === true) return [];
      const edit = a.edit;
      return [{ ...base, group: a.group ?? 'edit', kind: 'command', run: () => requestEdit(node.id, edit) }];
    }
    if (a.href) {
      return [{ ...base, kind: 'link', href: a.href, target: a.target ?? (ABSOLUTE_URL.test(a.href) ? '_blank' : '_self') }];
    }
    return [{ ...base, kind: 'command', run: () => navigate(node.id) }];
  });

export function composeResolvers(...resolvers: NodeActionsResolver[]): NodeActionsResolver {
  return (node, helpers) => resolvers.flatMap((r) => r(node, helpers));
}
