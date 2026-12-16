import type { RowSlot, SlotKind } from './editing';

/**
 * Running the model from the diagram (docs/DERIVED-DIAGRAMS.md §13): what the
 * converter puts in the file — the run's state, a card's operations, the
 * command's fields — and the requests the engine sends the host. The pure
 * half: tolerant reads of the file, no component.
 */

/** A command's field: a slot's kind and rules, with what fills it. */
export type FieldSpec = {
  name: string;
  label?: string;
  kind: SlotKind;
  type?: string;
  value?: unknown;
  /** Filled by the card (the target, its owner) or the model (a default, the clock): shown, not edited. */
  filled?: 'card' | 'model';
  /** A filled field's value as words, when the value alone says nothing ("generated when run"). */
  text?: string;
  optional?: boolean;
  enum?: { name: string; members: string[] };
  rules?: RowSlot['rules'];
  /** A value type's members, a list's element, an owned collection's element: the §11 editors draw them. */
  members?: RowSlot['members'];
  list?: RowSlot['list'];
  owned?: RowSlot['owned'];
  /** Its candidates (an entity, or a value designating one): `value` is sent as is, `node` and `label` shown. */
  reference?: { accepts?: string[]; candidates?: { node: string; label: string; value?: unknown }[] };
  /**
   * Help to fill a field the model does not designate (an identity of another context's entity): values
   * offered as the reader types, any other still accepted. Never on a reference.
   */
  suggestions?: { label: string; value: string }[];
  /** Set by the engine on the fields an undecided entry `needs`: drawn marked. */
  missing?: boolean;
};

export type OperationOffer = { operation: string; label?: string; about: string; fields?: FieldSpec[] };

export type CardOperation = {
  operation: string;
  label?: string;
  /** `undecided`: it can run once the reader gives a field the card cannot fill (its target, say): `needs` */
  status: 'accepted' | 'refused' | 'not-executable' | 'undecided';
  reason?: string;
  /** undecided: the fields still to give, by name (first in the form, required, marked) */
  needs?: string[];
  offers?: OperationOffer[];
  fields?: FieldSpec[];
};

export type CreateEntry = { operation: string; label?: string; fields?: FieldSpec[] };

/** A broken agreement the instance takes part in, with the operations that would restore it (R9.3). */
export type Compensation = { agreement: string; label?: string; offers: OperationOffer[] };

/** An external event the reader may inject (the model's), with its declared fields. */
export type InjectEntry = { event: string; label?: string; context?: string; fields?: FieldSpec[] };

export type RunTexts = {
  step?: string;
  stepTitle?: string;
  runUntilQuiet?: string;
  runUntilQuietTitle?: string;
  /** What a generator's history left undone (`run.undone`): its quiet line, that line's warning, the button running them. */
  undone?: string;
  undoneTitle?: string;
  runUndone?: string;
  due?: string;
  quiet?: string;
  fork?: string;
  forkGo?: string;
  cancel?: string;
  operations?: string;
  create?: string;
  submit?: string;
  /** The tooltip of a field the card fills; of one the model fills (default: `filled`). */
  filled?: string;
  filledByModel?: string;
  required?: string;
  compensate?: string;
  inject?: string;
  /** Under a long list of candidates: what to do to see the others (after "+N"). */
  narrow?: string;
  /** The line an asked menu shows while the host computes it (default "…"). */
  loading?: string;
};

/** `diagram.run`: present when the host runs the model from this diagram. `due` absent: not counted yet. */
/** The next item a generator left undone (the first in the agenda's order): what the request names, its words. */
export type UndoneItem = { item: unknown; label?: string };
export type DiagramRun = { due?: number; undone?: number; undoneNext?: UndoneItem; fork?: { at: number; after: number }; inject?: InjectEntry[]; texts?: RunTexts };

export type Fork = { at: number; after: number };

export type InvokeRequest = {
  id: string;
  op: 'invoke';
  node: string;
  operation: string;
  create?: boolean;
  arguments: Record<string, unknown>;
  fork?: Fork;
};
/** A step, a run until nothing is due, or the next item a generator left undone, run by choice (`run.undoneNext`). */
export type RunOp = 'step' | 'run-until-quiet' | 'run-undone';
export type StepRequest = { id: string; op: RunOp; fork?: Fork; /** run-undone: which item, as the file names it */ item?: unknown };
export type InjectRequest = { id: string; op: 'inject'; event: string; context?: string; arguments: Record<string, unknown>; fork?: Fork };
/** A card's operation menu, asked of the host when the reader opens it (the card says `askOperations`). */
export type MenuRequest = { id: string; op: 'menu'; node: string };
/** What the menu holds: the entries `data.operations` / `create` / `compensations` would. */
export type MenuAnswer = { operations?: unknown[]; create?: unknown[]; compensations?: unknown[] } | { cancelled: true };
export type RunRequest = InvokeRequest | StepRequest | InjectRequest | MenuRequest;
export type RunDraft = Omit<InvokeRequest, 'id'> | Omit<StepRequest, 'id'> | Omit<InjectRequest, 'id'> | Omit<MenuRequest, 'id'>;

/** The host's answer: done (an update follows), refused (a sentence, and a field's own), cancelled. */
export type RunAnswer = { done: true } | { refused: string; fields?: Record<string, string> } | { cancelled: true };

export const isMenuAnswer = (v: unknown): v is MenuAnswer =>
  !!v && typeof v === 'object' &&
  ((v as { cancelled?: unknown }).cancelled === true ||
    ['operations', 'create', 'compensations'].some((k) => Array.isArray((v as Record<string, unknown>)[k])));

export const isRunAnswer = (v: unknown): v is RunAnswer =>
  !!v && typeof v === 'object' &&
  ((v as { done?: unknown }).done === true ||
    typeof (v as { refused?: unknown }).refused === 'string' ||
    (v as { cancelled?: unknown }).cancelled === true);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function readFields(raw: unknown): FieldSpec[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((f): f is FieldSpec => isRecord(f) && typeof f.name === 'string' && typeof f.kind === 'string');
}

function readOffers(raw: unknown): OperationOffer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o) => isRecord(o) && typeof o.operation === 'string' && typeof o.about === 'string')
    .map((o) => ({ operation: o.operation as string, label: str(o.label), about: o.about as string, fields: readFields(o.fields) }));
}

/** A card's `data.operations`, tolerantly: an entry needs an `operation` and a known `status`. */
export function readOperations(data: Record<string, unknown> | undefined): CardOperation[] {
  const raw = data?.operations;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o) => isRecord(o) && typeof o.operation === 'string' && (o.status === 'accepted' || o.status === 'refused' || o.status === 'not-executable' || o.status === 'undecided'))
    .map((o) => ({
      operation: o.operation as string,
      label: str(o.label),
      status: o.status as CardOperation['status'],
      reason: str(o.reason),
      needs: Array.isArray(o.needs) ? (o.needs as unknown[]).filter((n): n is string => typeof n === 'string') : undefined,
      offers: readOffers(o.offers),
      fields: readFields(o.fields),
    }));
}

/** A card's `data.create`: the class's creating operations. */
export function readCreate(data: Record<string, unknown> | undefined): CreateEntry[] {
  const raw = data?.create;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o) => isRecord(o) && typeof o.operation === 'string')
    .map((o) => ({ operation: o.operation as string, label: str(o.label), fields: readFields(o.fields) }));
}

/** A card's `data.compensations`: its broken agreements and what would restore them. */
export function readCompensations(data: Record<string, unknown> | undefined): Compensation[] {
  const raw = data?.compensations;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => isRecord(c) && typeof c.agreement === 'string')
    .map((c) => ({ agreement: c.agreement as string, label: str(c.label), offers: readOffers(c.offers) }));
}

/** `diagram.run`, tolerantly. */
export function readRun(raw: unknown): DiagramRun | undefined {
  if (!isRecord(raw)) return undefined;
  const fork = isRecord(raw.fork) && typeof raw.fork.at === 'number' ? { at: raw.fork.at, after: typeof raw.fork.after === 'number' ? raw.fork.after : 0 } : undefined;
  const inject = Array.isArray(raw.inject)
    ? raw.inject
        .filter((e) => isRecord(e) && typeof e.event === 'string')
        .map((e) => ({ event: e.event as string, label: str(e.label), context: str(e.context), fields: readFields(e.fields) }))
    : undefined;
  return {
    due: typeof raw.due === 'number' ? raw.due : undefined,
    undone: typeof raw.undone === 'number' ? raw.undone : undefined,
    // { item, label }: the item is carried back, so the click runs exactly the one its label names (D26)
    undoneNext: isRecord(raw.undoneNext) && raw.undoneNext.item !== undefined ? { item: raw.undoneNext.item, label: str(raw.undoneNext.label) } : undefined,
    fork,
    inject,
    texts: isRecord(raw.texts) ? (raw.texts as RunTexts) : {},
  };
}

/** A field as the editors of §11 see it; an owned collection is given as a list of its elements. */
export const slotOf = (f: FieldSpec): RowSlot =>
  f.kind === 'owned'
    ? { kind: 'list', type: f.type, value: f.value, optional: f.optional, list: { element: f.owned?.element ?? f.list?.element ?? { kind: 'text' }, set: false } }
    : { kind: f.kind, type: f.type, value: f.value, optional: f.optional, enum: f.enum, rules: f.rules, members: f.members, list: f.list };

/**
 * An undecided operation's form (docs §13): the fields its entry `needs` first, required and marked,
 * whatever the card filled or left optional.
 */
export function missingFirst(fields: FieldSpec[] | undefined, needs: string[] | undefined): FieldSpec[] {
  const all = fields ?? [];
  const names = new Set(needs ?? []);
  if (!names.size) return all;
  const first = all.filter((f) => names.has(f.name)).map((f) => ({ ...f, filled: undefined, optional: false, missing: true }));
  return [...first, ...all.filter((f) => !names.has(f.name))];
}

/** The fields the reader gives (the others are filled). */
export const toGive = (fields: FieldSpec[] | undefined): FieldSpec[] => (fields ?? []).filter((f) => !f.filled);
