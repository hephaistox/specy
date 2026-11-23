import type React from 'react';
import type {
  AppState,
  Metamodel,
  Model,
  ModelElement,
  ModelRelation,
  CanvasNode,
  CanvasEdge,
  CanvasDiagram,
  DeclaredNodeAction,
} from './types';
import { canvasDiagramToReactFlow } from './types';
import { pickSides, type Rect, type SidePair } from './utils/edge-geometry';

// ---------------------------------------------------------------------------
// Metamodel — software architecture (C4-inspired), see
// metamodels/src/metamodels/SOFTWARE-ARCHITECTURE-METAMODEL.md
// ---------------------------------------------------------------------------

const architectureMetamodel: Metamodel = {
  name: 'software-architecture',
  elementTypes: [
    { name: 'person', description: 'Human role interacting with the system (C4 L1). Drawn as a node.' },
    { name: 'externalSystem', description: 'Opaque system outside the boundary; may provide/consume interfaces. Drawn as a node.' },
    { name: 'system', description: 'The one system in focus. Drawn as the outer frame.' },
    { name: 'boundedContext', description: 'Optional DDD grouping over components. Not drawn; shown as a component subtitle.' },
    { name: 'container', description: 'Separately deployable unit with a technology string. Drawn as a foldable group when it has components, else as a plain node.' },
    { name: 'component', description: 'Logical unit inside a container; realizes domain modules; provides/requires ports. Drawn as a group member.' },
    { name: 'interface', description: 'First-class typed contract (ports). Not drawn in v1; referenced by name in provides/requires rows and edge labels.' },
    { name: 'channel', description: 'Named topic/queue hosted on a broker container; carries message types. Drawn as a member of the broker group.' },
    { name: 'environment', description: 'Deployment placement + replica hints. Not drawn in v1.' },
  ],
  relationTypes: [
    { name: 'connect', description: 'Directed wire consumer → provider. data: { interface?, protocol, style: sync|async|streaming, description? }. Drawn as an edge.' },
    { name: 'publishes', description: 'Component publishes message types to a channel. data: { messages: string[] }. Drawn as a dashed edge.', sourceElementType: 'component', targetElementType: 'channel' },
    { name: 'subscribes', description: 'Component subscribes to a channel. Drawn as a dashed edge.', sourceElementType: 'component', targetElementType: 'channel' },
    { name: 'provides', description: 'Provided port. Body row, not an edge.', targetElementType: 'interface' },
    { name: 'requires', description: 'Required port. Body row, not an edge.', targetElementType: 'interface' },
    { name: 'realizes', description: 'Traceability to domain modules. Body row.' },
    { name: 'satisfies', description: 'Traceability to system requirements. Body row.' },
    { name: 'hostedOn', description: 'Channel hosted on a broker container. Expressed by group membership.', sourceElementType: 'channel', targetElementType: 'container' },
    { name: 'deploys', description: 'Environment deploys container (replicas). Not drawn in v1.', sourceElementType: 'environment', targetElementType: 'container' },
  ],
};

// ---------------------------------------------------------------------------
// Model — the Sniplink URL shortener, transcribed from
// metamodels/examples/url-shortener/url-shortener.arch
// ---------------------------------------------------------------------------

const MODEL_ID = 'sniplink-architecture';

/** Containers drawn as foldable groups (they have components / channels). */
const GROUP_CONTAINERS = new Set(['EdgeApi', 'RedirectEdge', 'SafetyWorker', 'AnalyticsService', 'EventBus']);

/** Component / channel → hosting container (group membership). */
const containerOf: Record<string, string> = {
  LinkController: 'EdgeApi',
  ApiGateway: 'EdgeApi',
  DomainManager: 'EdgeApi',
  RedirectResolver: 'RedirectEdge',
  SafetyScanner: 'SafetyWorker',
  ClickAggregator: 'AnalyticsService',
  AnalyticsReader: 'AnalyticsService',
  linkEvents: 'EventBus',
  clickEvents: 'EventBus',
};

type KvRow = { key: string; value: string };

function row(key: string, values?: string[] | string): KvRow | null {
  if (!values || values.length === 0) return null;
  return { key, value: Array.isArray(values) ? values.join(', ') : values };
}

function kv(rows: (KvRow | null)[]): { kind: 'kv'; rows: KvRow[] } | undefined {
  const kept = rows.filter((r): r is KvRow => r !== null);
  return kept.length > 0 ? { kind: 'kv', rows: kept } : undefined;
}

function person(id: string, description: string): ModelElement {
  return { id, type: 'person', data: { name: id, kind: 'person', kindLabel: 'Person', subtitle: description } };
}

function externalSystem(
  id: string,
  description: string,
  opts: { provides?: string[]; realizes?: string[]; actions?: DeclaredNodeAction[] },
): ModelElement {
  return {
    id,
    type: 'externalSystem',
    data: {
      name: id,
      kind: 'externalSystem',
      kindLabel: 'External system',
      align: 'left',
      subtitle: description,
      body: kv([row('provides', opts.provides), row('realizes', opts.realizes)]),
      actions: opts.actions,
    },
  };
}

function container(
  id: string,
  description: string,
  technology: string,
  opts: { provides?: string[]; satisfies?: string[] } = {},
): ModelElement {
  const isGroup = GROUP_CONTAINERS.has(id);
  return {
    id,
    type: 'container',
    data: {
      name: id,
      kind: 'container',
      kindLabel: 'Container',
      subtitle: technology,
      description,
      provides: opts.provides,
      satisfies: opts.satisfies,
      // Group boxes show name + technology only; plain containers get the ER body.
      ...(isGroup
        ? { level: 3 }
        : { align: 'left', attributes: [description], body: kv([row('provides', opts.provides), row('satisfies', opts.satisfies)]) }),
    },
  };
}

function component(
  id: string,
  description: string,
  opts: {
    boundedContext: string;
    provides?: string[];
    requires?: string[];
    publishes?: string;
    subscribes?: string[];
    realizes?: string[];
    satisfies?: string[];
    actions?: DeclaredNodeAction[];
  },
): ModelElement {
  return {
    id,
    type: 'component',
    data: {
      name: id,
      kind: 'component',
      kindLabel: 'Component',
      align: 'left',
      subtitle: `«${opts.boundedContext}»`,
      attributes: [description],
      body: kv([
        row('provides', opts.provides),
        row('requires', opts.requires),
        row('publishes', opts.publishes),
        row('subscribes', opts.subscribes),
        row('realizes', opts.realizes),
        row('satisfies', opts.satisfies),
      ]),
      actions: opts.actions,
    },
  };
}

function channel(id: string, description: string, opts: { carries: string[]; meta?: string }): ModelElement {
  return {
    id,
    type: 'channel',
    data: {
      name: id,
      kind: 'channel',
      kindLabel: 'Channel',
      align: 'left',
      subtitle: `on ${containerOf[id]}`,
      attributes: [description],
      body: kv([row('carries', opts.carries), row('meta', opts.meta)]),
    },
  };
}

const elements: ModelElement[] = [
  // Level 1 — persons and external systems
  person('Visitor', 'An anonymous consumer who follows a short link in a browser'),
  person('Publisher', 'A registered user who shortens URLs, manages links, and reads analytics'),
  person('Developer', 'A third-party integrator who drives Sniplink through its public HTTP API'),
  externalSystem('GoogleSafeBrowsing', 'Google Safe Browsing — external URL threat-intelligence API', {
    provides: ['ThreatLookup'],
    realizes: ['"Link Safety Scanning"'],
    actions: [{ label: 'Google Safe Browsing docs', href: 'https://developers.google.com/safe-browsing' }],
  }),
  externalSystem('AcmeCdn', 'Edge CDN / TLS terminator fronting the redirect hot path (also serves custom-domain certs)', {
    provides: ['EdgeRouting'],
  }),
  externalSystem('LetsEncrypt', 'ACME certificate authority used to provision SSL for verified custom domains', {
    provides: ['AcmeIssuance'],
    realizes: ['"Custom Domains"'],
  }),

  // The system in focus (drawn as the frame)
  {
    id: 'Sniplink',
    type: 'system',
    data: {
      name: 'Sniplink',
      description: 'The Sniplink platform: link shortening, redirect, analytics, safety, API',
      satisfies: ['REQ-NFR-008', 'REQ-NFR-009', 'REQ-NFR-020'],
      boundedContexts: ['LinkShortening', 'SafetyScanning', 'Redirecting', 'Analytics', 'ApiAccess', 'CustomDomains'],
    },
  },

  // Level 2 — containers
  container('EdgeApi', 'Edge HTTP service: link write-side, public API, custom domains', 'Clojure/Ring + Reitit', {
    provides: ['LinkCommands', 'LinkQueries', 'PublicApi'],
    satisfies: ['REQ-NFR-005', 'REQ-NFR-008'],
  }),
  container('RedirectEdge', 'Low-latency redirect service on the consumer hot path', 'Rust/Axum', {
    provides: ['RedirectApi'],
    satisfies: ['REQ-NFR-001', 'REQ-NFR-004', 'REQ-NFR-006'],
  }),
  container('SafetyWorker', 'Safety scanning + periodic re-scan worker', 'Clojure', {
    provides: ['SafetyScanning'],
    satisfies: ['REQ-SAF-001', 'REQ-SAF-009'],
  }),
  container('AnalyticsService', 'Click-analytics aggregation + read API', 'Clojure + ClickHouse client', {
    provides: ['AnalyticsQueries', 'ClickIngest'],
    satisfies: ['REQ-ANA-003', 'REQ-NFR-011', 'REQ-NFR-019'],
  }),
  container('Console', 'Publisher web console (SPA): create links, manage, read analytics', 'TypeScript/React SPA'),
  container('EventBus', 'Event broker for first-class async channels', 'Kafka'),
  container('LinkDb', 'Relational store for links, domains, API clients', 'PostgreSQL'),
  container('AnalyticsDb', 'Columnar store for click aggregates', 'ClickHouse'),
  container('SafetyCache', 'Cache of recent safety verdicts (degraded-mode fallback)', 'Redis', {
    satisfies: ['REQ-NFR-014'],
  }),

  // Level 3 — components
  component('LinkController', 'HTTP edge for link lifecycle commands & queries', {
    boundedContext: 'LinkShortening',
    provides: ['LinkCommands', 'LinkQueries'],
    requires: ['SafetyScanning'],
    publishes: 'LinkShortened, LinkDeactivated → linkEvents',
    realizes: ['"Link Shortening"', '"Link Management"'],
    satisfies: ['REQ-LNK-001', 'REQ-LNK-003'],
    actions: [
      { label: 'Open domain module', href: '/domain/link-shortening/' },
      { label: 'REQ-LNK-001', href: '/sysreq/#REQ-LNK-001', group: 'satisfies' },
    ],
  }),
  component('ApiGateway', 'Authentication, per-publisher rate limiting, and API translation', {
    boundedContext: 'ApiAccess',
    provides: ['PublicApi'],
    requires: ['LinkCommands', 'AnalyticsQueries'],
    realizes: ['"API Access"', '"API Gateway"'],
    satisfies: ['REQ-API-002', 'REQ-API-003', 'REQ-NFR-007', 'REQ-NFR-010'],
  }),
  component('DomainManager', 'Custom-domain setup, DNS verification, SSL orchestration', {
    boundedContext: 'CustomDomains',
    provides: ['CustomDomainProvisioning'],
    realizes: ['"Custom Domains"', '"Domain Management"'],
    satisfies: ['REQ-DOM-001', 'REQ-DOM-002', 'REQ-DOM-003'],
  }),
  component('RedirectResolver', 'Resolves a slug to a redirect decision with safety gating', {
    boundedContext: 'Redirecting',
    provides: ['RedirectApi'],
    requires: ['LinkQueries', 'SafetyScanning'],
    publishes: 'ClickRecorded → clickEvents',
    realizes: ['"Redirect"', '"Click Handling"'],
    satisfies: ['REQ-RED-001', 'REQ-RED-003', 'REQ-NFR-001'],
  }),
  component('SafetyScanner', 'Scans URLs, caches verdicts, and re-scans periodically', {
    boundedContext: 'SafetyScanning',
    provides: ['SafetyScanning'],
    requires: ['ThreatLookup'],
    publishes: 'UrlFlaggedAsUnsafe → linkEvents',
    realizes: ['"Link Safety Scanning"', '"Safety Scanning"'],
    satisfies: ['REQ-SAF-001', 'REQ-NFR-014', 'REQ-NFR-015'],
    actions: [
      { label: 'Open domain module', href: '/domain/link-safety-scanning/' },
      { label: 'Open in navigator', navigate: true },
    ],
  }),
  component('ClickAggregator', 'Subscribes to click events and maintains per-link aggregates', {
    boundedContext: 'Analytics',
    provides: ['ClickIngest'],
    subscribes: ['clickEvents'],
    realizes: ['"Auto-Channel Analytics"', '"Analytics"'],
    satisfies: ['REQ-ANA-004', 'REQ-ANA-006', 'REQ-NFR-011'],
  }),
  component('AnalyticsReader', 'Serves aggregated, channel-attributed analytics reads', {
    boundedContext: 'Analytics',
    provides: ['AnalyticsQueries'],
    realizes: ['"Auto-Channel Analytics"', '"Analytics"'],
    satisfies: ['REQ-ANA-003', 'REQ-ANA-007'],
  }),

  // Channels — hosted on the broker container
  channel('linkEvents', 'Link lifecycle + safety-flag fan-out', {
    carries: ['LinkShortened', 'LinkDeactivated', 'UrlFlaggedAsUnsafe'],
  }),
  channel('clickEvents', 'Recorded clicks fanned out to analytics (one-to-many)', {
    carries: ['ClickRecorded'],
    meta: 'delivery = at-least-once, retention = 7d',
  }),
];

type ConnectorStyle = 'sync' | 'async' | 'streaming';

function connect(
  id: string,
  source: string,
  target: string,
  protocol: string,
  style: ConnectorStyle,
  iface?: string,
  description?: string,
): ModelRelation {
  return {
    id,
    type: 'connect',
    sourceElementId: source,
    targetElementId: target,
    data: { interface: iface, protocol, style, description },
  };
}

const relations: ModelRelation[] = [
  // People into the system (front doors)
  connect('c01', 'Visitor', 'AcmeCdn', 'HTTPS', 'sync', 'EdgeRouting', 'Consumers hit the CDN/TLS edge first (TLS 1.2+, REQ-NFR-008)'),
  connect('c02', 'AcmeCdn', 'RedirectEdge', 'HTTP/2', 'sync', 'RedirectApi', 'CDN forwards the slug to the redirect service'),
  connect('c03', 'Publisher', 'Console', 'HTTPS', 'sync'),
  connect('c04', 'Developer', 'EdgeApi', 'REST/JSON', 'sync', 'PublicApi', 'Third-party developers drive the public API directly (REQ-API-001)'),
  // SPA into the edge API
  connect('c05', 'Console', 'EdgeApi', 'REST/JSON', 'sync', 'LinkCommands'),
  connect('c06', 'Console', 'EdgeApi', 'REST/JSON', 'sync', 'LinkQueries'),
  connect('c07', 'Console', 'AnalyticsService', 'REST/JSON', 'sync', 'AnalyticsQueries'),
  // API gateway translating into domain commands/queries (ACL)
  connect('c08', 'ApiGateway', 'LinkController', 'in-process', 'sync', 'LinkCommands'),
  connect('c09', 'ApiGateway', 'AnalyticsReader', 'gRPC', 'sync', 'AnalyticsQueries'),
  // Link write-side requires the safety gate before creation (REQ-LNK-008)
  connect('c10', 'LinkController', 'SafetyScanner', 'gRPC', 'sync', 'SafetyScanning'),
  // Redirect hot path: resolve link + cheap cached safety check
  connect('c11', 'RedirectResolver', 'LinkController', 'gRPC', 'sync', 'LinkQueries'),
  connect('c12', 'RedirectResolver', 'SafetyScanner', 'gRPC', 'sync', 'SafetyScanning', 'Cached safety status only — stays within the 200ms p95 budget (REQ-NFR-001)'),
  // Edge to external systems
  connect('c13', 'SafetyScanner', 'GoogleSafeBrowsing', 'HTTPS/REST', 'async', 'ThreatLookup', 'External threat lookup; circuit-broken with cache fallback (REQ-NFR-014, REQ-NFR-015)'),
  connect('c14', 'SafetyScanner', 'SafetyCache', 'RESP', 'sync', undefined, 'Read/write the verdict cache backing degraded-mode operation (REQ-NFR-014)'),
  connect('c15', 'DomainManager', 'LetsEncrypt', 'ACME/HTTPS', 'async', 'AcmeIssuance', 'Provision SSL for a verified custom domain (REQ-DOM-003)'),
  // Async: analytics consumes recorded clicks off the channel
  connect('c16', 'ClickAggregator', 'AnalyticsService', 'Kafka', 'async', 'ClickIngest', 'Click ingestion fan-out (one-to-many) via the clickEvents channel (REQ-ANA-004)'),
  // Persistence edges
  connect('c17', 'LinkController', 'LinkDb', 'JDBC', 'sync'),
  connect('c18', 'DomainManager', 'LinkDb', 'JDBC', 'sync'),
  connect('c19', 'ApiGateway', 'LinkDb', 'JDBC', 'sync'),
  connect('c20', 'AnalyticsReader', 'AnalyticsDb', 'HTTP/native', 'sync'),
  connect('c21', 'ClickAggregator', 'AnalyticsDb', 'HTTP/native', 'sync'),
  // Channels
  { id: 'p01', type: 'publishes', sourceElementId: 'LinkController', targetElementId: 'linkEvents', data: { messages: ['LinkShortened', 'LinkDeactivated'] } },
  { id: 'p02', type: 'publishes', sourceElementId: 'RedirectResolver', targetElementId: 'clickEvents', data: { messages: ['ClickRecorded'] } },
  { id: 'p03', type: 'publishes', sourceElementId: 'SafetyScanner', targetElementId: 'linkEvents', data: { messages: ['UrlFlaggedAsUnsafe'] } },
  { id: 's01', type: 'subscribes', sourceElementId: 'ClickAggregator', targetElementId: 'clickEvents', data: {} },
];

const architectureModel: Model = {
  id: MODEL_ID,
  name: 'Sniplink — software architecture',
  metamodel: 'software-architecture',
  elements,
  relations,
};

// ---------------------------------------------------------------------------
// Diagram visual layer
// ---------------------------------------------------------------------------

const accentColor = '#F65D60';

const syncEdgeStyle: React.CSSProperties = { stroke: accentColor, strokeWidth: 1.8 };
const asyncEdgeStyle: React.CSSProperties = { stroke: accentColor, strokeWidth: 1.6, strokeDasharray: '6 4' };
const streamingEdgeStyle: React.CSSProperties = { stroke: accentColor, strokeWidth: 1.6, strokeDasharray: '2 3' };

function edgeStyleFor(relation: ModelRelation): React.CSSProperties {
  if (relation.type !== 'connect') return asyncEdgeStyle;
  switch (relation.data?.style as ConnectorStyle | undefined) {
    case 'async':
      return asyncEdgeStyle;
    case 'streaming':
      return streamingEdgeStyle;
    default:
      return syncEdgeStyle;
  }
}

function labelFor(relation: ModelRelation): string | undefined {
  const d = relation.data ?? {};
  switch (relation.type) {
    case 'connect':
      return d.interface ? `${d.interface as string} · ${d.protocol as string}` : (d.protocol as string | undefined);
    case 'publishes':
      return `publishes ${((d.messages as string[] | undefined) ?? []).join(', ')}`;
    case 'subscribes':
      return 'subscribes';
    default:
      return undefined;
  }
}

/**
 * A component → its own container edge would render as a stub into the group
 * header and become a self-loop once the group folds; the relation stays in
 * the model but is not drawn.
 */
const NOT_DRAWN = new Set(['c16']);

// Layout: absolute coordinates (members are converted to parent-relative by
// canvasDiagramToReactFlow). Persons + the CDN on the left, the system frame
// in the middle with the container groups, the other externals on the right.
const nodeLayout: Record<string, { x: number; y: number; w: number; h: number }> = {
  // Persons and the front-door CDN
  Publisher:          { x: 40,   y: 150, w: 200, h: 80 },
  Developer:          { x: 40,   y: 290, w: 200, h: 80 },
  Visitor:            { x: 40,   y: 560, w: 200, h: 80 },
  AcmeCdn:            { x: 40,   y: 690, w: 200, h: 110 },

  // Row 1 — SPA, edge API and its persistence
  Console:            { x: 340,  y: 150, w: 220, h: 90 },
  LinkDb:             { x: 340,  y: 460, w: 220, h: 90 },
  EdgeApi:            { x: 600,  y: 130, w: 580, h: 310 },
  LinkController:     { x: 620,  y: 180, w: 170, h: 240 },
  ApiGateway:         { x: 800,  y: 180, w: 170, h: 240 },
  DomainManager:      { x: 980,  y: 180, w: 170, h: 240 },

  // Row 2 — redirect hot path, analytics, safety
  RedirectEdge:       { x: 600,  y: 500, w: 240, h: 300 },
  RedirectResolver:   { x: 620,  y: 550, w: 200, h: 230 },
  AnalyticsService:   { x: 880,  y: 500, w: 400, h: 300 },
  ClickAggregator:    { x: 900,  y: 550, w: 170, h: 230 },
  AnalyticsReader:    { x: 1090, y: 550, w: 170, h: 230 },
  SafetyWorker:       { x: 1320, y: 500, w: 240, h: 300 },
  SafetyScanner:      { x: 1340, y: 550, w: 200, h: 230 },

  // Row 3 — broker, datastores, cache
  EventBus:           { x: 340,  y: 860, w: 520, h: 180 },
  linkEvents:         { x: 360,  y: 910, w: 230, h: 100 },
  clickEvents:        { x: 610,  y: 910, w: 230, h: 100 },
  AnalyticsDb:        { x: 900,  y: 910, w: 220, h: 90 },
  SafetyCache:        { x: 1340, y: 910, w: 200, h: 90 },

  // External systems on the right
  LetsEncrypt:        { x: 1640, y: 150, w: 220, h: 110 },
  GoogleSafeBrowsing: { x: 1640, y: 560, w: 220, h: 110 },
};

const FRAME = { x: 300, y: 60, w: 1290, h: 1120 };

/** Handle sides that the centre-delta rule would get wrong (keyed by relation id). */
const sideOverrides: Record<string, SidePair> = {
  c05: { fromSide: 'right', toSide: 'left' },
  c06: { fromSide: 'bottom', toSide: 'left' },
  c07: { fromSide: 'bottom', toSide: 'left' },
  c10: { fromSide: 'bottom', toSide: 'top' },
  c12: { fromSide: 'bottom', toSide: 'bottom' },
  c18: { fromSide: 'bottom', toSide: 'right' },
  c19: { fromSide: 'bottom', toSide: 'right' },
  p01: { fromSide: 'left', toSide: 'top' },
  p03: { fromSide: 'bottom', toSide: 'top' },
};

/** Hand-placed control points for the long edges (draggable; persisted under `architecture-edge-points`). */
const waypoints: Record<string, { x: number; y: number }[]> = {
  c07: [{ x: 450, y: 450 }, { x: 860, y: 450 }],
  c12: [{ x: 720, y: 845 }, { x: 1440, y: 845 }],
  p01: [{ x: 580, y: 300 }, { x: 580, y: 880 }],
  p03: [{ x: 1440, y: 830 }, { x: 475, y: 830 }],
};

function rectOf(elementId: string): Rect {
  const l = nodeLayout[elementId];
  if (!l) throw new Error(`Missing nodeLayout entry for element id "${elementId}"`);
  return { x: l.x, y: l.y, width: l.w, height: l.h };
}

function sidesFor(relation: ModelRelation): SidePair {
  return sideOverrides[relation.id] ?? pickSides(rectOf(relation.sourceElementId), rectOf(relation.targetElementId));
}

function nodeTypeFor(element: ModelElement): string {
  return element.type === 'container' && GROUP_CONTAINERS.has(element.id) ? 'er-group' : 'er-concept';
}

// ---------------------------------------------------------------------------
// Build canvas diagram
// ---------------------------------------------------------------------------

const systemElement = elements.find((e) => e.type === 'system')!;

const architectureCanvasDiagram: CanvasDiagram = {
  id: 'diagram-sniplink-architecture',
  name: 'Sniplink — software architecture',
  nodes: [
    {
      id: 'node-frame',
      type: 'er-frame',
      x: FRAME.x,
      y: FRAME.y,
      width: FRAME.w,
      height: FRAME.h,
      data: {
        modelRef: { modelId: MODEL_ID, elementId: systemElement.id },
        name: 'Sniplink — system in focus\nlink shortening · redirect · analytics · safety · API',
        selectable: false,
        draggable: false,
        zIndex: -1,
      },
    } as CanvasNode,
    ...elements
      .filter((element) => element.type !== 'system')
      .map((element): CanvasNode => {
        const layout = nodeLayout[element.id];
        if (!layout) {
          throw new Error(`Missing nodeLayout entry for element id "${element.id}"`);
        }
        const host = containerOf[element.id];
        return {
          id: `node-${element.id}`,
          type: nodeTypeFor(element),
          x: layout.x,
          y: layout.y,
          width: layout.w,
          height: layout.h,
          ...(host ? { parent: `node-${host}` } : {}),
          data: {
            modelRef: { modelId: MODEL_ID, elementId: element.id },
            ...element.data,
          },
        };
      }),
  ],
  edges: relations
    .filter((relation) => !NOT_DRAWN.has(relation.id))
    .map((relation): CanvasEdge => {
      const { fromSide, toSide } = sidesFor(relation);
      return {
        id: `edge-${relation.id}`,
        fromNode: `node-${relation.sourceElementId}`,
        toNode: `node-${relation.targetElementId}`,
        fromSide,
        toSide,
        toEnd: 'arrow',
        color: accentColor,
        // JSON Canvas top-level `label` — the converter copies it to `data.label`.
        label: labelFor(relation),
        data: {
          edgeType: 'er-edge',
          style: edgeStyleFor(relation),
          markerEnd: 'url(#er-arrow)',
          modelRef: { modelId: MODEL_ID, relationId: relation.id },
          description: relation.data?.description,
          points: (waypoints[relation.id] ?? []).map((p, i) => ({ id: `${relation.id}-${i}`, active: true, ...p })),
        },
      };
    }),
};

// ---------------------------------------------------------------------------
// Export AppState
// ---------------------------------------------------------------------------

export const architectureAppState: AppState = {
  metamodels: [architectureMetamodel],
  models: [architectureModel],
  diagrams: [canvasDiagramToReactFlow(architectureCanvasDiagram)],
};
