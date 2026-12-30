import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative addresses, so the same build works at the root of a domain and under github.io/<repository>/.
  base: './',
  plugins: [react(), tailwindcss()],
  build: { target: ['chrome111', 'edge111', 'firefox121', 'safari16.4'], assetsInlineLimit: 40_000 },
});
