import { useCallback, type MouseEvent as ReactMouseEvent, type SyntheticEvent } from 'react';
import { Handle, Position, useReactFlow, type NodeProps, type Node } from '@xyflow/react';
import { percentOf } from '../utils/fit-padding';
import { instanceCardWidth, NOT_KNOWN_TITLE, type InstanceCardData, type InstanceRow } from '../domain-instance-geometry';
import { editedInstance, positionOf, readSlot, rowKey, rowOps, withoutPosition } from '../editing';
import { useEditing } from './EditContext';
import NodeActionMenu from './NodeActionMenu';
import { useNodeActions } from './NodeActionsContext';
import RowEditor from './RowEditor';
import { useRun } from './RunContext';

/** Handles on every side: the generic auto layout and the aggregated edges of
 *  a folded boundary attach edges to any side (`handles: 'auto'`, `pickSides`). */
const SIDES: { side: string; position: Position }[] = [
  { side: 'top', position: Position.Top },
  { side: 'right', position: Position.Right },
  { side: 'bottom', position: Position.Bottom },
  { side: 'left', position: Position.Left },
];

function CardHandles() {
  return (
    <>
      {SIDES.map(({ side, position }) => (
        <Handle key={`t-${side}`} id={`target-${side}`} type="target" position={position} className="specy-handle" />
      ))}
      {SIDES.map(({ side, position }) => (
        <Handle key={`s-${side}`} id={`source-${side}`} type="source" position={position} className="specy-handle" />
      ))}
    </>
  );
}

const ENFORCEMENT_TITLE: Record<string, string> = {
  rejection: 'the model rejects such a state',
  compensation: 'the model compensates when this breaks',
  alert: 'the model raises an alert when this breaks',
};

function rowTitle(row: InstanceRow): string {
  const base = row.title ? row.title : row.right ? `${row.left} = ${row.right}` : row.left;
  const enforcement = typeof row.enforcement === 'string' ? ENFORCEMENT_TITLE[row.enforcement] : undefined;
  return enforcement && row.val === 'ko' ? `${base} — ${enforcement}` : base;
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * `instance-card` node of the `domain-instance` metamodel — a class card
 * filled in (docs/DERIVED-DIAGRAMS.md §9): head (kind badge · name · state
 * chip · the class name as eyebrow), then one `.cc-sec` per compartment:
 * the identity row and the slots (`name : value`, the value span carrying
 * `val-<val>` so enums read as chips, references are underlined, nulls are
 * dimmed, numbers right-aligned), the machine's history rows (`hist`) and
 * the evaluated checks (`inv`, ok / ko, drawn by their `enforcement`).
 * Compartments are precomputed by the converter; this component only draws
 * them. Values keep ellipsis + `title` so long text never breaks the fixed
 * geometry. A member of a level-2 boundary (`data.compact`) renders its head
 * only, 30 px high.
 *
 * With editing on (docs §11) a row carrying a `slot` gets a pen (an owned
 * collection a "+"); its editor opens under the row and sends the value to
 * the host as a request — the card itself never changes until an update.
 * The `⋯` menu (built-in highlight actions + declared ones, edit actions
 * included) overlays the top-left corner like on every node kind.
 */
export default function InstanceCardNode({ id, type, data, width, selected }: NodeProps<Node<InstanceCardData>>) {
  const { fitView } = useReactFlow();
  const editing = useEditing();
  const actions = useNodeActions(id, data, { type });
  const kind = data.kind ?? 'entity';
  const cardWidth = typeof data.width === 'number' ? data.width : width ?? instanceCardWidth(kind);
  const compact = data.compact === true;
  const compartments = data.compartments ?? [];
  const instance = editedInstance(data);

  // A `ref` row names the instance it points at: clicking it frames that card.
  const goTo = useCallback(
    (e: ReactMouseEvent, target: string) => {
      e.stopPropagation();
      void fitView({ nodes: [{ id: target }], padding: percentOf(0.4), maxZoom: 1, duration: 300 });
    },
    [fitView],
  );

  const head = (
    <div
      className="specy-node-head"
      title={data.description || `${data.name} · ${data.of}`}
      data-new-tag={data.stepMark === 'created' ? (typeof data.newTag === 'string' ? data.newTag : 'new') : undefined}>
      <span className="badge" style={{ background: data.color }} title={data.kindTitle}>
        {data.kindLabel}
      </span>
      <span className="specy-node-name">{data.name}</span>
      {data.state && (
        <span className="specy-state-chip" title={`state: ${data.state}`}>
          {data.state}
        </span>
      )}
      {!compact && (
        <span className="specy-node-kind" title={data.kindTitle}>
          {data.of}
        </span>
      )}
    </div>
  );

  // A timeline step (docs §12): the card it is about, created, removed (inert), changed whole.
  const run = useRun();
  const stepMark = typeof data.stepMark === 'string' ? data.stepMark : undefined;
  const stepRows = Array.isArray(data.stepRows) ? new Set(data.stepRows as string[]) : undefined;
  // who gave a value the model did not compute (an exact step's `given`): row key → default | stub
  const stepGiven = (data.stepGiven ?? {}) as Record<string, 'default' | 'stub'>;
  const inert = data.inert === true;
  const cardState = [
    editing.isPending(id) ? ' is-pending' : '',
    editing.isChanged(id) ? ' is-changed' : '',
    data.stepAbout === true ? ' is-step-about' : '',
    data.stepProbe === true ? ' is-step-probe' : '',
    data.stepAlert === true ? ' is-step-alert' : '',
    run.pendingNode === id ? ' is-run-pending' : '',
    stepMark === 'created' ? ' is-created' : stepMark === 'removed' ? ' is-removed' : stepMark === 'changed' ? ' is-step-changed' : '',
  ].join('');
  const cardRefusal = editing.refusalOf(id);
  // The changed mark: an overlay keyed by the mark, so a repeated mark restarts its animation.
  const mark = editing.isChanged(id) ? <span className="card-change-mark" key={editing.changedVersion} aria-hidden="true" /> : null;
  // An operation menu asked of the host when it opens (docs §13); an update closes it (a new menu).
  const asksMenu = !!run.run && data.askOperations === true;
  const { menuOpened, menuClosed } = run;
  const onMenuOpen = useCallback((open: boolean) => (open ? menuOpened(id) : menuClosed(id)), [id, menuOpened, menuClosed]);
  const menu = (
    <NodeActionMenu key={asksMenu ? run.epoch : undefined} actions={actions} title="Node actions" onOpenChange={asksMenu ? onMenuOpen : undefined} />
  );
  const refused = cardRefusal && (
    <div className="card-refused nodrag nopan" role="alert" onPointerDown={stop} onClick={(e) => { e.stopPropagation(); editing.clearRefusal(id); }}>
      {cardRefusal.message}
    </div>
  );

  if (compact) {
    return (
      <>
        {menu}
        <div className={`specy-node card kind-${kind} is-compact${cardState}`} style={{ width: cardWidth }}>
          <CardHandles />
          {head}
          {mark}
        </div>
        {refused}
      </>
    );
  }

  return (
    <>
      {menu}
      <div className={`specy-node card kind-${kind}${cardState}`} style={{ width: cardWidth }}>
        <CardHandles />
        {head}
        {mark}
        {compartments.map((sec, i) => (
          <div className="cc-sec" key={i}>
            {sec.rows.map((r, j) => {
              const val = r.val;
              const right = r.right ?? (val === 'null' ? '—' : undefined);
              const isRef = val === 'ref' && !!r.target;
              const key = rowKey(r);
              const path = typeof r.path === 'string' ? r.path : undefined;
              const slot = editing.enabled && !inert && path && instance ? readSlot(r.slot) : undefined;
              const ops = rowOps(slot);
              const open = !!slot && editing.openRow?.nodeId === id && editing.openRow.key === key;
              const pending = editing.isPending(id, key);
              const changed = editing.isChanged(id, key);
              const refusal = open ? editing.refusalOf(id, key) : undefined;
              // a broken rule's band follows its enforcement; a precondition that would refuse has none (docs §12)
              const enforcement = typeof r.enforcement === 'string' && val === 'ko' ? ` enf-${r.enforcement}` : '';
              const hasPen = ops.edit || ops.relink || ops.add;
              const stepChanged = stepRows?.has(key) === true;
              // not known as of this step (after a fork, docs §12) wins over not exact: one mark, never both
              const notKnown = r.known === false;
              const inexact = !notKnown && r.exact === false;
              const state = `${pending ? ' is-pending' : ''}${changed ? ' is-changed' : ''}${stepChanged ? ' is-step-changed' : ''}${inexact ? ' is-inexact' : ''}${notKnown ? ' is-not-known' : ''}${open ? ' is-open' : ''}${hasPen ? ' has-pen' : ''}${enforcement}`;
              const close = () => {
                editing.setOpenRow(null);
                editing.clearRefusal(id, key);
              };
              const base = { source: 'row' as const, nodeId: id, instance };
              return (
                <div
                  className={`cc-row ${r.cls ?? ''}${val ? ` val-${val}` : ''}${state}`}
                  key={changed ? `${j}-${editing.changedVersion}` : j}
                  data-path={path}
                  title={rowTitle(r)}>
                  <span className="cc-name">{r.left}</span>
                  {right !== undefined && (
                    <>
                      <span className="cc-sep">:</span>
                      {inexact && (
                        <span className="cc-approx" title={typeof data.approxTitle === 'string' ? data.approxTitle : 'Not exact at this step: the value at the end of the log'}>
                          ≈
                        </span>
                      )}
                      {notKnown && (
                        <span className="cc-not-known" title={typeof data.notKnownTitle === 'string' ? data.notKnownTitle : NOT_KNOWN_TITLE}>
                          ◌
                        </span>
                      )}
                      {isRef ? (
                        <span
                          className={`cc-type val-${val} nodrag nopan`}
                          role="link"
                          tabIndex={-1}
                          onClick={(e) => goTo(e, r.target!)}>
                          {right}
                        </span>
                      ) : (
                        <span className={`cc-type${val ? ` val-${val}` : ''}`}>{right}</span>
                      )}
                      {stepGiven[key] && (
                        <span
                          className={`cc-given by-${stepGiven[key]}`}
                          title={
                            stepGiven[key] === 'default'
                              ? (typeof data.givenDefaultTitle === 'string' ? data.givenDefaultTitle : 'value given by default')
                              : (typeof data.givenStubTitle === 'string' ? data.givenStubTitle : 'value given by a stub')
                          }>
                          {stepGiven[key] === 'default' ? '◇' : '⚙'}
                        </span>
                      )}
                    </>
                  )}
                  {(ops.edit || ops.relink) && !pending && (
                    <button
                      type="button"
                      className="cc-edit nodrag nopan"
                      tabIndex={selected ? 0 : -1}
                      aria-label={`Edit ${r.left}`}
                      title={`Edit ${r.left}`}
                      onPointerDown={stop}
                      onDoubleClick={stop}
                      onClick={(e) => {
                        e.stopPropagation();
                        editing.setOpenRow(open ? null : { nodeId: id, key });
                      }}>
                      ✎
                    </button>
                  )}
                  {ops.add && !pending && (
                    <button
                      type="button"
                      className="cc-edit cc-add nodrag nopan"
                      tabIndex={selected ? 0 : -1}
                      aria-label={`Add to ${r.left}`}
                      title={`Add to ${r.left}`}
                      onPointerDown={stop}
                      onDoubleClick={stop}
                      onClick={(e) => {
                        e.stopPropagation();
                        editing.request({ ...base, op: 'add', path });
                      }}>
                      +
                    </button>
                  )}
                  {open && slot && path && (
                    <RowEditor
                      name={r.left}
                      slot={slot}
                      initial={refusal && 'value' in refusal ? refusal.value : slot.value}
                      message={refusal?.message}
                      position={slot.kind === 'reference' && slot.reference?.several ? positionOf(path) : undefined}
                      onCancel={close}
                      onCommit={(value) => {
                        close();
                        editing.request({ ...base, op: 'set', path, value });
                      }}
                      onPick={
                        slot.kind === 'reference'
                          ? (append) => {
                              close();
                              const several = slot.reference?.several === true;
                              const add = several && (append || positionOf(path) === undefined);
                              editing.request({ ...base, op: 'pick', path: add ? withoutPosition(path) : path, ...(add ? { append: true } : {}) });
                            }
                          : undefined
                      }
                      onUnlink={
                        slot.kind === 'reference'
                          ? () => {
                              close();
                              editing.request({ ...base, op: 'relink', path, target: null });
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {refused}
    </>
  );
}
