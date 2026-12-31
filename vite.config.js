import { defineConfig } from 'vite';
import { attachGameServer } from './server/index.js';

export default defineConfig({
  root: 'client',
  base: './',
  envDir: '..',
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { host: true, fs: { allow: ['..'] } },
  plugins: [
    // `npm run dev` is the whole game: Vite and the multiplayer server share one port.
    { name: 'game-server', configureServer: ({ httpServer }) => void attachGameServer(httpServer) },
  ],
});
