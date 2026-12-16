import { hasDuplicates, parseScalar, scalarText, warningsFor, type Parsed, type RowSlot } from './editing';

/**
 * What an editor holds while the reader types (docs §11, §13): the draft of a
 * slot or a command's field, read back as a value of its kind or the reason
 * it is not one, and the rules a value breaks. Shared by the row editor and
 * the command form.
 */

/** What the reader is typing: text for a scalar, a form for a value type, items for a list. */
export type Draft =
  | string
  | { kind: 'value'; empty: boolean; members: Record<string, Draft> }
  | { kind: 'list'; items: Draft[] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function toDraft(slot: RowSlot, raw: unknown): Draft {
  if (slot.kind === 'value') {
    const members: Record<string, Draft> = {};
    for (const m of slot.members ?? []) members[m.name] = toDraft(m, isRecord(raw) ? raw[m.name] : undefined);
    return { kind: 'value', empty: raw === null || raw === undefined, members };
  }
  if (slot.kind === 'list') {
    const element = slot.list?.element ?? { kind: 'text' };
    return { kind: 'list', items: Array.isArray(raw) ? raw.map((v) => toDraft(element, v)) : [] };
  }
  return scalarText(raw);
}

/** The draft read as a value of the slot's kind, or why it is not one. */
export function readDraft(slot: RowSlot, draft: Draft, label?: string): Parsed {
  const named = (error: string) => ({ ok: false as const, error: label ? `${label}: ${error}` : error });
  if (slot.kind === 'value') {
    if (typeof draft === 'string' || draft.kind !== 'value') return named('a value');
    if (draft.empty) return { ok: true, value: null };
    const out: Record<string, unknown> = {};
    for (const m of slot.members ?? []) {
      const r = readDraft(m, draft.members[m.name] ?? '', m.name);
      if (!r.ok) return r;
      out[m.name] = r.value;
    }
    return { ok: true, value: out };
  }
  if (slot.kind === 'list') {
    if (typeof draft === 'string' || draft.kind !== 'list') return named('a list');
    const element = slot.list?.element ?? { kind: 'text' };
    const values: unknown[] = [];
    for (const [i, item] of draft.items.entries()) {
      const r = readDraft(element, item, `element ${i + 1}`);
      if (!r.ok) return r;
      if (r.value === null) return named(`element ${i + 1} is empty`);
      values.push(r.value);
    }
    if (slot.list?.set && hasDuplicates(values)) return named('a set holds each value once');
    return { ok: true, value: values };
  }
  const r = parseScalar(slot, typeof draft === 'string' ? draft : '');
  return r.ok ? r : named(r.error);
}

/** The rules the value breaks, members and elements included. */
export function warnAll(slot: RowSlot, value: unknown, label?: string): string[] {
  const own = warningsFor(slot, value).map((w) => (label ? `${label}: ${w}` : w));
  if (slot.kind === 'value' && isRecord(value)) {
    for (const m of slot.members ?? []) own.push(...warnAll(m, value[m.name], m.name));
  }
  if (slot.kind === 'list' && Array.isArray(value) && slot.list) {
    value.forEach((v, i) => own.push(...warnAll(slot.list!.element, v, `element ${i + 1}`)));
  }
  return own;
}

export const KIND_HINT: Partial<Record<RowSlot['kind'], string>> = {
  integer: 'a whole number',
  decimal: 'a number',
  date: 'YYYY-MM-DD',
  instant: '2025-06-08T03:12:14Z',
  time: 'hh:mm',
  duration: 'PT1H30M',
};

