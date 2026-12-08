import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Local Dev-Server API allowing the 3D Studio to load/save human edits directly into
 * `src/assets/overrides/<assetId>.override.json` and save viewport inspection snapshots
 * into `exports/snapshots/<assetId>.png` for human + Antigravity collaboration.
 */
function assetStudioPersistencePlugin(): Plugin {
  const overridesDir = path.resolve(process.cwd(), 'src/assets/overrides');
  const snapshotsDir = path.resolve(process.cwd(), 'exports/snapshots');

  return {
    name: 'asset-studio-persistence',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';

        if (url.startsWith('/api/overrides/')) {
          const id = sanitizeId(url.slice('/api/overrides/'.length).split('?')[0]);
          if (!id) {
            sendJson(res, 400, { error: 'Missing asset id' });
            return;
          }

          const filePath = path.join(overridesDir, `${id}.override.json`);

          try {
            if (req.method === 'GET') {
              try {
                const raw = await fs.readFile(filePath, 'utf8');
                sendJson(res, 200, { exists: true, data: JSON.parse(raw) });
              } catch {
                sendJson(res, 200, { exists: false, data: null });
              }
              return;
            }

            if (req.method === 'POST') {
              const body = await readBody(req);
              const parsed = JSON.parse(body);
              await fs.mkdir(overridesDir, { recursive: true });
              await fs.writeFile(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
              sendJson(res, 200, { ok: true, path: `src/assets/overrides/${id}.override.json` });
              return;
            }

            if (req.method === 'DELETE') {
              await fs.rm(filePath, { force: true });
              sendJson(res, 200, { ok: true });
              return;
            }
          } catch (err) {
            sendJson(res, 500, {
              error: err instanceof Error ? err.message : String(err),
            });
            return;
          }
        }

        if (url.startsWith('/api/snapshots/') && req.method === 'POST') {
          const id = sanitizeId(url.slice('/api/snapshots/'.length).split('?')[0]);
          if (!id) {
            sendJson(res, 400, { error: 'Missing snapshot id' });
            return;
          }

          try {
            const body = JSON.parse(await readBody(req)) as { dataUrl?: string };
            const match = body.dataUrl?.match(/^data:image\/png;base64,(.+)$/);
            if (!match) {
              sendJson(res, 400, { error: 'Invalid PNG dataUrl' });
              return;
            }
            await fs.mkdir(snapshotsDir, { recursive: true });
            const outPath = path.join(snapshotsDir, `${id}.png`);
            await fs.writeFile(outPath, Buffer.from(match[1], 'base64'));
            sendJson(res, 200, { ok: true, path: `exports/snapshots/${id}.png` });
            return;
          } catch (err) {
            sendJson(res, 500, {
              error: err instanceof Error ? err.message : String(err),
            });
            return;
          }
        }

        next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [assetStudioPersistencePlugin()],
  server: {
    port: 5173,
    open: false,
    watch: {
      // Prevent browser reload when saving Studio overrides or snapshots to disk
      ignored: ['**/src/assets/overrides/**', '**/exports/**'],
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
});
