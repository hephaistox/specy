/**
 * Stable parents-first ordering. React Flow adopts nodes in array order and a
 * child whose parent has not been adopted yet is left unpositioned, so every
 * `nodes` array handed to it must list a group before its members.
 *
 * Keeps the input order except that a node is emitted right after its parent
 * chain. Throws on an unknown parent or a cycle.
 */
export function orderParentsFirst<T extends { id: string }>(
  nodes: T[],
  parentOf: (_node: T) => string | undefined,
): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, 'visiting' | 'done'>();
  const out: T[] = [];

  const visit = (node: T) => {
    const s = state.get(node.id);
    if (s === 'done') return;
    if (s === 'visiting') throw new Error(`Cyclic parent chain at node "${node.id}"`);
    state.set(node.id, 'visiting');
    const parentId = parentOf(node);
    if (parentId) {
      const parent = byId.get(parentId);
      if (!parent) throw new Error(`Unknown parent "${parentId}" for node "${node.id}"`);
      visit(parent);
    }
    state.set(node.id, 'done');
    out.push(node);
  };

  nodes.forEach(visit);
  return out;
}
