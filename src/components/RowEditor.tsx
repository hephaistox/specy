import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, SyntheticEvent } from 'react';
import type { RowSlot } from '../editing';
import { KIND_HINT, readDraft, toDraft, warnAll, type Draft } from '../fieldDraft';

/**
 * The editor of one row (docs §11): a field of the slot's kind, a small form
 * of its members for a value type, one field per element for a list. What is
 * not of the kind is refused (✓ disabled, the reason shown); what breaks a
 * rule is warned and can be sent. Enter commits, Escape cancels; nothing
 * changes on the card: the value goes to the host as a request.
 */

/** One field of a slot's kind (docs §11); also the command form's (§13). */
export function Field({
  slot,
  draft,
  onChange,
  label,
  autoFocus,
}: {
  slot: RowSlot;
  draft: Draft;
  onChange: (_d: Draft) => void;
  label: string;
  autoFocus?: boolean;
}) {
  if (slot.kind === 'value' && typeof draft !== 'string' && draft.kind === 'value') {
    return (
      <fieldset className="row-editor__form">
        {slot.optional && (
          <label className="row-editor__empty">
            <input
              type="checkbox"
              checked={draft.empty}
              onChange={(e) => onChange({ ...draft, empty: e.target.checked })}
            />{' '}
            empty
          </label>
        )}
        {!draft.empty &&
          (slot.members ?? []).map((m, i) => (
            <label key={m.name} className="row-editor__member">
              <span className="row-editor__member-name">{m.name}</span>
              <Field
                slot={m}
                draft={draft.members[m.name] ?? ''}
                label={`${label}.${m.name}`}
                autoFocus={autoFocus && i === 0}
                onChange={(d) => onChange({ ...draft, members: { ...draft.members, [m.name]: d } })}
              />
            </label>
          ))}
      </fieldset>
    );
  }
  if (slot.kind === 'list' && typeof draft !== 'string' && draft.kind === 'list') {
    const element = slot.list?.element ?? { kind: 'text' as const };
    return (
      <div className="row-editor__list">
        {draft.items.map((item, i) => (
          <div key={i} className="row-editor__item">
            <Field
              slot={element}
              draft={item}
              label={`${label}[${i + 1}]`}
              autoFocus={autoFocus && i === 0}
              onChange={(d) => onChange({ ...draft, items: draft.items.map((x, j) => (j === i ? d : x)) })}
            />
            <button
              type="button"
              className="row-editor__remove"
              aria-label={`Remove element ${i + 1}`}
              onClick={() => onChange({ ...draft, items: draft.items.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="row-editor__add"
          autoFocus={autoFocus && draft.items.length === 0}
          // a new element of a value type opens its members (an empty one would have nothing to fill)
          onClick={() => onChange({ ...draft, items: [...draft.items, toDraft(element, element.kind === 'value' ? {} : undefined)] })}>
          + add
        </button>
      </div>
    );
  }
  const text = typeof draft === 'string' ? draft : '';
  if (slot.kind === 'enum' || slot.kind === 'boolean') {
    const options = slot.kind === 'enum' ? (slot.enum?.members ?? []) : ['true', 'false'];
    return (
      <select
        className="row-editor__input"
        aria-label={label}
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => onChange(e.target.value)}>
        <option value="">— empty —</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      className="row-editor__input"
      aria-label={label}
      autoFocus={autoFocus}
      type={slot.kind === 'date' ? 'date' : 'text'}
      inputMode={slot.kind === 'integer' ? 'numeric' : slot.kind === 'decimal' ? 'decimal' : undefined}
      placeholder={KIND_HINT[slot.kind]}
      value={text}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

export type RowEditorProps = {
  /** The slot's name, for labels. */
  name: string;
  slot: RowSlot;
  /** The value to start from: the reader's own after a refusal, else the slot's raw value. */
  initial: unknown;
  /** The host's refusal, shown under the fields. */
  message?: string;
  onCommit: (_value: unknown) => void;
  onCancel: () => void;
  /** A reference: ask the host to choose a target (`pick`), or empty it / take the position out. */
  onPick?: (_append: boolean) => void;
  onUnlink?: () => void;
  /** A reference taking several targets: the row names a position. */
  position?: number;
};

export default function RowEditor({ name, slot, initial, message, onCommit, onCancel, onPick, onUnlink, position }: RowEditorProps) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(slot, initial));
  const rootRef = useRef<HTMLDivElement>(null);
  const parsed = useMemo(() => readDraft(slot, draft), [slot, draft]);
  const warnings = useMemo(() => (parsed.ok ? warnAll(slot, parsed.value) : []), [slot, parsed]);

  // A reference has no field: its buttons get the focus.
  useEffect(() => {
    if (slot.kind === 'reference') rootRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [slot.kind]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Enter' && slot.kind !== 'reference' && (e.target as HTMLElement).tagName !== 'BUTTON') {
      e.preventDefault();
      if (parsed.ok) onCommit(parsed.value);
    }
  };

  const several = slot.reference?.several === true;
  // Emptying a reference fits the structure (a required one breaks a rule).
  const mayEmpty = several ? position !== undefined : true;
  const required = !several && slot.optional === false;

  return (
    <div
      ref={rootRef}
      className="row-editor nodrag nopan nowheel"
      role="dialog"
      aria-label={`Edit ${name}`}
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={onKeyDown}>
      {slot.kind === 'reference' ? (
        <div className="row-editor__buttons row-editor__buttons--stack">
          {onPick && (
            <button type="button" onClick={() => onPick(false)}>
              {position !== undefined || !several ? 'Choose another…' : 'Choose…'}
            </button>
          )}
          {onPick && several && position !== undefined && (
            <button type="button" onClick={() => onPick(true)}>
              Add a target…
            </button>
          )}
          {onUnlink && mayEmpty && (
            <button type="button" onClick={onUnlink} title={required ? 'This reference is required: emptying it breaks a rule' : undefined}>
              {several ? 'Remove from the list' : required ? 'Empty ⚠' : 'Empty'}
            </button>
          )}
          <button type="button" className="row-editor__cancel" onClick={onCancel}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <Field slot={slot} draft={draft} onChange={setDraft} label={name} autoFocus />
          {!parsed.ok && <div className="row-editor__error" role="alert">{parsed.error}</div>}
          {warnings.map((w) => (
            <div key={w} className="row-editor__warning">⚠ {w}</div>
          ))}
          <div className="row-editor__buttons">
            <button
              type="button"
              className="row-editor__commit"
              disabled={!parsed.ok}
              title={parsed.ok ? 'Send this value (Enter)' : parsed.error}
              onClick={() => parsed.ok && onCommit(parsed.value)}>
              ✓
            </button>
            <button type="button" className="row-editor__cancel" title="Cancel (Escape)" onClick={onCancel}>
              ×
            </button>
          </div>
        </>
      )}
      {message && <div className="row-editor__refused" role="alert">{message}</div>}
    </div>
  );
}
