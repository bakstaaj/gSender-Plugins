import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  define: {'import.meta.env.VITE_STANDALONE': JSON.stringify('true')},
  resolve: {alias: {'@sienci/gsender-plugin-sdk': fileURLToPath(new URL('./src/standalone-sdk.js', import.meta.url))}},
  build: {outDir: 'standalone-web', emptyOutDir: true},
});
