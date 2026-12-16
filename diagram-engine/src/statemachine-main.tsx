import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import StateTimelineApp from './StateTimelineApp';

import '@xyflow/react/dist/style.css';
import './index.css';

const mountEl = document.getElementById('statemachine')!;

createRoot(mountEl).render(
  <StrictMode>
    <StateTimelineApp />
  </StrictMode>,
);
