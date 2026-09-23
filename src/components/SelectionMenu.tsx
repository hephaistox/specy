import { useState, useEffect, useRef, useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { EdgeLabelRenderer } from '@xyflow/react';
import type { DiagramNode } from '../types';
import './SelectionMenu.css';

type SelectionMenuProps = {
  nodes: DiagramNode[];
  /** Flow-space point the menu hangs from (right of the selection's bounding box). */
  anchor: { x: number; y: number };
  /** The renderer's *base* node setter — `useReactFlow().setNodes` would echo projected nodes back. */
  setNodes: Dispatch<SetStateAction<DiagramNode[]>>;
  storagePrefix: string;
  takeSnapshot: () => void;
};

export default function SelectionMenu({ nodes, anchor, setNodes, storagePrefix, takeSnapshot }: SelectionMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => window.removeEventListener('pointerdown', onPointerDown, { capture: true });
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const handleAlignLeft = useCallback(() => {
    takeSnapshot();
    const targetX = nodes[0].position.x;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) =>
        selectedIds.has(n.id) ? { ...n, position: { ...n.position, x: targetX } } : n,
      ),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      saved[node.id] = { x: targetX, y: node.position.y };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleAlignTop = useCallback(() => {
    takeSnapshot();
    const targetY = nodes[0].position.y;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) =>
        selectedIds.has(n.id) ? { ...n, position: { ...n.position, y: targetY } } : n,
      ),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      saved[node.id] = { x: node.position.x, y: targetY };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleAlignRight = useCallback(() => {
    takeSnapshot();
    const ref = nodes[0];
    const refW = (ref.style?.width as number) ?? 120;
    const targetRight = ref.position.x + refW;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) => {
        if (!selectedIds.has(n.id)) return n;
        const w = (n.style?.width as number) ?? 120;
        return { ...n, position: { ...n.position, x: targetRight - w } };
      }),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      const w = (node.style?.width as number) ?? 120;
      saved[node.id] = { x: targetRight - w, y: node.position.y };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleAlignBottom = useCallback(() => {
    takeSnapshot();
    const ref = nodes[0];
    const refH = (ref.style?.height as number) ?? 40;
    const targetBottom = ref.position.y + refH;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) => {
        if (!selectedIds.has(n.id)) return n;
        const h = (n.style?.height as number) ?? 40;
        return { ...n, position: { ...n.position, y: targetBottom - h } };
      }),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      const h = (node.style?.height as number) ?? 40;
      saved[node.id] = { x: node.position.x, y: targetBottom - h };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleSameWidth = useCallback(() => {
    takeSnapshot();
    const targetW = (nodes[0].style?.width as number) ?? 120;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) =>
        selectedIds.has(n.id) ? { ...n, style: { ...n.style, width: targetW } } : n,
      ),
    );
    const key = `${storagePrefix}-node-sizes`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      const h = (node.style?.height as number) ?? 40;
      saved[node.id] = { width: targetW, height: h };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleSameHeight = useCallback(() => {
    takeSnapshot();
    const targetH = (nodes[0].style?.height as number) ?? 40;
    const selectedIds = new Set(nodes.map((n) => n.id));
    setNodes((all) =>
      all.map((n) =>
        selectedIds.has(n.id) ? { ...n, style: { ...n.style, height: targetH } } : n,
      ),
    );
    const key = `${storagePrefix}-node-sizes`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    for (const node of nodes) {
      const w = (node.style?.width as number) ?? 120;
      saved[node.id] = { width: w, height: targetH };
    }
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleDistributeHorizontally = useCallback(() => {
    takeSnapshot();
    const sorted = [...nodes].sort((a, b) => a.position.x - b.position.x);
    const totalWidth = sorted.reduce((sum, n) => sum + ((n.style?.width as number) ?? 120), 0);
    const span = (sorted[sorted.length - 1].position.x + ((sorted[sorted.length - 1].style?.width as number) ?? 120)) - sorted[0].position.x;
    const gap = (span - totalWidth) / (sorted.length - 1);
    const newPositions: Record<string, { x: number; y: number }> = {};
    let cursor = sorted[0].position.x;
    for (const node of sorted) {
      newPositions[node.id] = { x: cursor, y: node.position.y };
      cursor += ((node.style?.width as number) ?? 120) + gap;
    }
    setNodes((all) =>
      all.map((n) => (newPositions[n.id] ? { ...n, position: newPositions[n.id] } : n)),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    Object.assign(saved, newPositions);
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  const handleDistributeVertically = useCallback(() => {
    takeSnapshot();
    const sorted = [...nodes].sort((a, b) => a.position.y - b.position.y);
    const totalHeight = sorted.reduce((sum, n) => sum + ((n.style?.height as number) ?? 40), 0);
    const span = (sorted[sorted.length - 1].position.y + ((sorted[sorted.length - 1].style?.height as number) ?? 40)) - sorted[0].position.y;
    const gap = (span - totalHeight) / (sorted.length - 1);
    const newPositions: Record<string, { x: number; y: number }> = {};
    let cursor = sorted[0].position.y;
    for (const node of sorted) {
      newPositions[node.id] = { x: node.position.x, y: cursor };
      cursor += ((node.style?.height as number) ?? 40) + gap;
    }
    setNodes((all) =>
      all.map((n) => (newPositions[n.id] ? { ...n, position: newPositions[n.id] } : n)),
    );
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    Object.assign(saved, newPositions);
    localStorage.setItem(key, JSON.stringify(saved));
    setOpen(false);
  }, [takeSnapshot, nodes, setNodes, storagePrefix]);

  // Member positions are parent-relative, so align / distribute / same-size
  // only compare correctly within one group.
  const mixedParents = nodes.some((n) => (n.parentId ?? null) !== (nodes[0].parentId ?? null));
  const itemTitle = mixedParents ? 'Select nodes within the same group' : undefined;

  const isMulti = nodes.length >= 2;
  const isDistributable = nodes.length >= 3;

  const items: { label: string; run: () => void; show: boolean }[] = [
    { label: 'Align left', run: handleAlignLeft, show: isMulti },
    { label: 'Align top', run: handleAlignTop, show: isMulti },
    { label: 'Align right', run: handleAlignRight, show: isMulti },
    { label: 'Align bottom', run: handleAlignBottom, show: isMulti },
    { label: 'Distribute horizontally', run: handleDistributeHorizontally, show: isDistributable },
    { label: 'Distribute vertically', run: handleDistributeVertically, show: isDistributable },
    { label: 'Same width', run: handleSameWidth, show: isMulti },
    { label: 'Same height', run: handleSameHeight, show: isMulti },
  ].filter((item) => item.show);
  // Every item needs 2+ nodes: a single selected node gets no trigger at all
  // (its own actions live in the node's top-left ⋯ menu).
  if (items.length === 0) return null;

  return (
    <EdgeLabelRenderer>
      <div
        ref={containerRef}
        className="nodrag nopan selection-menu"
        style={{ transform: `translate(${anchor.x}px, ${anchor.y}px)` }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}>
        <button
          className="selection-menu__trigger"
          title="Selection actions"
          onClick={() => setOpen((o) => !o)}>
          ···
        </button>
        {open && (
          <div className="selection-menu__dropdown">
            {items.map((item) => (
              <button
                key={item.label}
                className="selection-menu__item"
                disabled={mixedParents}
                title={itemTitle}
                onClick={item.run}>
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </EdgeLabelRenderer>
  );
}
