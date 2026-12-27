import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
export default defineConfig({ plugins: [react(), VitePWA({
  registerType: 'autoUpdate',
  manifest: { name: 'HealthSync', short_name: 'HealthSync', display: 'standalone', theme_color: '#16323a', background_color: '#f3f6f6' },
  workbox: { globPatterns: ['**/*.{js,css,html,geojson}'] },
})], server: { fs: { allow: ['..'] } } });
