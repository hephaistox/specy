import { useLayoutEffect, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  type EdgeTypes,
  type NodeTypes,
} from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import InstanceCardNode from './components/InstanceCardNode';
import GhostCardNode from './components/GhostCardNode';
import GroupNode from './components/GroupNode';
import InstanceEdge from './components/InstanceEdge';
import StepCallout from './components/StepCallout';
import { calloutHeight } from './stepCallout';
import CommandForm from './components/CommandForm';
import RunControls from './components/RunControls';
import { composeResolvers, declaredActionsResolver } from './actions';
import { operationsResolver } from './operationActions';
import { StoragePrefixContext } from './components/StoragePrefixContext';
import { useEngineOptions } from './components/EngineOptionsContext';
import { useGroups } from './components/GroupContext';
import { layoutDiagram, type LayoutHint } from './layout';
import { collectGroups, projectNodes } from './utils/group-projection';
import {
  AGGREGATE_BOUNDARY_NODE,
  INSTANCE_CARD_NODE,
  INSTANCE_LINK_EDGE,
  measureDomainInstanceNode,
  NOT_KNOWN_TITLE,
} from './domain-instance-geometry';
import type { Diagram, DiagramEdge, DiagramNode, DiagramStep, DiagramTexts, Model } from './types';
import './DomainClassApp.css';
import './DomainInstanceApp.css';

/** A constant: a new object on every render would re-create the renderer's framing callbacks. */
const FIT_VIEW_OPTIONS = { padding: 0.1, maxZoom: 1 };

/** Default layout hint of the contract (docs/DERIVED-DIAGRAMS.md §9). */
const DEFAULT_LAYOUT: LayoutHint = {
  engine: 'dagre',
  rankdir: 'LR',
  nodesep: 26,
  ranksep: 90,
  groupHeader: 44,
  groupPadding: 14,
  handles: 'auto',
};

/**
 * What the Delete key asks the host to remove (docs §11): an instance card
 * its instance; an element of a value collection its position in its owner
 * (`data.instance` + `data.path` ending with a position). Ghosts, boundaries
 * and exploded values are left alone.
 */
function editTargetOf(node: DiagramNode): { instance: string; path?: string } | undefined {
  if (node.type !== INSTANCE_CARD_NODE || node.data?.inert === true) return undefined;
  const data = node.data as Record<string, unknown>;
  if (typeof data.instance === 'string') {
    const path = data.path;
    return typeof path === 'string' && /\[\d+\]$/.test(path) ? { instance: data.instance, path } : undefined;
  }
  const key = (data.modelRef as { elementId?: unknown } | undefined)?.elementId;
  return typeof key === 'string' ? { instance: key } : undefined;
}

/** Extra vertical room for the legend / controls chrome when `autoHeight` is on. */
const AUTO_HEIGHT_CHROME = 40;

const nodeTypes: NodeTypes = {
  [INSTANCE_CARD_NODE]: InstanceCardNode,
  'ghost-card': GhostCardNode,
  // The engine's group node, so §7 fold levels apply to a boundary.
  [AGGREGATE_BOUNDARY_NODE]: GroupNode,
};

const edgeTypes: EdgeTypes = {
  [INSTANCE_LINK_EDGE]: InstanceEdge,
};

type DomainInstanceAppProps = {
  diagram: Diagram;
  /** Model behind the diagram; unused for rendering today (the diagram carries everything). */
  model?: Model;
  containerId: string;
  fitView?: boolean;
  /** localStorage namespace — the Navigator passes `model.id` so edits never bleed across lenses. */
  storagePrefix: string;
};

/**
 * Measure every card from its precomputed compartments and write the size on
 * the node (and on `style`, so React Flow treats it as dimensioned before
 * measurement), but leave positions to the engine's generic auto layout:
 * boundaries are groups that the group-aware layout sizes, and folding one
 * re-flows the diagram (§2, §9). Edges default to `instance-link` and to the
 * right→left handles — unless the hint says `handles: 'auto'` (the §9
 * default), in which case the engine picks the sides from the geometry.
 * Ghosts (instances beyond the lens) get a tooltip saying so unless the
 * converter set `data.title`.
 */
/**
 * What a timeline step (docs §12) marks on a node: the card it is about, the
 * rows it set or the whole card, a card it created, one it removed (inert:
 * it takes no request and no reference). Undefined outside a step.
 */
function stepMarksOf(step: DiagramStep | undefined, id: string): Record<string, unknown> | undefined {
  if (!step) return undefined;
  const changed = step.changed?.[id];
  const created = step.created?.includes(id);
  const removed = step.removed?.includes(id);
  const about = step.about === id;
  const alerted = step.alerted?.includes(id);
  const given = step.given?.[id];
  if (!changed && !created && !removed && !about && !alerted && !given) return undefined;
  return {
    stepMark: removed ? 'removed' : created ? 'created' : changed === true ? 'changed' : undefined,
    ...(about ? { stepAbout: true } : {}),
    ...(about && step.probe ? { stepProbe: true } : {}),
    ...(alerted ? { stepAlert: true } : {}),
    ...(given ? { stepGiven: given } : {}),
    ...(Array.isArray(changed) ? { stepRows: changed.map(String) } : {}),
    ...(removed ? { inert: true } : {}),
  };
}

/**
 * The words the file gives for what a card shows at a step (docs §12,
 * `diagram.texts`), put on the card: a created card's tag, a ghost's
 * not-yet / removed tag, the ≈ and ◌ tooltips. Absent: the card's English.
 */
function stepWordsOf(texts: DiagramTexts | undefined, n: DiagramNode, marks: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!texts) return undefined;
  const out: Record<string, unknown> = {};
  if (marks?.stepMark === 'created' && texts.created) out.newTag = texts.created;
  if (n.type === 'ghost-card') {
    if (n.data?.notYet === true && texts.notYet) out.whenTag = texts.notYet;
    else if (n.data?.gone === true && texts.gone) out.whenTag = texts.gone;
  }
  if (texts.inexactTitle && n.type === 'instance-card') out.approxTitle = texts.inexactTitle;
  if (texts.notKnownTitle && n.type === 'instance-card') out.notKnownTitle = texts.notKnownTitle;
  if (marks?.stepGiven) {
    if (texts.givenDefault) out.givenDefaultTitle = texts.givenDefault;
    if (texts.givenStub) out.givenStubTitle = texts.givenStub;
  }
  return Object.keys(out).length ? out : undefined;
}

function prepareDiagram(diagram: Diagram): Diagram {
  const layout = diagram.layout ?? DEFAULT_LAYOUT;
  const autoHandles = layout.handles === 'auto';
  const step = diagram.step;
  const { childrenOf } = collectGroups(diagram.nodes);
  const nodes: DiagramNode[] = diagram.nodes.map((n) => {
    const marks = { ...stepMarksOf(step, n.id) };
    Object.assign(marks, stepWordsOf(diagram.texts, n, marks));
    if (childrenOf.has(n.id)) return Object.keys(marks).length ? { ...n, data: { ...n.data, ...marks } } : n; // a boundary: sized by the layout
    const size = measureDomainInstanceNode(n);
    const base =
      n.type === 'ghost-card' && typeof n.data?.title !== 'string'
        ? { ...n.data, title: `${n.data?.name} — beyond the lens (an instance of ${n.data?.module})` }
        : n.data;
    const data = Object.keys(marks).length ? { ...base, ...marks } : base;
    return {
      ...n,
      data,
      width: size.width,
      height: size.height,
      style: { ...n.style, width: size.width, height: size.height },
    };
  });
  const edges: DiagramEdge[] = diagram.edges.map((e) => ({
    ...e,
    type: e.type ?? INSTANCE_LINK_EDGE,
    ...(autoHandles
      ? {}
      : { sourceHandle: e.sourceHandle ?? 'source-right', targetHandle: e.targetHandle ?? 'target-left' }),
  }));
  // The step's cause (docs §12): a link from the card of the causing step to
  // this one, drawn over the arrangement (an overlay edge: not laid out, never
  // aggregated, carried to the box that folds an end away).
  const ids = new Set(nodes.map((n) => n.id));
  // Its end: the card the step is about; a refresh's group, else the first of its cards.
  const cause = step?.cause;
  const end = step?.about ?? step?.group ?? step?.cards?.[0];
  if (cause?.from && end && ids.has(cause.from) && ids.has(end) && cause.from !== end) {
    edges.push({
      id: `step-cause:${step?.step}`,
      source: cause.from,
      target: end,
      type: INSTANCE_LINK_EDGE,
      selectable: false,
      focusable: false,
      data: { rel: 'caused-by', label: cause.event ?? 'caused', overlay: true },
    });
  }
  return { ...diagram, layout, nodes, edges };
}

/**
 * A move between two timeline steps (either file carries a step, docs §12):
 * `keep`, in order, what may hold its place on the screen — the card the
 * step is about, a refresh's group, else its cards (one created there takes
 * the place of the ghost that stood for it), then the cards it changed; `show`, what must be on the screen — the card the callout is on
 * first, then the cards it names, changed, created, removed. Undefined for
 * any other update.
 */
const stepAnchorOf = (d: Diagram, before: Diagram): { keep: string[]; show: string[]; band?: number } | undefined => {
  if (!d.step && !before.step) return undefined;
  const s = d.step;
  if (!s) return { keep: [], show: [] };
  const target = s.about ?? s.group ?? s.cards?.[0];
  const changed = Object.keys(s.changed ?? {});
  return {
    keep: [...(s.about ? [s.about] : []), ...(s.group ? [s.group] : []), ...(s.cards ?? []), ...changed],
    show: [...(target ? [target] : []), ...(s.cards ?? []), ...changed, ...(s.created ?? []), ...(s.removed ?? [])],
    // the room the step's callout needs above its card: its lines, as it will draw them
    band: calloutHeight(s) + 12,
  };
};

/** A card created at a step was drawn as its ghost before (docs §9, §12): it takes the ghost's place. */
const ghostOf = (id: string): string => `ghost:${id}`;

/**
 * `autoHeight`: the layout is the engine's, so the height is taken from the
 * same group-aware layout run on the diagram projected at the current fold
 * levels (exactly what `DiagramRenderer` lays out). Rendered inside
 * `DiagramRenderer` to read the levels; it follows every fold change.
 */
function AutoHeight({ diagram, containerId }: { diagram: Diagram; containerId: string }) {
  const { levels } = useGroups();
  const height = useMemo(
    () =>
      layoutDiagram({ ...diagram, nodes: projectNodes(diagram.nodes, levels) }, diagram.layout ?? {}, undefined, {
        writeLeafSizes: false,
      }).height,
    [diagram, levels],
  );
  useLayoutEffect(() => {
    const el = document.getElementById(containerId);
    if (el) el.style.height = `${Math.ceil(height) + AUTO_HEIGHT_CHROME}px`;
  }, [containerId, height]);
  return null;
}

export default function DomainInstanceApp({
  diagram,
  containerId,
  fitView = true,
  storagePrefix,
}: DomainInstanceAppProps) {
  const { autoHeight = false, logo = true, minimap = true, legend = true } = useEngineOptions();
  const prepared = useMemo(() => prepareDiagram(diagram), [diagram]);
  // A rule not decided at this step (docs §9, §12: `val: "undecided"`) adds its line to the legend.
  const undecided = useMemo(
    () => prepared.nodes.some((n) => ((n.data?.compartments as { rows?: { val?: unknown }[] }[] | undefined) ?? []).some((sec) => (sec.rows ?? []).some((r) => r.val === 'undecided'))),
    [prepared],
  );
  // A row not exact at this step (docs §12) adds its word to the legend; one not known as of it
  // (after a fork, `known: false`, which wins over `exact: false`) adds its own.
  const { inexact, notKnown } = useMemo(() => {
    let inexact = false;
    let notKnown = false;
    for (const n of prepared.nodes) {
      for (const sec of (n.data?.compartments as { rows?: { exact?: unknown; known?: unknown }[] }[] | undefined) ?? []) {
        for (const r of sec.rows ?? []) {
          if (r.known === false) notKnown = true;
          else if (r.exact === false) inexact = true;
        }
      }
    }
    return { inexact, notKnown };
  }, [prepared]);
  // The operation menu (docs §13): the declared actions, then the operations, in the run's words.
  // Keyed by the words alone, so a new version with the same words keeps the same resolver.
  const runTextsKey = JSON.stringify(prepared.run?.texts ?? null);
  const resolveActions = useMemo(
    () => composeResolvers(declaredActionsResolver, operationsResolver(JSON.parse(runTextsKey) ?? undefined)),
    [runTextsKey],
  );
  // The legend's words about steps, from the file (docs §12, `diagram.texts`).
  const words = prepared.texts;
  // Ghosts at a timeline step (docs §12): not created yet, removed — each adds its line to the legend.
  const ghostsWhen = useMemo(
    () => ({
      notYet: prepared.nodes.some((n) => n.type === 'ghost-card' && n.data?.notYet === true),
      gone: prepared.nodes.some((n) => n.type === 'ghost-card' && n.data?.gone === true),
    }),
    [prepared],
  );
  // An exact step's marks (docs §12): values given by default or by a stub, alerts raised at the step.
  const stepMarks = useMemo(() => {
    const given = Object.values(prepared.step?.given ?? {}).flatMap((rows) => Object.values(rows));
    return { byDefault: given.includes('default'), byStub: given.includes('stub'), alerted: (prepared.step?.alerted?.length ?? 0) > 0 };
  }, [prepared]);

  return (
    <StoragePrefixContext.Provider value={storagePrefix}>
      <div className="specy-domain-instance">
        {/* Standalone SVG for the arrow-head marker — ReactFlow children land in a div, not the SVG */}
        <svg width="0" height="0" style={{ position: 'absolute', overflow: 'hidden' }} aria-hidden="true">
          <defs>
            <marker
              id="instance-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="11"
              markerHeight="11"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--ds-blue-700, #172741)" />
            </marker>
            <marker
              id="instance-cause-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="12"
              markerHeight="12"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 L 3 5 z" fill="#b86e00" />
            </marker>
          </defs>
        </svg>
        <DiagramRenderer
          diagram={prepared}
          containerId={containerId}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          storagePrefix={storagePrefix}
          fitView={fitView}
          fitViewOptions={FIT_VIEW_OPTIONS}
          graphEdits={false}
          editTargetOf={editTargetOf}
          resolveActions={resolveActions}
          anchorOf={stepAnchorOf}
          formerIdOf={ghostOf}
          minZoom={0.12}
          maxZoom={1.75}>
          {autoHeight && <AutoHeight diagram={prepared} containerId={containerId} />}
          <StepCallout step={prepared.step} />
          <CommandForm />
          <RunControls />
          <Background
            className="specy-instance-bg"
            variant={BackgroundVariant.Dots}
            gap={18}
            size={1.1}
            color="#d5d9dd"
          />
          <Controls showInteractive={false} position="bottom-right" />
          {/* Bottom-left, small: the engine's group-level panel owns the top-right
              corner and a top-left map would cover a boundary header once fitted.
              Lifted above the specy.ai logo when the host keeps it. */}
          {minimap && (
            <MiniMap
              pannable
              position="bottom-left"
              style={{ width: 160, height: 110, marginBottom: logo !== false ? 64 : undefined }}
              nodeColor={(n) => (n.data?.color as string | undefined) ?? '#e3e6e9'}
              nodeStrokeWidth={0}
              maskColor="rgba(246,247,248,.75)"
            />
          )}
          {legend && (
            <Panel position="bottom-center" className="specy-legend">
              <span className="specy-legend-item">
                <span className="specy-legend-line strong" />
                owns
              </span>
              <span className="specy-legend-item">
                <span className="specy-legend-line solid" />
                references
              </span>
              <span className="specy-legend-item">
                <span className="specy-legend-line quiet" />
                value
              </span>
              <span className="specy-legend-item">
                <span className="specy-legend-line dashed" />
                same value
              </span>
              {prepared.step?.cause && (
                <span className="specy-legend-item">
                  <span className="specy-legend-line cause" />
                  {words?.causedBy ?? 'caused by'}
                </span>
              )}
              {ghostsWhen.notYet && (
                <span className="specy-legend-item">
                  <span className="specy-legend-ghost" />
                  {words?.notYetLegend ?? 'not created yet'}
                </span>
              )}
              {ghostsWhen.gone && (
                <span className="specy-legend-item">
                  <span className="specy-legend-ghost gone" />
                  {words?.goneLegend ?? 'removed earlier'}
                </span>
              )}
              {stepMarks.byDefault && (
                <span className="specy-legend-item specy-legend-given">
                  <span className="specy-legend-mark">◇</span>
                  {words?.givenDefault ?? 'value given by default'}
                </span>
              )}
              {stepMarks.byStub && (
                <span className="specy-legend-item specy-legend-given">
                  <span className="specy-legend-mark">⚙</span>
                  {words?.givenStub ?? 'value given by a stub'}
                </span>
              )}
              {stepMarks.alerted && (
                <span className="specy-legend-item">
                  <span className="specy-legend-alert" />
                  {words?.alerted ?? 'alert raised at this step'}
                </span>
              )}
              {undecided && (
                <span className="specy-legend-item specy-legend-undecided" title={words?.undecidedTitle ?? 'Not decided at this step: a value it reads is not held'}>
                  {words?.undecided ?? '? not decided'}
                </span>
              )}
              {inexact && (
                <span className="specy-legend-item specy-legend-approx" title={words?.inexactTitle ?? 'Not exact at this step: the value at the end of the log'}>
                  {words?.inexact ?? '≈ value at the end of the log, not exact at this step'}
                </span>
              )}
              {notKnown && (
                <span className="specy-legend-item specy-legend-not-known" title={words?.notKnownTitle ?? NOT_KNOWN_TITLE}>
                  {words?.notKnown ?? '◌ not known as of this step'}
                </span>
              )}
              <span className="specy-legend-hint">double-click an instance to open it</span>
            </Panel>
          )}
        </DiagramRenderer>
      </div>
    </StoragePrefixContext.Provider>
  );
}
