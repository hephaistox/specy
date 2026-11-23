import type { NodeAction, NodeActionsResolver } from './actions';
import { missingFirst, readCompensations, readCreate, readOperations, type RunTexts } from './running';

/**
 * The operation menu of an instance card (docs §13): the operations the
 * converter lists for the instance — `▶` accepted, `⊘` refused (its reason,
 * then each offer that would unblock it, indented, pickable), `⊝` not
 * executable (greyed, its reason) — then each broken agreement the instance
 * takes part in, with the operations that would restore it, then the class's
 * creating operations.
 * Shown only while the host runs the model (`diagram.run`). Every word comes
 * from the file; the English stands in for a word it does not give.
 */
export function operationsResolver(texts: RunTexts | undefined): NodeActionsResolver {
  return (node, { running, act, menus }) => {
    if (!running || !act || node.type !== 'instance-card' || node.data?.inert === true) return [];
    // the entries the card carries, or — a card that says `askOperations` — the ones the host gave when its menu opened
    const asked = node.data?.askOperations === true && !Array.isArray(node.data?.operations);
    const menu = asked ? menus?.[node.id] : undefined;
    if (asked && (menu === undefined || menu === 'waiting')) {
      return [
        { id: 'operations', label: texts?.operations ?? 'Operations', heading: true, group: 'operations' },
        { id: 'operations-waiting', label: texts?.loading ?? '…', note: true, group: 'operations' },
      ];
    }
    const data = (asked && menu ? menu : node.data) as Record<string, unknown>;
    const ops = readOperations(data);
    const create = readCreate(data);
    const compensations = readCompensations(data);
    const out: NodeAction[] = [];
    if (ops.length) {
      out.push({ id: 'operations', label: texts?.operations ?? 'Operations', heading: true, group: 'operations' });
      ops.forEach((o, i) => {
        const label = o.label ?? o.operation;
        out.push({
          id: `operation-${i}`,
          label,
          group: 'operations',
          // undecided: pickable, a quiet ?, its words under it — never a refusal's look
          mark: o.status === 'accepted' ? '▶' : o.status === 'refused' ? '⊘' : o.status === 'undecided' ? '?' : '⊝',
          detail: o.status === 'accepted' ? undefined : o.reason,
          tone: o.status === 'refused' ? 'refused' : o.status === 'not-executable' ? 'muted' : o.status === 'undecided' ? 'quiet' : undefined,
          disabled: o.status === 'not-executable',
          title: o.reason,
          run: () => act({ node: node.id, operation: o.operation, label, fields: o.status === 'undecided' ? missingFirst(o.fields, o.needs) : (o.fields ?? []) }),
        });
        (o.offers ?? []).forEach((offer, j) => {
          const offerLabel = offer.label ?? offer.operation;
          out.push({
            id: `operation-${i}-offer-${j}`,
            label: offerLabel,
            group: 'operations',
            mark: '↳',
            indent: true,
            run: () => act({ node: offer.about, operation: offer.operation, label: offerLabel, fields: offer.fields ?? [] }),
          });
        });
      });
    }
    // a broken agreement the instance takes part in: what would restore it, picked as a refusal's offers
    if (compensations.length) {
      out.push({ id: 'compensate', label: texts?.compensate ?? 'To restore it', heading: true, group: 'compensate' });
      compensations.forEach((c, i) => {
        out.push({ id: `compensation-${i}`, label: c.label ?? c.agreement, note: true, mark: '⚠', group: 'compensate' });
        c.offers.forEach((offer, j) => {
          const offerLabel = offer.label ?? offer.operation;
          out.push({
            id: `compensation-${i}-offer-${j}`,
            label: offerLabel,
            group: 'compensate',
            mark: '↳',
            indent: true,
            run: () => act({ node: offer.about, operation: offer.operation, label: offerLabel, fields: offer.fields ?? [] }),
          });
        });
      });
    }
    if (create.length) {
      out.push({ id: 'create', label: texts?.create ?? 'New', heading: true, group: 'create' });
      create.forEach((c, i) => {
        const label = c.label ?? c.operation;
        out.push({ id: `create-${i}`, label, group: 'create', mark: '+', run: () => act({ node: node.id, operation: c.operation, label, create: true, fields: c.fields ?? [] }) });
      });
    }
    return out;
  };
}
