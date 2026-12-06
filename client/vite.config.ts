import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // The API is the ybc Worker (`npm run dev` in ybc-socials, port 8787).
    // changeOrigin so the Worker sees its own address and builds sign-up links on it.
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
    },
  },
});
