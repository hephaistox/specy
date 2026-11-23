# `state-machine` renderer (UML statechart)

Implementation notes for the renderer behind `model.metamodel = "state-machine"`
(contract: `docs/DERIVED-DIAGRAMS.md` §4). It is a port of the Specy
Navigator's `buildStateGraph` + `StateNode` / `InitialNode` / `SelfLoopEdge` /
`BowEdge` / `FanEdge` (`app/diagram.js`, deleted in app commit `021b22d`
once the Navigator rendered through this engine) onto the engine's
`DiagramRenderer`.

The previous timeline renderer was **renamed**, not removed: it is now
`src/StateTimelineApp.tsx` / `.css`, registered as `state-timeline`, and still
reads `window.STATEMACHINE` (dev page `statemachine.html`).

## Files

| File | Role |
| --- | --- |
| `src/StateChartApp.tsx` | Renderer (default export, `RendererProps`). Wraps `DiagramRenderer` in `StoragePrefixContext`, adds the dots background, `Controls`, the shared `<marker id="sm-arrow">`, and honours `EngineOptions` (`wheel: 'page'` → `panOnScroll={false}`; `interactive: false` → `elementsSelectable={false}`; `autoHeight` → `container.style.height = max(180, layoutHeight + 40)`). |
| `src/StateChartApp.css` | `.specy-state`, `.specy-state-name`, `.specy-state-invs`, `.specy-state-inv`, `.specy-sm-initial`, `.specy-handle`, `.specy-sm-edge`, `.specy-sm-label`, `.specy-sm-arrow` on `ds-tokens.css` variables with hex fallbacks. Scoped under `.specy-statechart` where it overrides shared rules (edge hover width from `NodeShell.css`, the generic lines background of `DiagramRenderer`). |
| `src/statechart-geometry.ts` | All non-component code: constants (`SM_HEAD 33`, `SM_ROW 16`, `SM_DOT 16`, type names, handle ids, bow offsets), `stateSize`, `smLabel`, `smCrosses`, `smBowOffset`, `measureStateChartNode`, `buildStateChart`. |
| `src/components/StateChartNodes.tsx` | `StateNode` (`sm-state`) and `InitialNode` (`sm-initial`). |
| `src/components/StateChartEdges.tsx` | `TransitionEdge` (`sm-transition`), switching on `data.route`. |
| `statechart.html`, `src/statechart-main.tsx`, `src/statechart-data.ts` | Dev page mounting the renderer directly (ReactFlowProvider + EngineOptionsContext) on a sample `DiagramFile`. |
| `examples/diagrams/statechart-sample.json` | The same sample as a file (generated from `statechart-data.ts`). |

## Pipeline (`buildStateChart`)

1. **Size** every node: `sm-initial` → 16 × 16; `sm-state` → `stateSize(data)`
   (`36 + name.length × 7`, widened to `30 + (inv.length + 4) × 5.8` per
   invariant, clamped 110–250; height `33 + (n ? 6 + n × 16 : 0)`, +3 when
   final with invariants). Explicit `width`/`height` on a node wins.
2. **Layout** with `layoutDiagram(diagram, { rankdir: 'TB', nodesep: 55, ranksep: 65, marginx: 24, marginy: 20, shelf: false })`
   (the file's `diagram.layout` may override those numbers). Self-loops are
   skipped by `layoutDiagram` already; nodes that come with a `position` are
   left alone. Sizes are mirrored onto `node.style` so `DiagramRenderer`
   treats the nodes as dimensioned on first paint.
3. **Route** each edge from the laid-out centre boxes (not the dagre graph
   object, so authored positions take part too):

| `data.route` | When | Extra `data` fields |
| --- | --- | --- |
| `selfloop` | `source === target` | `w` (state width), `n` (index among loops on that state; nests arcs outward, labels stepped 16 px) |
| `bow` (back) | target centre above source centre − 10 | `side: -1`, `back: true` — arc round the left, label outside |
| `bow` (long) | edge spans more than the two half-heights + 80 **and** its straight chord passes within `width/2 + 26` of an intermediate state; first of `-110, 110, -180, 180` that clears (else `-110`) | `k` (signed sideways offset) |
| `fan` | everything else | `so` / `to` (horizontal offsets of the endpoints along the source-bottom / target-top borders, siblings sorted by the other end's x, step `min(30, (width − 20) / n)`), `li` (label stagger index, × 14 px) |

   Fan offsets are computed for every non-self edge before classification,
   as in the Navigator. Every edge gets `type: 'sm-transition'`,
   `sourceHandle: 'source-bottom'`, `targetHandle: 'target-top'`, and keeps
   its original `data` (`modelRef`, `operation`, `guard`).

4. **Draw**: the edge component builds the cubic bezier `d` string and label
   anchor for its route (verbatim ports of `SelfLoopEdge`, `BowEdge`,
   `FanEdge`), renders it with `BaseEdge` (`markerEnd="url(#sm-arrow)"`,
   navy 1.2 px) and the label `operation [guard]` (guard cut at 30 chars)
   through `EdgeLabelRenderer` on a `#f6f7f8` chip, Fira Code 9 px.

## Handles

States expose exactly `target-top` and `source-bottom`; the initial bullet
only `source-bottom`. All are `.specy-handle` (invisible, 1 × 1,
`pointer-events: none`). `DiagramRenderer` pre-populates an 8-handle set from
`style.width/height` so edges render before measurement; the real handle
bounds replace it after the first measure.

## Deviations from the Navigator / contract

- `fitView` padding is `DiagramRenderer`'s hardcoded 0.3 (Navigator: 0.12,
  `maxZoom: 1`); `minZoom`/`maxZoom` are React Flow defaults.
- Edge labels are HTML (`EdgeLabelRenderer`) instead of `BaseEdge`'s SVG
  label; same anchor points, same typography.
- Routing is classified from the *computed* layout. Positions the user
  persisted in localStorage (applied later by `DiagramRenderer`) move the
  nodes but do not re-classify the edges — the paths still follow the live
  handle positions, only the fan/bow choice is frozen.
- `autoHeight` does not clamp at 520 px (the Navigator did); the host caps it
  with CSS `max-height`.
- The `<marker id="sm-arrow">` id is document-global; several statecharts on
  one page share the same (identical) marker.
