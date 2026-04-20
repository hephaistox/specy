# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a React + Vite application that uses **@xyflow/react** (formerly React Flow) v12.9.3 for building node-based diagrams and flow charts. The project is a minimal setup demonstrating interactive node-based UI capabilities.

## Development Commands

### Running the Development Server
```bash
npm run dev
```
Starts Vite dev server with HMR (Hot Module Replacement) at http://localhost:5173

### Building for Production
```bash
npm run build
```
Creates optimized production build in `dist/` directory

### Linting
```bash
npm run lint
```
Runs ESLint on all .js and .jsx files

### Preview Production Build
```bash
npm run preview
```
Locally preview the production build

## Architecture

### Core Dependencies
- **@xyflow/react**: Node-based UI library for creating interactive flow diagrams
- **React 19.2**: Using latest React with StrictMode enabled
- **Vite 7.2**: Build tool and dev server

### Application Structure

The application follows a simple single-component architecture:

- **src/main.jsx**: Entry point that:
  - Imports XYFlow styles (`@xyflow/react/dist/style.css`)
  - Renders the App component in StrictMode
  - Mounts to `#root` in index.html

- **src/App.jsx**: Main application component implementing ReactFlow with:
  - **State Management**: Uses `useState` for nodes and edges
  - **Change Handlers**: `useCallback` hooks for `onNodesChange`, `onEdgesChange`, `onConnect`
  - **XYFlow Helpers**: Uses `applyNodeChanges`, `applyEdgeChanges`, `addEdge` from @xyflow/react
  - **UI Components**: Renders ReactFlow with Controls, MiniMap, and Background (dots variant)
  - **Layout**: Full viewport (100vw x 100vh) with `fitView` enabled

### XYFlow Pattern

This codebase uses the **controlled component pattern** for ReactFlow:
1. Nodes and edges are stored in React state
2. Changes are applied via `applyNodeChanges`/`applyEdgeChanges` helper functions
3. Connections are handled via `addEdge` helper
4. All change handlers use `useCallback` for performance optimization

When working with ReactFlow features:
- Node/edge data is stored in the `data` property of each node/edge object
- Positions are controlled via `position: { x, y }` on nodes
- Edges connect via `source` and `target` node IDs
- The component includes Controls (zoom/pan), MiniMap (overview), and Background (visual grid)

## Configuration

### ESLint
- Uses flat config format (`eslint.config.js`)
- Configured for React Hooks and React Refresh
- Custom rule: allows unused vars with uppercase naming (`varsIgnorePattern: '^[A-Z_]'`)
- Ignores `dist/` directory

### Vite
- Standard Vite + React setup with `@vitejs/plugin-react`
- Uses Babel for Fast Refresh (not SWC)
- React Compiler is NOT enabled

## Key Files

- `src/App.jsx` - Main ReactFlow component implementation
- `src/main.jsx` - Application entry point
- `vite.config.js` - Vite configuration
- `eslint.config.js` - ESLint flat config
- `index.html` - HTML template with `#root` mount point
