import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
const buildVersion = `${process.env.npm_package_version ?? 'dev'} · ${new Date().toISOString()}`;
export default defineConfig({
  root: 'web',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(buildVersion) },
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
});
