import { Fragment, useCallback, useState } from 'react';
import { ViewportPortal, useNodesStore, useViewportStore, type NodesStore, type ViewportStore } from '@xyflow/react';
import type { DiagramStep } from '../types';
import { KIND_ICON, VIA_ICON, calloutParts } from '../stepCallout';

/**
 * The step being looked at (docs/DERIVED-DIAGRAMS.md §12), drawn on top of
 * the card it is about, above its head: what ran, what it did or why it was
 * refused. It lies over the diagram in the viewport's coordinates — it never
 * resizes the card, so nothing moves for it — and takes no pointer events.
 * When the card is folded away, it goes on the box that holds it; when the
 * diagram does not draw the card, nothing is drawn (the host's stepper says it).
 * A refresh is about several cards: it goes on the group holding them (above
 * its header, over the column of its first card), else on the first of them. When the view leaves no room above
 * the card (it sits near the top of the canvas), the callout goes below it;
 * with no room there either, it stays at the canvas's top edge.
 */

/** As wide as its card, within these bounds (a group can be much wider). */
const MIN_WIDTH = 240;
const MAX_WIDTH = 420;
/** Between the callout and its card. */
const GAP = 6;



export default function StepCallout({ step }: { step: DiagramStep | undefined }) {
  const about = step?.about ?? step?.group ?? step?.cards?.[0];
  const inner = !step?.about && step?.group ? step.cards?.[0] : undefined;
  // The drawn box of the card (or of the folded group that hides it), as one string so the
  // callout re-renders only when that box moves or resizes.
  const box = useNodesStore(
    useCallback(
      (s: NodesStore) => {
        if (!about) return '';
        let n = s.nodeLookup.get(about);
        for (let guard = 0; n && n.hidden && n.parentId && guard < 64; guard++) n = s.nodeLookup.get(n.parentId);
        if (!n || n.hidden) return '';
        const p = n.internals.positionAbsolute;
        const w = n.measured?.width ?? n.width ?? 0;
        const h = n.measured?.height ?? n.height ?? 0;
        // on a group, over the column of the card it holds (when that card is drawn inside it)
        const c = inner ? s.nodeLookup.get(inner) : undefined;
        const cx = c && !c.hidden ? c.internals.positionAbsolute.x : undefined;
        const x = cx !== undefined && cx >= p.x && cx < p.x + w ? Math.max(p.x, Math.min(cx, p.x + w - Math.min(MAX_WIDTH, w))) : p.x;
        return `${n.id === about ? '' : 'folded'}|${x}|${p.y}|${w - (x - p.x)}|${h}`;
      },
      [about, inner],
    ),
  );
  // The view (vertical translation, zoom, canvas height): where there is room for the callout.
  const view = useViewportStore(useCallback((s: ViewportStore) => `${s.transform[1]}|${s.transform[2]}|${s.height}`, []));
  // Its own height (flow units: offsetHeight ignores the viewport's scale), followed as its text changes.
  const [height, setHeight] = useState(0);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!step || !box) return null;
  const [where, xs, ys, ws, hs] = box.split('|');
  const x = Number(xs);
  const y = Number(ys);
  const cardHeight = Number(hs);
  const width = Math.max(Math.min(Number(ws), MAX_WIDTH), MIN_WIDTH);
  const [ty, zoom, paneHeight] = view.split('|').map(Number);
  const room = (top: number) => top * zoom + ty;
  const placement =
    !height || room(y - GAP - height) >= 0 ? 'above' : room(y + cardHeight + GAP + height) <= paneHeight ? 'below' : 'edge';
  const transform =
    placement === 'above'
      ? `translate(${x}px, ${y - GAP}px) translateY(-100%)`
      : placement === 'below'
        ? `translate(${x}px, ${y + cardHeight + GAP}px)`
        : `translate(${x}px, ${-ty / (zoom || 1)}px)`;
  const { probe, refused, family, head, lines, meta } = calloutParts(step, !!where);
  return (
    <ViewportPortal>
      <div
        ref={ref}
        className={`step-callout kind-${step.kind}${probe ? ' is-probe' : refused ? ' is-refused' : ''}${family ? ` refused-${family}` : ''}${placement === 'above' ? '' : ` is-${placement}`}`}
        data-step={step.step}
        data-family={family}
        data-via={step.kind === 'event' ? step.via : undefined}
        data-about={about}
        role="status"
        aria-live="polite"
        style={{ transform, width }}>
        <div className="step-callout__head">
          <span className="step-callout__icon" aria-hidden="true">
            {probe ? '◌' : refused ? '⊘' : KIND_ICON[step.kind]}
            {step.kind === 'event' && step.via && VIA_ICON[step.via] && <span className={`step-callout__via via-${step.via}`}>{VIA_ICON[step.via]}</span>}
          </span>
          <span className="step-callout__title" title={head}>{head}</span>
        </div>
        {lines.map((l, i) => (
          <div key={i} className={`step-callout__line ${l.cls.split(' ').map((c, j) => (j === 0 ? `step-callout__${c}` : c)).join(' ')}`} title={l.text}>
            {l.icon && (
              <span className="step-callout__mark" aria-hidden="true">
                {l.icon}
              </span>
            )}
            {l.file ? <NamesFile text={l.text} file={l.file} /> : l.text}
          </div>
        ))}
        <div className="step-callout__meta">{meta}</div>
      </div>
    </ViewportPortal>
  );
}

/** A line naming a written stub's file (docs §12): the file's words as they are, the file as code, breakable after "/" and ".". */
function NamesFile({ text, file }: { text: string; file: string }) {
  const at = text.indexOf(file);
  const parts = file.split(/(?<=[/.])/);
  return (
    <>
      {text.slice(0, at)}
      <code className="step-callout__file">
        {parts.map((p, i) => (
          <Fragment key={i}>
            {p}
            {i < parts.length - 1 && <wbr />}
          </Fragment>
        ))}
      </code>
      {text.slice(at + file.length)}
    </>
  );
}
