import { createContext, useContext } from 'react';
import type { DiagramRun, FieldSpec, MenuAnswer, RunOp } from '../running';

/**
 * What `DiagramRenderer` provides for running the model from the diagram
 * (docs §13): the run's state from the file, the act a menu entry asks for,
 * the open command form and how its request went, the run controls' state.
 * Every callback is stable and reads refs (the closure-scope rule).
 */

/**
 * An act the reader asked for: an operation on a card (an offer, a compensation: on the card it names), a
 * creating one (`create`), or an external event injected (`kind: 'inject'`, from the run controls).
 */
export type RunAct = {
  kind?: 'invoke' | 'inject';
  node?: string;
  operation?: string;
  event?: string;
  context?: string;
  label: string;
  create?: boolean;
  fields: FieldSpec[];
};

export type RunFormState = {
  act: RunAct;
  /** Its request is waiting for the host. */
  busy: boolean;
  refused?: string;
  fieldMessages?: Record<string, string>;
};

export type RunContextValue = {
  run?: DiagramRun;
  /** Ask for an act: at once when nothing is to give and nothing forks, else through the form. */
  act: (_act: RunAct) => void;
  form: RunFormState | null;
  closeForm: () => void;
  /** Send the form: the fields the reader gave, by name. */
  submit: (_args: Record<string, unknown>) => void;
  /** Step, or run until nothing is due (the controls asked the reader first when it forks). */
  step: (_op: RunOp) => void;
  busy: Record<RunOp, boolean>;
  /** A refusal of a step or a run, shown by the controls. */
  message?: string;
  /** The card an act was asked from while its request waits. */
  pendingNode?: string;
  /** Operation menus asked of the host (a card with `askOperations`): waiting, or what the host gave. */
  menus: Record<string, 'waiting' | Exclude<MenuAnswer, { cancelled: true }>>;
  /** A card's menu opened / closed: ask the host for it (once per version), drop an answer that comes after. */
  menuOpened: (_node: string) => void;
  menuClosed: (_node: string) => void;
  /** Bumped by every update: an open operation menu closes. */
  epoch: number;
};

export const RunContext = createContext<RunContextValue>({
  act: () => {},
  form: null,
  closeForm: () => {},
  submit: () => {},
  step: () => {},
  busy: { step: false, 'run-until-quiet': false, 'run-undone': false },
  menus: {},
  menuOpened: () => {},
  menuClosed: () => {},
  epoch: 0,
});

export const useRun = (): RunContextValue => useContext(RunContext);

/** The class a panel over the canvas carries for the engine to keep the cards' `⋯` out from under it (docs §13): the run controls. */
export const KEEP_CLEAR = 'specy-keep-clear';
