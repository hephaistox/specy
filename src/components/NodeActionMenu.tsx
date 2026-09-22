import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, SyntheticEvent } from 'react';
import type { NodeAction } from '../actions';
import './NodeActionMenu.css';

type NodeActionMenuProps = {
  actions: NodeAction[];
  /** `corner` (default): absolute top-left of the node, revealed on hover. `inline`: static, always visible (headers). */
  placement?: 'corner' | 'inline';
  /** Which side the dropdown hangs from. */
  align?: 'left' | 'right';
  title?: string;
  glyph?: ReactNode;
};

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * Trigger + dropdown shared by every node kind. Renders nothing without
 * actions. The root is `nodrag nopan` and swallows pointer/click/dblclick so
 * opening the menu never drags, selects or navigates the node.
 *
 * Dismissal stays scoped to this instance: an outside `pointerdown` (capture,
 * attached only while open — dismissal only, it never acts on the diagram)
 * and Escape on the menu itself, which holds focus while open. No `window`
 * key listeners (several diagrams may share a page).
 */
export default function NodeActionMenu({
  actions,
  placement = 'corner',
  align = 'left',
  title = 'Actions',
  glyph = '⋯',
}: NodeActionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onPointerDown, { capture: true });
  }, [open]);

  useEffect(() => {
    if (open) dropdownRef.current?.focus();
  }, [open]);

  // Always hand focus back to the trigger: the dropdown unmounts on close and
  // focus would otherwise fall to <body>, outside the diagram wrapper whose
  // keydown listener handles Escape (clear highlight), Delete and undo.
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  };

  if (actions.length === 0) return null;

  // Sections in first-seen order
  const sections: { key: string; items: NodeAction[] }[] = [];
  for (const action of actions) {
    const key = action.group ?? '';
    const section = sections.find((s) => s.key === key);
    if (section) section.items.push(action);
    else sections.push({ key, items: [action] });
  }

  const classes = [
    'nodrag',
    'nopan',
    'node-action-menu',
    `node-action-menu--${placement}`,
    align === 'right' ? 'node-action-menu--right' : '',
    open ? 'node-action-menu--open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={rootRef}
      className={classes}
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="node-action-menu__trigger"
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}>
        {glyph}
      </button>
      {open && (
        <div ref={dropdownRef} role="menu" className="node-action-menu__dropdown" tabIndex={-1}>
          {sections.map((section, i) => (
            <Fragment key={section.key}>
              {i > 0 && <div className="node-action-menu__separator" role="separator" />}
              {section.items.map((a) =>
                a.kind === 'link' ? (
                  <a
                    key={a.id}
                    role="menuitem"
                    className="node-action-menu__item"
                    href={a.href}
                    target={a.target}
                    rel="noreferrer"
                    title={a.title}
                    onClick={() => close()}>
                    {a.label}
                  </a>
                ) : (
                  <button
                    key={a.id}
                    type="button"
                    role={a.checked === undefined ? 'menuitem' : 'menuitemradio'}
                    aria-checked={a.checked}
                    className="node-action-menu__item"
                    disabled={a.disabled}
                    title={a.title}
                    onClick={() => {
                      a.run?.();
                      close();
                    }}>
                    {a.label}
                  </button>
                ),
              )}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
