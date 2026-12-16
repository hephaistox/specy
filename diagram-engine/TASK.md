# Diagram Engine — Task List

## Task 1 — Make the `er-frame` group resizable

**Status:** Pending

### Problem
`FrameNode` has no `NodeResizer`. The frame is set to `selectable: false, draggable: false` and the outer ReactFlow wrapper has `pointer-events: none`, making it impossible to select or resize.

### Changes

**`src/EntityRelationApp.tsx`**
- Import `useCallback`, `NodeResizer`, `ResizeDragEvent`, `ResizeParams` from their packages
- Update `FrameNode` to accept `id` from `NodeProps`
- Add `NodeResizer` inside `FrameNode` with `onResizeEnd` that persists size to `entity-relation-node-sizes` localStorage key
- Reuse `node-shell__resize-line` / `node-shell__resize-handle` CSS classes

**`src/EntityRelationApp.css`**
- Remove the `.react-flow__node-er-frame { pointer-events: none }` rule (it blocks resize handles)

**`src/entity-relation-data.ts`**
- Remove `selectable: false` from frame node data (keep `draggable: false`)
- Add `zIndex: -1` to frame node data so concept nodes always render on top

**`src/types.ts`**
- In `canvasDiagramToReactFlow`, add: `...(typeof n.data?.zIndex === 'number' ? { zIndex: n.data.zIndex as number } : {})`

### Verification
- Click the dashed frame border → resize handles appear
- Drag a corner → frame resizes and size persists after page reload

---

## Task 2 — Allow edges to be reconnected to a different handle

**Status:** Pending

### Problem
`DiagramRenderer.tsx` has `onConnect` for new edges but no `onReconnect`. Dragging an existing edge endpoint does nothing.

### Changes

**`src/components/DiagramRenderer.tsx`**
- Add `reconnectEdge` to the `@xyflow/react` import
- Add `handleReconnect` callback: `(oldEdge, newConnection) => setEdges(edges => reconnectEdge(oldEdge, newConnection, edges))`
- Add `onReconnect={handleReconnect}` and `reconnectRadius={20}` to the `<ReactFlow>` component

### Verification
- Hover near the source or target end of an existing edge → drag handle appears
- Drag to a different handle on any node → edge reconnects to the new handle

---

## Task 3 — Replace logo and increase Panel margins

**Status:** Pending

### Problem
`DiagramRenderer.tsx` uses the old `specy-logo-blue-on-white.svg`. The Panel has minimal margins.

### Changes

**`src/components/DiagramRenderer.tsx`**
- Change import: `specy-logo-blue-on-white.svg` → `specy-ai-logo-blue-on-white.svg`
- Update Panel markup: add `margin: '8px 12px'` to the img style and bump height to `40px`

```tsx
<Panel position="bottom-left">
  <img src={specyLogo} alt="Specy" style={{ height: '40px', display: 'block', margin: '8px 12px' }} />
</Panel>
```

### Verification
- Bottom-left corner shows the new `specy-ai` logo with comfortable spacing from the viewport edge
