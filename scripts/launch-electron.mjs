import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function createCleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function resolveElectronBinary() {
  const electronPath = require('electron');
  if (typeof electronPath !== 'string' || !electronPath.trim()) {
    throw new Error('Could not resolve Electron executable path.');
  }
  return electronPath;
}

async function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function findAvailablePort(preferred = 5173) {
  if (await isPortFree(preferred)) {
    return preferred;
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferred + 1;
      server.close(() => resolve(port));
    });
  });
}

async function startDevMode(extraArgs) {
  const esbuild = await import('esbuild');
  const { createServer } = await import('vite');

  const mainCtx = await esbuild.context({
    entryPoints: [path.join(rootDir, 'electron/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(rootDir, 'dist-electron/main.cjs'),
    sourcemap: true,
  });

  const preloadCtx = await esbuild.context({
    entryPoints: [path.join(rootDir, 'electron/preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
    sourcemap: true,
  });

  await Promise.all([mainCtx.rebuild(), preloadCtx.rebuild()]);
  await Promise.all([mainCtx.watch(), preloadCtx.watch()]);

  const port = await findAvailablePort(5173);
  const viteServer = await createServer({
    configFile: path.join(rootDir, 'vite.config.ts'),
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
    },
  });
  await viteServer.listen();

  const devUrl = `http://127.0.0.1:${port}`;
  const electronBin = resolveElectronBinary();
  const child = spawn(electronBin, ['.', ...extraArgs], {
    cwd: rootDir,
    stdio: 'inherit',
    env: createCleanEnv({ VITE_DEV_SERVER_URL: devUrl }),
  });

  let shuttingDown = false;
  const cleanup = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.allSettled([
      mainCtx.dispose(),
      preloadCtx.dispose(),
      viteServer.close(),
    ]);
  };

  process.on('SIGINT', async () => {
    if (!child.killed) child.kill('SIGINT');
    await cleanup();
    process.exit(130);
  });

  process.on('SIGTERM', async () => {
    if (!child.killed) child.kill('SIGTERM');
    await cleanup();
    process.exit(143);
  });

  child.on('exit', async (code, signal) => {
    await cleanup();
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
}

function startProdMode(extraArgs) {
  const electronBin = resolveElectronBinary();
  const child = spawn(electronBin, ['.', ...extraArgs], {
    cwd: rootDir,
    stdio: 'inherit',
    env: createCleanEnv(),
  });

  child.on('exit', (code, signal) => {
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const isDev = args.includes('--dev');
  const extraArgs = args.filter((a) => a !== '--dev');

  if (isDev) {
    await startDevMode(extraArgs);
  } else {
    startProdMode(extraArgs);
  }
}

main().catch((err) => {
  console.error('[launch-electron] fatal error:', err);
  process.exit(1);
});
