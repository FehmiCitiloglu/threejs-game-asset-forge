import './style.css';
import { StudioApp } from './studio/StudioApp';

const container = document.getElementById('canvas-container');
if (!container) {
  throw new Error('Missing #canvas-container element in index.html');
}

new StudioApp(container);
