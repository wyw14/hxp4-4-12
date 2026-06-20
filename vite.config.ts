import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  server: {
    port: 5112,
    strictPort: true,
    open: true
  }
});