import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './workflow.css';
import { App } from './App.js';

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
