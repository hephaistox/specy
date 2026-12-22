import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import cssInjectedByJs from 'vite-plugin-css-injected-by-js';

// Serves dist/specy-diagram-engine.js raw from disk on every request,
// bypassing Vite's transform pipeline and in-memory cache entirely.
const serveWidgetRaw = {
  name: 'serve-widget-raw',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] === '/dist/specy-diagram-engine.js') {
        const filePath = path.resolve('dist/specy-diagram-engine.js');
        if (fs.existsSync(filePath)) {
          res.setHeader('Content-Type', 'application/javascript');
          res.setHeader('Cache-Control', 'no-store');
          res.end(fs.readFileSync(filePath));
          return;
        }
      }
      next();
    });
  },
};

// React Flow 13 puts its styles in `@layer xyflow`, where any unlayered rule
// beats them, whatever its specificity. The engine's styles, and those of the
// host pages, are written against the plain cascade (a `.react-flow__handle`
// rule outranks a shorter one of ours): take the layer off.
const unlayerReactFlow = {
  name: 'unlayer-react-flow',
  enforce: 'pre',
  transform(code, id) {
    if (!/@xyflow\/react\/dist\/style\.css/.test(id)) return null;
    return { code: code.replaceAll('@layer xyflow {', '@media all {'), map: null };
  },
};

export default defineConfig({
  plugins: [unlayerReactFlow, react(), cssInjectedByJs(), serveWidgetRaw],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  server: {
    allowedHosts: ['hydrogen.tail5adb54.ts.net', 'hydrogen.defsquare.com'],
  },
  build: {
    assetsInlineLimit: 8192,
    outDir: 'dist',
    emptyOutDir: true,
    lib: {
      entry: 'src/main.jsx',
      name: 'SpecyDiagramEngine',
      formats: ['iife'],
      fileName: () => 'specy-diagram-engine.js',
    },
  },
});
