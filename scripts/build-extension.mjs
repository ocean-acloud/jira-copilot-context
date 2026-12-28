import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cp, mkdir, rename, access, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const publicDir = resolve(rootDir, 'public');

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function run() {
  console.log('[build] Pass 1/4: Building Side Panel React app...');
  await build({
    configFile: false,
    base: './',
    root: resolve(rootDir, 'src/sidepanel'),
    plugins: [react(), tailwindcss()],
    build: {
      outDir: distDir,
      emptyOutDir: true,
      target: 'es2022',
      rollupOptions: {
        input: resolve(rootDir, 'src/sidepanel/index.html'),
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('react-dom') || /node_modules[\\/]react[\\/]/.test(id)) {
              return 'vendor-react';
            }
            if (id.includes('@radix-ui')) {
              return 'vendor-radix';
            }
            if (
              id.includes('react-markdown') ||
              id.includes('remark-') ||
              id.includes('mdast') ||
              id.includes('micromark') ||
              id.includes('hast') ||
              id.includes('unified') ||
              id.includes('unist') ||
              id.includes('vfile') ||
              id.includes('property-information') ||
              id.includes('comma-separated-tokens') ||
              id.includes('space-separated-tokens') ||
              id.includes('decode-named-character-reference') ||
              id.includes('character-entities')
            ) {
              return 'vendor-markdown';
            }
            return undefined;
          },
        },
      },
    },
  });

  // Ensure sidepanel.html is at dist/sidepanel.html
  const indexHtmlPath = resolve(distDir, 'index.html');
  const sidepanelHtmlPath = resolve(distDir, 'sidepanel.html');
  if (await exists(indexHtmlPath)) {
    await rename(indexHtmlPath, sidepanelHtmlPath);
  }

  console.log('[build] Pass 2/4: Building MV3 Service Worker...');
  await build({
    configFile: false,
    publicDir: false,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: 'es2022',
      lib: {
        entry: resolve(rootDir, 'src/background/service-worker.ts'),
        name: 'JiraCopilotBackground',
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
      minify: 'esbuild',
    },
  });

  const contentEntries = [
    {
      entry: resolve(rootDir, 'src/content/jira-interceptor.ts'),
      name: 'JiraCopilotInterceptor',
      file: 'jira-interceptor.js',
    },
    {
      entry: resolve(rootDir, 'src/content/jira-bridge.ts'),
      name: 'JiraCopilotBridge',
      file: 'jira-bridge.js',
    },
    {
      entry: resolve(rootDir, 'src/content/copilot-bridge.ts'),
      name: 'CopilotBridge',
      file: 'copilot-bridge.js',
    },
  ];

  console.log('[build] Pass 3/4: Building self-contained IIFE content scripts...');
  for (const cs of contentEntries) {
    await build({
      configFile: false,
      publicDir: false,
      build: {
        outDir: distDir,
        emptyOutDir: false,
        target: 'es2022',
        lib: {
          entry: cs.entry,
          name: cs.name,
          formats: ['iife'],
          fileName: () => cs.file,
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
        minify: 'esbuild',
      },
    });
  }

  console.log('[build] Pass 4/4: Copying manifest.json and icons...');
  await mkdir(distDir, { recursive: true });
  await cp(resolve(publicDir, 'manifest.json'), resolve(distDir, 'manifest.json'));
  const iconsSrc = resolve(publicDir, 'icons');
  if (await exists(iconsSrc)) {
    const iconsDst = resolve(distDir, 'icons');
    await mkdir(iconsDst, { recursive: true });
    await cp(iconsSrc, iconsDst, { recursive: true });
  }

  const outFiles = await readdir(distDir);
  console.log('[build] Done! Output in dist/:', outFiles.join(', '));
}

run().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
