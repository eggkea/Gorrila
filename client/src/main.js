import './styles/style.css';
import { Game } from './game/Game.js';

// Dev only: `?emulate` installs Meta's WebXR emulator, a scriptable Quest 3 at window.xrDevice.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('emulate')) {
  const { XRDevice, metaQuest3 } = await import('iwer');
  window.xrDevice = new XRDevice(metaQuest3);
  window.xrDevice.installRuntime({ forceInstall: true });
}

const status = document.querySelector('#status span');
try {
  const game = new Game(document.getElementById('view'));
  if (import.meta.env.DEV) window.game = game;
  // Let the menu paint before the map build blocks the thread.
  requestAnimationFrame(() => setTimeout(() => game.start().catch(fail)));
} catch (error) {
  fail(error);
}

function fail(error) {
  console.error(error);
  status.textContent = `The game could not start: ${error.message}`;
}
