import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

function getAiStudioPreviewAllowedHosts(): string[] {
  const hosts = new Set<string>();

  const addHost = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return;
    const hostname = trimmed.replace(/:\d+$/, '');
    if (hostname && hostname !== '*' && !hostname.startsWith('.')) {
      hosts.add(hostname);
    }
  };

  if (process.env.APP_URL) {
    try {
      const parsed = new URL(process.env.APP_URL);
      const host = parsed.hostname.toLowerCase();
      addHost(host);
      if (/^ais-dev-.+\.run\.app$/.test(host)) {
        addHost(host.replace(/^ais-dev-/, 'ais-pre-'));
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }

  if (process.env.NG_ALLOWED_HOSTS) {
    for (const entry of process.env.NG_ALLOWED_HOSTS.split(',')) {
      addHost(entry);
    }
  }

  return Array.from(hosts);
}

export default defineConfig(() => {
  const allowedHosts = getAiStudioPreviewAllowedHosts();

  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      ...(allowedHosts.length > 0 ? {allowedHosts} : {}),
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
