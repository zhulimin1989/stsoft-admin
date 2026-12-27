/**
 * Standalone Bun executable entry shim.
 *
 * Assets embedded with `compile.assets` live under `import.meta.dir`
 * (`B:/~BUN/root` on Windows) inside the virtual filesystem. The application
 * code resolves native addons relative to its build-time `__dirname`, so this
 * shim redirects those lookups to the embedded copies before the app is loaded:
 *
 *   - Prisma query engine (PRISMA_QUERY_ENGINE_LIBRARY + process.dlopen shim)
 *   - bcrypt native addon (globalThis.__BUN_BCRYPT_ADDON__ for node-gyp-build shim)
 */
import { join } from 'node:path';

// In regular --compile builds import.meta.dir is the virtual root
// (B:/~BUN/root); with bytecode builds the module runs in CJS mode where
// Bun.main points at the executable inside the same virtual root.
const bunMain = String((Bun as any).main ?? '');
const embeddedRoot = bunMain.includes('~BUN') ? join(bunMain, '..') : import.meta.dir;
const embeddedFiles: Array<{ name: string }> = (Bun as any).embeddedFiles ?? [];

const req = require as NodeRequire;

// --- Prisma: embedded native query engine ----------------------------------
const prismaEngine = embeddedFiles.find((file) => /^(lib)?query_engine[-.].*\.node$/.test(file.name));
if (prismaEngine) {
  process.env.PRISMA_QUERY_ENGINE_LIBRARY =
    process.env.PRISMA_QUERY_ENGINE_LIBRARY || join(embeddedRoot, prismaEngine.name);
}

// --- bcrypt: embedded native addon -----------------------------------------
const bcryptAddon = embeddedFiles.find((file) => /(^|[\\/])bcrypt\.node$/.test(file.name));
if (bcryptAddon) {
  (globalThis as any).__BUN_BCRYPT_ADDON__ = join(embeddedRoot, bcryptAddon.name);
}

const originalDlopen = process.dlopen;
let loadingEmbeddedAddon = false;
(process as any).dlopen = function patchedDlopen(module: any, filename: any, flags?: any) {
  const raw = String(filename ?? '');
  const normalized = raw.startsWith('\\\\?\\') ? raw.slice(4) : raw;
  if (normalized.includes('~BUN') && !loadingEmbeddedAddon) {
    // Bun's require() sets up embedded-addon extraction and then calls
    // process.dlopen again; let that nested call fall through to the original.
    loadingEmbeddedAddon = true;
    try {
      module.exports = req(normalized);
    } finally {
      loadingEmbeddedAddon = false;
    }
    return;
  }
  return (originalDlopen as any).call(process, module, filename, flags);
};

// --- boot the Nest application ---------------------------------------------
// Literal require() so Bun's bundler includes the compiled application.
require('../dist/admin-main.js');
