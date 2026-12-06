import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

function pwaServiceWorkerVersionPlugin(): Plugin {
  let outDir = resolve(__dirname, 'dist');
  return {
    name: 'pwa-service-worker-version',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = resolve(outDir, 'sw.js');
      const indexPath = resolve(outDir, 'index.html');
      if (!existsSync(swPath) || !existsSync(indexPath)) return;

      const hash = createHash('sha256');
      hash.update(readFileSync(indexPath));
      const manifestPath = resolve(outDir, 'manifest.webmanifest');
      if (existsSync(manifestPath)) {
        hash.update(readFileSync(manifestPath));
      }
      const version = hash.digest('hex').slice(0, 12);
      const swSource = readFileSync(swPath, 'utf-8');
      if (swSource.includes('__SW_CACHE_VERSION__')) {
        writeFileSync(swPath, swSource.replace('__SW_CACHE_VERSION__', version), 'utf-8');
      }
    },
  };
}

export default defineConfig({
  plugins: [viteSingleFile(), pwaServiceWorkerVersionPlugin()],
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@simulation': resolve(__dirname, 'src/simulation'),
      '@rendering': resolve(__dirname, 'src/rendering'),
      '@ui': resolve(__dirname, 'src/ui'),
      '@audio': resolve(__dirname, 'src/audio'),
    },
  },
  server: {
    port: 5173,
    open: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    copyPublicDir: true,
    chunkSizeWarningLimit: 1200,
  },
});
