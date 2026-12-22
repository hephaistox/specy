import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, SyntheticEvent } from 'react';
import { ViewportPortal, useNodesStore, type NodesStore } from '@xyflow/react';
import { scalarText } from '../editing';
import { readDraft, toDraft, type Draft } from '../fieldDraft';
import { slotOf, toGive, type FieldSpec, type RunTexts } from '../running';
import { Field } from './RowEditor';
import { useRun, type RunAct } from './RunContext';

/**
 * The command form (docs/DERIVED-DIAGRAMS.md §13): over the card an act was
 * asked from, titled with its entry's words. A field the card or the model
 * fills is shown with its value; the reader gives the others, with the
 * editors of §11 (a select of candidates for a reference). A value not of its
 * kind, or a required one left empty, keeps the form from being sent. A
 * refusal comes back here, what was typed kept; an update closes it. At a
 * past step it says first that acting forks. It lies over the diagram: the
 * card keeps its size. An event injected (from the run controls) uses the
 * same form, drawn in the controls instead.
 */

/** The form sits below the card's head, over its rows. */
const HEAD = 36;
const MIN_WIDTH = 300;

const stop = (e: SyntheticEvent) => e.stopPropagation();

export default function CommandForm() {
  const { form } = useRun();
  const node = form?.act.kind === 'inject' ? undefined : form?.act.node;
  const box = useNodesStore(
    useCallback(
      (s: NodesStore) => {
        if (!node) return '';
        let n = s.nodeLookup.get(node);
        for (let guard = 0; n && n.hidden && n.parentId && guard < 64; guard++) n = s.nodeLookup.get(n.parentId);
        if (!n || n.hidden) return '';
        const p = n.internals.positionAbsolute;
        return `${p.x}|${p.y}|${n.measured?.width ?? n.width ?? 0}`;
      },
      [node],
    ),
  );
  if (!form || form.act.kind === 'inject' || !box) return null;
  const [x, y, w] = box.split('|').map(Number);
  const act = form.act;
  return (
    <ViewportPortal>
      <div
        className="command-form nodrag nopan nowheel"
        style={{ transform: `translate(${x}px, ${y + HEAD}px)`, width: Math.max(w, MIN_WIDTH) }}
        onPointerDown={stop}
        onClick={stop}
        onDoubleClick={stop}
        onWheel={stop}>
        <CommandFormBody key={`${act.node}|${act.operation}|${act.create ? 'create' : ''}`} act={act} />
      </div>
    </ViewportPortal>
  );
}

type Read = { ok: true; value: unknown; empty: boolean } | { ok: false; error: string };

/** The form's fields, refusal and buttons: over a card, or in the run controls for an injected event. */
export function CommandFormBody({ act }: { act: RunAct }) {
  const { run, form, closeForm, submit } = useRun();
  const texts: RunTexts = useMemo(() => run?.texts ?? {}, [run]);
  const given = useMemo(() => toGive(act.fields), [act.fields]);
  // what the reader types, by field: a draft of the field's kind (§11), a candidate's index for a reference
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    // a value type to give starts with its members open (§11 opens it only when it holds one)
    Object.fromEntries(given.map((f) => [f.name, f.kind === 'reference' ? '' : toDraft(slotOf(f), f.value ?? (f.kind === 'value' && !f.optional ? {} : undefined))])),
  );
  const reads = useMemo<Record<string, Read>>(() => {
    const out: Record<string, Read> = {};
    for (const f of given) out[f.name] = readField(f, drafts[f.name] ?? '', texts);
    return out;
  }, [given, drafts, texts]);
  const valid = given.every((f) => reads[f.name].ok);
  const busy = form?.busy === true;
  const send = () => {
    if (!valid || busy) return;
    const args: Record<string, unknown> = {};
    for (const f of given) {
      const r = reads[f.name];
      if (r.ok && !r.empty) args[f.name] = r.value;
    }
    submit(args);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeForm();
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault();
      send();
    }
  };
  const fork = run?.fork;
  return (
    <div className="command-form__body" role="dialog" aria-label={act.label} onKeyDown={onKeyDown}>
      <div className="command-form__title">
        <span className="command-form__mark" aria-hidden="true">{act.kind === 'inject' ? '⚡' : act.create ? '+' : '▶'}</span>
        {act.label}
      </div>
      {fork && (
        <div className="command-form__fork" role="note">
          {texts.fork ?? `Acting from step ${fork.at} forks a new generation: the ${fork.after} steps after it are set aside.`}
        </div>
      )}
      {act.fields.map((f, i) => {
        const label = f.label ?? f.name;
        const message = form?.fieldMessages?.[f.name];
        if (f.filled) {
          return (
            <div
              key={f.name}
              className={`command-form__field is-filled by-${f.filled}`}
              title={f.filled === 'model' ? (texts.filledByModel ?? texts.filled ?? 'given by the model') : (texts.filled ?? 'given by the card')}>
              <span className="command-form__name">{label}</span>
              <span className="command-form__value">{shown(f)}</span>
            </div>
          );
        }
        const r = reads[f.name];
        return (
          <label key={f.name} className={`command-form__field${!r.ok ? ' is-invalid' : ''}${f.missing ? ' is-missing' : ''}`} data-field={f.name}>
            <span className="command-form__name">
              {label}
              {!f.optional && <span className="command-form__required" title={texts.required ?? 'required'}> *</span>}
            </span>
            {f.kind === 'reference' ? (
              <CandidatePicker
                label={label}
                candidates={f.reference?.candidates ?? []}
                chosen={typeof drafts[f.name] === 'string' && drafts[f.name] !== '' ? Number(drafts[f.name]) : -1}
                autoFocus={given[0] === f}
                narrow={texts.narrow}
                onChoose={(j) => setDrafts((d) => ({ ...d, [f.name]: j < 0 ? '' : String(j) }))}
              />
            ) : f.suggestions?.length && SCALAR.has(f.kind) ? (
              <SuggestedInput
                label={label}
                suggestions={f.suggestions}
                value={typeof drafts[f.name] === 'string' ? (drafts[f.name] as string) : ''}
                autoFocus={given[0] === f}
                onChange={(v) => setDrafts((all) => ({ ...all, [f.name]: v }))}
              />
            ) : (
              <Field
                slot={slotOf(f)}
                draft={drafts[f.name] ?? ''}
                label={label}
                autoFocus={given[0] === f && i >= 0}
                onChange={(d) => setDrafts((all) => ({ ...all, [f.name]: d }))}
              />
            )}
            {!r.ok && <span className="command-form__error" role="alert">{r.error}</span>}
            {message && <span className="command-form__refused-field" role="alert">{message}</span>}
          </label>
        );
      })}
      {form?.refused && (
        <div className="command-form__refused" role="alert">
          <span aria-hidden="true">⊘ </span>
          {form.refused}
        </div>
      )}
      <div className="command-form__buttons">
        <button type="button" className="command-form__submit" disabled={!valid || busy} onClick={send}>
          {busy ? '…' : fork ? (texts.forkGo ?? 'Fork and act') : (texts.submit ?? 'Run')}
        </button>
        <button type="button" className="command-form__cancel" disabled={busy} onClick={closeForm}>
          {texts.cancel ?? 'Cancel'}
        </button>
      </div>
    </div>
  );
}

/** A filled field's value as the card shows it: its words when given, a candidate's label for a reference. */
function shown(f: FieldSpec): string {
  if (typeof f.text === 'string') return f.text;
  if (f.kind === 'reference') {
    const c = (f.reference?.candidates ?? []).find((x) => x.node === f.value || JSON.stringify(x.value) === JSON.stringify(f.value));
    if (c) return c.label;
  }
  return scalarText(f.value);
}

/** What a field's draft reads as: its value (a candidate's for a reference), or why it cannot be sent. */
function readField(f: FieldSpec, draft: Draft, texts: RunTexts): Read {
  const required = texts.required ?? 'required';
  if (f.kind === 'reference') {
    const i = typeof draft === 'string' && draft !== '' ? Number(draft) : -1;
    const c = (f.reference?.candidates ?? [])[i];
    if (!c) return f.optional ? { ok: true, value: null, empty: true } : { ok: false, error: required };
    return { ok: true, value: c.value ?? c.node, empty: false };
  }
  const r = readDraft(slotOf(f), draft);
  if (!r.ok) return r;
  const empty = r.value === null || r.value === undefined || r.value === '';
  if (empty && !f.optional) return { ok: false, error: required };
  return { ok: true, value: r.value, empty };
}

/** At most this many candidates listed at once; the others are reached by typing. */
const SHOWN = 50;

/**
 * A reference's editor (docs §13): a field to type into that filters the
 * candidates by their label — a story may hold thousands — and a list of the
 * first ones that match. Arrow keys move in the list, Enter takes the one
 * lit, Escape closes the list (then the form). Its value is the candidate's
 * index; what is sent is the candidate's `value`.
 */
function CandidatePicker({
  label,
  candidates,
  chosen,
  autoFocus,
  narrow,
  onChoose,
}: {
  label: string;
  candidates: { node: string; label: string }[];
  chosen: number;
  autoFocus?: boolean;
  narrow?: string;
  onChoose: (_index: number) => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase();
    const out: number[] = [];
    candidates.forEach((c, i) => {
      if (!q || c.label.toLowerCase().includes(q)) out.push(i);
    });
    return out;
  }, [candidates, query]);
  const shown = matches.slice(0, SHOWN);
  const take = (i: number) => {
    onChoose(i);
    setQuery(null);
    setOpen(false);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
      setLit((l) => Math.max(0, Math.min(shown.length - 1, l + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open && shown[lit] !== undefined) {
      e.preventDefault();
      e.stopPropagation();
      take(shown[lit]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQuery(null);
    }
  };
  const text = query ?? (chosen >= 0 ? (candidates[chosen]?.label ?? '') : '');
  return (
    <div className="candidate-picker">
      <input
        ref={inputRef}
        className="row-editor__input candidate-picker__input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        autoFocus={autoFocus}
        value={text}
        placeholder="—"
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQuery(e.target.value);
          setLit(0);
          setOpen(true);
          if (chosen >= 0) onChoose(-1);
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div className="candidate-picker__list" role="listbox" onPointerDown={(e) => e.preventDefault()}>
          {shown.map((i, k) => (
            <div
              key={candidates[i].node + ':' + i}
              role="option"
              aria-selected={k === lit}
              className={`candidate-picker__option${k === lit ? ' is-lit' : ''}${i === chosen ? ' is-chosen' : ''}`}
              onMouseEnter={() => setLit(k)}
              onClick={() => take(i)}>
              {candidates[i].label}
            </div>
          ))}
          {matches.length > shown.length && (
            <div className="candidate-picker__more">
              +{matches.length - shown.length} {narrow ?? 'type to narrow'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The kinds a field typed into as text may carry suggestions on. */
const SCALAR = new Set(['text', 'integer', 'decimal', 'date', 'instant', 'time', 'duration']);

/**
 * A field the model does not designate, with suggestions (docs §13): a text
 * input offering them as the reader types (their label beside their value),
 * any other value still accepted — what is sent is what is in the box.
 */
function SuggestedInput({
  label,
  suggestions,
  value,
  autoFocus,
  onChange,
}: {
  label: string;
  suggestions: { label: string; value: string }[];
  value: string;
  autoFocus?: boolean;
  onChange: (_v: string) => void;
}) {
  const id = useId();
  return (
    <>
      <input
        className="row-editor__input"
        aria-label={label}
        autoFocus={autoFocus}
        list={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={id}>
        {suggestions.map((s) => (
          <option key={s.value} value={s.value} label={s.label} />
        ))}
      </datalist>
    </>
  );
}
