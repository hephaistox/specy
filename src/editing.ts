/**
 * Editing instances in the diagram (docs/DERIVED-DIAGRAMS.md §11): the shapes
 * the converter puts on a row and the engine sends to the host, and the pure
 * half of an editor — reading what the reader typed as a value of the slot's
 * kind (what is not of the kind is refused: no request can be sent) and the
 * rules it breaks (warned, and sent anyway). The structure binds, the rules
 * do not (GENERATION-METAMODEL.md, Patch, "When a patch applies").
 */

export type SlotKind =
  | 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'instant' | 'time' | 'duration'
  | 'enum' | 'value' | 'list' | 'reference' | 'owned' | 'unknown';

export type SlotOp = 'set' | 'relink' | 'add' | 'remove';

/** What a row offers an editor: synthy's `SlotDescription` without `path` / `name`, plus the raw value. */
export type RowSlot = {
  kind: SlotKind;
  type?: string;
  /** The raw value, in the spelling of an individual; null when empty; absent when not held. */
  value?: unknown;
  optional?: boolean;
  identity?: true;
  edit?: SlotOp[];
  enum?: { name: string; members: string[] };
  members?: (RowSlot & { name: string })[];
  list?: { element: RowSlot; set: boolean };
  reference?: { accepts: string[]; several: boolean; min: number; max?: number };
  owned?: { holds: string; of: 'entity' | 'value'; min: number; max?: number; element?: RowSlot };
  rules?: { min?: number; max?: number; minLength?: number; maxLength?: number; pattern?: string; unique?: boolean };
};

export type EditOp = 'set' | 'relink' | 'pick' | 'add' | 'duplicate' | 'remove' | 'undo' | 'redo';

/** What a component asks for (docs §11); the engine gives it its `id`. */
export type EditDraft = {
  op: EditOp;
  source: 'row' | 'drag' | 'action' | 'key';
  nodeId?: string;
  edgeId?: string;
  instance?: string;
  path?: string;
  value?: unknown;
  target?: string | null;
  append?: boolean;
  [extra: string]: unknown;
};

/** One request to the host (docs §11). */
export type EditRequest = EditDraft & { id: string };

/**
 * The host's answer (docs §11): done (an update follows), refused (with a
 * sentence shown in place), or cancelled (nothing to do — the reader closed
 * the host's picker, say: the row or card goes back to rest, no sentence).
 */
export type EditAnswer = { done: true } | { refused: string } | { cancelled: true };

export const isEditAnswer = (v: unknown): v is EditAnswer =>
  !!v && typeof v === 'object' &&
  ((v as { done?: unknown }).done === true ||
    typeof (v as { refused?: unknown }).refused === 'string' ||
    (v as { cancelled?: unknown }).cancelled === true);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A tolerant read of `row.slot`: a slot needs a known `kind`. */
export function readSlot(raw: unknown): RowSlot | undefined {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return undefined;
  return raw as unknown as RowSlot;
}

/** The instance a card's rows edit: an element card's owner, else the card's own instance. */
export function editedInstance(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return undefined;
  if (typeof data.instance === 'string') return data.instance;
  const ref = data.modelRef as { elementId?: unknown } | undefined;
  return typeof ref?.elementId === 'string' ? ref.elementId : undefined;
}

/** The key a row is named by in `changed`, pending marks and refusals: its path, else its left text. */
export const rowKey = (row: { path?: unknown; left?: unknown }): string =>
  typeof row.path === 'string' ? row.path : String(row.left ?? '');

/** The slot path without the position of its last segment (`officiels[2]` → `officiels`). */
export const withoutPosition = (path: string): string => path.replace(/\[\d+\]$/, '');
/** The 1-based position the path ends with, if any. */
export const positionOf = (path: string): number | undefined => {
  const m = /\[(\d+)\]$/.exec(path);
  return m ? Number(m[1]) : undefined;
};

/** What a row lets the reader do with its slot. */
export function rowOps(slot: RowSlot | undefined): { edit: boolean; relink: boolean; add: boolean } {
  if (!slot || slot.identity) return { edit: false, relink: false, add: false };
  const ops = slot.edit ?? [];
  if (slot.kind === 'reference') return { edit: ops.includes('relink'), relink: ops.includes('relink'), add: false };
  if (slot.kind === 'owned') return { edit: false, relink: false, add: ops.includes('add') };
  return { edit: ops.includes('set'), relink: false, add: false };
}

/** Whether a card (its `data.of`, `data.context`) is a class a reference accepts (`Class` or `Context/Class`). */
export function acceptsCard(accepts: string[] | undefined, data: Record<string, unknown> | undefined): boolean {
  if (!accepts || !data) return false;
  const of = typeof data.of === 'string' ? data.of : undefined;
  if (!of) return false;
  const context = typeof data.context === 'string' ? data.context : undefined;
  return accepts.some((a) => {
    const slash = a.lastIndexOf('/');
    if (slash < 0) return a === of;
    return a.slice(slash + 1) === of && (context === undefined || a.slice(0, slash) === context);
  });
}

// -- Reading what the reader typed --------------------------------------------

export type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

const leap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const isDay = (y: number, m: number, d: number) =>
  m >= 1 && m <= 12 && d >= 1 && d <= [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

export function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && isDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** RFC 3339 with its offset (the generation's instants). */
export function isInstant(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(s);
  if (!m) return false;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  return isDay(y, mo, d) && h <= 23 && mi <= 59 && se <= 60 && (m[7] === undefined || (Number(m[8]) <= 23 && Number(m[9]) <= 59));
}

/** A number as people type it: spaces (and non-breaking ones) dropped, a lone comma read as the decimal point. */
function readNumber(text: string): number | undefined {
  let t = text.replace(/[\s\u00a0\u202f]/g, '');
  if (t.includes(',') && !t.includes('.')) t = t.replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * A scalar typed as text, read as a value of the slot's kind. The empty text
 * is `null` (an empty slot; whether the slot may be empty is a rule).
 */
export function parseScalar(slot: RowSlot, text: string): Parsed {
  const t = text.trim();
  if (t === '') return { ok: true, value: null };
  switch (slot.kind) {
    case 'integer': {
      const n = readNumber(t);
      if (n === undefined) return { ok: false, error: 'a whole number' };
      if (!Number.isInteger(n)) return { ok: false, error: 'a whole number, without decimals' };
      return { ok: true, value: n };
    }
    case 'decimal': {
      const n = readNumber(t);
      return n === undefined ? { ok: false, error: 'a number' } : { ok: true, value: n };
    }
    case 'boolean':
      if (t === 'true' || t === 'false') return { ok: true, value: t === 'true' };
      return { ok: false, error: 'true or false' };
    case 'date':
      return isDate(t) ? { ok: true, value: t } : { ok: false, error: 'a date, YYYY-MM-DD' };
    case 'instant':
      return isInstant(t) ? { ok: true, value: t } : { ok: false, error: 'an instant with its offset, 2025-06-08T03:12:14Z' };
    case 'enum': {
      const members = slot.enum?.members ?? [];
      return members.includes(t) ? { ok: true, value: t } : { ok: false, error: `one of ${members.join(', ')}` };
    }
    default:
      return { ok: true, value: text };
  }
}

/** The text an editor starts from for a scalar's raw value. */
export function scalarText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * The rules a value breaks, for the editor to warn about (the request is sent
 * anyway): a required slot emptied, a bound, a length, the pattern.
 */
export function warningsFor(slot: RowSlot, value: unknown): string[] {
  const out: string[] = [];
  const empty = value === null || value === undefined || (Array.isArray(value) && value.length === 0);
  if (empty) {
    if (slot.optional === false && slot.kind !== 'list' && slot.kind !== 'owned') out.push('this value is required');
    const min = slot.list ? slot.rules?.minLength : undefined;
    if (min) out.push(`at least ${min}`);
    return out;
  }
  const r = slot.rules ?? {};
  if (typeof value === 'number') {
    if (r.min !== undefined && value < r.min) out.push(`below the minimum, ${r.min}`);
    if (r.max !== undefined && value > r.max) out.push(`above the maximum, ${r.max}`);
  }
  if (typeof value === 'string') {
    if (r.minLength !== undefined && value.length < r.minLength) out.push(`shorter than ${r.minLength} characters`);
    if (r.maxLength !== undefined && value.length > r.maxLength) out.push(`longer than ${r.maxLength} characters`);
    if (r.pattern) {
      try {
        if (!new RegExp(`^(?:${r.pattern})$`).test(value)) out.push(`does not match ${r.pattern}`);
      } catch {
        /* a pattern this browser cannot read warns nothing */
      }
    }
  }
  if (Array.isArray(value)) {
    if (r.minLength !== undefined && value.length < r.minLength) out.push(`at least ${r.minLength} elements`);
    if (r.maxLength !== undefined && value.length > r.maxLength) out.push(`at most ${r.maxLength} elements`);
  }
  return out;
}

/** Whether a list's elements are all different (a set). */
export function hasDuplicates(values: unknown[]): boolean {
  return new Set(values.map((v) => JSON.stringify(v))).size !== values.length;
}
