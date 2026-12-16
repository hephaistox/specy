import { useState } from 'react';
import { Panel } from '@xyflow/react';
import { KEEP_CLEAR, useRun } from './RunContext';
import type { RunOp } from '../running';
import { CommandFormBody } from './CommandForm';

/**
 * The run controls (docs/DERIVED-DIAGRAMS.md §13): what is due, Step, Run
 * until nothing is due — each a request to the host. At a past step they say
 * that acting forks, and ask the reader in place before it does. With the
 * model's external events (`run.inject`), "Inject an external event…" picks
 * one and opens its form here. Shown only while the host runs the model
 * (`diagram.run`).
 */
export default function RunControls() {
  const { run, step, busy, message, act, form } = useRun();
  const [confirming, setConfirming] = useState<RunOp | null>(null);
  const [choosing, setChoosing] = useState(false);
  if (!run) return null;
  const texts = run.texts ?? {};
  // what is due: counted, or not yet (the host draws a step first and counts after) — then both stay on
  const counted = typeof run.due === 'number';
  const due = run.due ?? 0;
  const nothing = counted && due === 0;
  const fork = run.fork;
  const ask = (op: RunOp) => {
    if (fork) setConfirming(op);
    else step(op);
  };
  const events = run.inject ?? [];
  const inject = (i: number) => {
    const e = events[i];
    setChoosing(false);
    act({ kind: 'inject', event: e.event, context: e.context, label: e.label ?? e.event, fields: e.fields ?? [] });
  };
  const injecting = form?.act.kind === 'inject' ? form.act : null;
  return (
    <Panel position="top-left" className={`specy-run-controls ${KEEP_CLEAR}${fork ? ' is-past' : ''}`}>
      <div className="specy-run-controls__row">
        <button
          type="button"
          className="specy-run-controls__step"
          disabled={nothing || busy.step}
          title={texts.stepTitle}
          onClick={() => ask('step')}>
          {busy.step ? '…' : (texts.step ?? 'Step')}
        </button>
        <button
          type="button"
          className="specy-run-controls__quiet"
          disabled={nothing || busy['run-until-quiet']}
          title={texts.runUntilQuietTitle}
          onClick={() => ask('run-until-quiet')}>
          {busy['run-until-quiet'] ? '…' : (texts.runUntilQuiet ?? 'Run until nothing is due')}
        </button>
        <span className="specy-run-controls__due">
          {!counted ? (texts.due ?? '…') : due > 0 ? (texts.due ?? `${due} due`) : (texts.quiet ?? 'nothing is due')}
        </span>
        {events.length > 0 && (
          <button
            type="button"
            className="specy-run-controls__inject"
            aria-expanded={choosing}
            onClick={() => (events.length === 1 ? inject(0) : setChoosing((c) => !c))}>
            {texts.inject ?? 'Inject an external event…'}
          </button>
        )}
      </div>
      {choosing && (
        <div className="specy-run-controls__events" role="menu">
          {events.map((e, i) => (
            <button key={`${e.context ?? ''}.${e.event}`} type="button" role="menuitem" className="specy-run-controls__event" onClick={() => inject(i)}>
              <span aria-hidden="true">⚡ </span>
              {e.label ?? e.event}
              {e.context && <span className="specy-run-controls__context"> · {e.context}</span>}
            </button>
          ))}
        </div>
      )}
      {injecting && (
        <div className="specy-run-controls__form command-form__inline">
          <CommandFormBody key={`${injecting.context ?? ''}.${injecting.event}`} act={injecting} />
        </div>
      )}
      {(run.undone ?? 0) > 0 && (
        <div className="specy-run-controls__undone" title={texts.undoneTitle}>
          <span>{texts.undone ?? `${run.undone} left undone by the generator`}</span>
          {run.undoneNext && (
            <button
              type="button"
              className="specy-run-controls__run-undone"
              disabled={busy['run-undone']}
              title={run.undoneNext.label}
              onClick={() => ask('run-undone')}>
              {busy['run-undone'] ? '…' : (texts.runUndone ?? 'Run the next one')}
            </button>
          )}
        </div>
      )}
      {fork && (
        <div className="specy-run-controls__fork" role="note">
          {texts.fork ?? `Acting from step ${fork.at} forks a new generation: the ${fork.after} steps after it are set aside.`}
        </div>
      )}
      {confirming && (
        <div className="specy-run-controls__confirm" role="alertdialog">
          <button
            type="button"
            className="specy-run-controls__fork-go"
            onClick={() => {
              setConfirming(null);
              step(confirming);
            }}>
            {texts.forkGo ?? 'Fork and act'}
          </button>
          <button type="button" className="specy-run-controls__cancel" onClick={() => setConfirming(null)}>
            {texts.cancel ?? 'Cancel'}
          </button>
        </div>
      )}
      {message && (
        <div className="specy-run-controls__refused" role="alert">
          <span aria-hidden="true">⊘ </span>
          {message}
        </div>
      )}
    </Panel>
  );
}
