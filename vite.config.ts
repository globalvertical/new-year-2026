import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' keeps every asset relative so the site works under the
// GitHub Pages project sub-path https://globalvertical.github.io/new-year-2026/
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
});
