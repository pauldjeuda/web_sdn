import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/outfit';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './workflow.css';
import { App } from './App.js';
import './theme.css'; // en dernier : le thème prime sur les styles des pages

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
