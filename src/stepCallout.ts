import type { DiagramStep, RejectionKind } from './types';

/**
 * What the callout of a timeline step says (docs/DERIVED-DIAGRAMS.md §12),
 * part by part: its head, its lines, its meta line — every phrase the file's
 * (`step.texts`), the English standing in for one it does not give. Shared
 * by the callout and by the view, which makes room for it.
 */

export const KIND_ICON: Record<DiagramStep['kind'], string> = { command: '▶', event: '⚡', refresh: '↻', edit: '✎' };

/**
 * The family of a refusal (docs §12), shown by the callout's look only: the
 * request itself (an argument, the target), the instance's state (no
 * transition, a precondition), a rule the step would break, an operation it
 * called, a service outside the model (a stub).
 */
export const FAMILY: Record<RejectionKind, string> = {
  malformed: 'request',
  'no-target': 'request',
  'not-found': 'request',
  'not-in-state': 'state',
  precondition: 'state',
  'transition-precondition': 'state',
  invariant: 'rule',
  constraint: 'rule',
  callee: 'callee',
  'service-failure': 'service',
  'stub-error': 'service',
};

/** How an event arrived (docs §12, `via`): beside the event's ⚡. */
export const VIA_ICON = { delivery: '⇄', injection: '⤓', clock: '◷' } as const;

/** What answered a call: a written stub, the default stub, nothing (only recorded). */
const CALL_ICON = { stub: '⚙', default: '⚙', none: '○' } as const;

/** A line of the callout; `file`: the part of `text` that names a written stub's file (drawn as code, wrapping). */
export type CalloutLine = { cls: string; text: string; icon?: string; file?: string };
export type CalloutParts = { probe: boolean; refused: boolean; family?: string; head: string; lines: CalloutLine[]; meta: string };

export function calloutParts(step: DiagramStep, folded: boolean): CalloutParts {
  // A probe (a refusal a generator made on purpose) is a refusal without consequence: its own look,
  // never the refusal's nor a broken rule's.
  const probe = step.probe === true;
  const refused = step.kind === 'command' && step.outcome === 'rejected';
  const family = refused && !probe && step.rejection?.kind ? FAMILY[step.rejection.kind] : undefined;
  // Every phrase comes from the file, in the generation's language (docs §12, `step.texts`); the
  // English below only stands in for a phrase the file does not give.
  const say = step.texts ?? {};
  const title = step.title ?? step.command ?? step.kind;
  const head = say.head ?? (step.kind === 'event' ? `${title} arrived` : step.kind === 'edit' ? `hand edit: ${title}` : title);
  const t = step.transition;
  const lines: CalloutLine[] = [];
  const list = (cls: string, texts: string[] | undefined, icon?: string) => (texts ?? []).forEach((text) => lines.push({ cls, text, icon }));
  if (probe) lines.push({ cls: 'probe', text: say.probe ?? 'a probe: refused on purpose, no consequence' });
  if (refused) {
    const r = step.rejection ?? {};
    lines.push({ cls: 'refused', text: say.refused ?? `refused${r.state ? ` in ${r.state}` : ''}` });
    const why = say.why ?? (r.precondition || r.condition ? [r.precondition, r.condition].filter(Boolean).join(': ') : undefined);
    if (why) lines.push({ cls: 'why', text: why });
    const reason = say.reason ?? (r.reason ? `“${r.reason}”` : undefined);
    if (reason) lines.push({ cls: 'reason', text: reason });
    const unknown =
      say.unknown ??
      (r.unknown
        ? `not decided${[r.unresolved?.length ? `${r.unresolved.join(', ')} unresolved` : '', r.notHeld?.length ? `${r.notHeld.join(', ')} not held` : '']
            .filter(Boolean)
            .join('; ')
            .replace(/^(.)/, ': $1')}`
        : undefined);
    if (unknown) lines.push({ cls: 'unknown', text: unknown, icon: '?' });
    list('also', say.also ?? r.also?.map((a) => `also ${a.precondition}${a.condition ? `: ${a.condition}` : ''}`), '⊘');
    const errorEvent = say.errorEvent ?? (r.errorEvent ? `⇢ ${r.errorEvent}` : undefined);
    if (errorEvent) lines.push({ cls: 'errorEvent', text: errorEvent });
  } else {
    if (say.transitions?.length || step.transitions?.length) {
      list(
        'transition',
        say.transitions ??
          step.transitions?.map((x) => `${x.machine ? `${x.machine}: ` : ''}${x.from ?? '?'} → ${x.to ?? '?'}${x.about ? ` (${x.about})` : ''}`),
      );
    } else {
      const transition = say.transition ?? (t && (t.from || t.to) ? `${t.machine ? `${t.machine}: ` : ''}${t.from ?? '?'} → ${t.to ?? '?'}` : undefined);
      if (transition) lines.push({ cls: 'transition', text: transition });
    }
    const events = say.events ?? (step.events?.length ? `⇢ ${step.events.join(', ')}` : undefined);
    if (events) lines.push({ cls: 'events', text: events });
  }
  // what the step called, what it returned, where the model contradicts itself, the alerts it raised
  // a written stub's file, where the file's line names it: the engine adds no word of its own
  (say.calls ?? []).forEach((text, i) => {
    const by = step.calls?.[i]?.by ?? 'stub';
    const f = step.calls?.[i]?.file;
    const file = by === 'stub' && typeof f === 'string' && f && text.includes(f) ? f : undefined;
    lines.push({ cls: `call by-${by}${file ? ' names-file' : ''}`, text, icon: CALL_ICON[by], file });
  });
  if (say.returned) lines.push({ cls: 'returned', text: say.returned, icon: '↩' });
  list('defect', say.defects, '◇');
  list('alert', say.alerts, '⚠');
  const meta = [
    say.position ?? `step ${step.step}${step.of ? ` of ${step.of}` : ''}`,
    say.at ?? step.at,
    step.cause?.event ? (say.after ?? `after ${step.cause.event}`) : '',
    folded ? (say.folded ?? 'inside this box') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { probe, refused, family, head, lines, meta };
}

/** Its height (in the diagram's units), for the room the view keeps above the card: line by line, a reason wrapping. */
export function calloutHeight(step: DiagramStep): number {
  const { lines } = calloutParts(step, false);
  const LINE = 15;
  // a reason and a line naming a stub's file wrap (the file breaking at "/" and "."); the others are cut
  const wrapped = lines.reduce((n, l) => n + (l.cls === 'reason' ? Math.max(1, Math.ceil(l.text.length / 46)) : l.file ? Math.max(1, Math.ceil(l.text.length / 40)) : 1), 0);
  return (2 + wrapped) * LINE + 12;
}
