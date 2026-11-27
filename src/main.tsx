import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { useStore } from './store';
import { treeRendererRef } from './render/CanvasStage';
import './styles.css';

if (import.meta.env.DEV) {
  // debugging / e2e hook, stripped from production builds
  (window as unknown as Record<string, unknown>).__kingraph = { useStore, treeRendererRef };
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
