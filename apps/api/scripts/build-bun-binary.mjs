#!/usr/bin/env bun
/**
 * Package the NestJS admin API service into a standalone Bun executable.
 *
 * Usage:
 *   bun scripts/build-bun-binary.mjs                # build project, then compile
 *   bun scripts/build-bun-binary.mjs --skip-build   # bundle existing dist/
 *   bun scripts/build-bun-binary.mjs --no-bytecode  # disable bytecode precompile
 *
 * Bytecode precompilation (Bun's `bytecode: true`) is enabled by default for
 * faster cold starts.
 *
 * Native runtime files are embedded as Bun assets so the executable stays
 * self-contained:
 *   - Prisma query engine      (node_modules/.prisma/client/query_engine-*.node)
 *   - bcrypt native addon      (node_modules/bcrypt/prebuilds/<platform>-<arch>/bcrypt.node)
 *
 * Compatibility shims:
 *   - Optional peer packages that are not installed (never invoked at runtime)
 *     are stubbed so the bundler does not fail on Nest's lazy require() calls.
 *   - @sentry/profiling-node ships a V8-specific native addon that cannot run
 *     inside Bun; it is replaced with a no-op profiling integration.
 *   - node-gyp-build is replaced by a loader that points bcrypt at the embedded
 *     native addon instead of scanning node_modules at runtime.
 *   - pino's `transport` option spawns a worker thread that cannot resolve its
 *     dependencies inside a single-file executable; pino-pretty is inlined.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(apiRoot, '..', '..');
const distDir = path.join(apiRoot, 'dist');
const appEntryFile = path.join(distDir, 'admin-main.js');
const entryFile = path.join(scriptDir, 'bun-entry.ts');
const outDir = path.join(distDir, 'bun');
const apiRequire = createRequire(path.join(apiRoot, 'package.json'));
const outFile = path.join(outDir, process.platform === 'win32' ? 'admin-main.exe' : 'admin-main');

const skipBuild = process.argv.includes('--skip-build');
const bytecode = !process.argv.includes('--no-bytecode');

if (!skipBuild) {
  console.log('[bun-binary] running project build...');
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  execFileSync(pnpm, ['build'], { cwd: repoRoot, stdio: 'inherit', shell: true });
}

if (!existsSync(appEntryFile)) {
  console.error(`[bun-binary] missing ${appEntryFile}; run without --skip-build first`);
  process.exit(1);
}

// --- locate embeddable runtime assets ---------------------------------------
const prismaClientCandidates = [
  path.join(repoRoot, 'node_modules', '.prisma', 'client'),
  path.join(apiRoot, 'node_modules', '.prisma', 'client'),
];
let prismaEngineFile;
for (const candidate of prismaClientCandidates) {
  if (!existsSync(candidate)) continue;
  const entries = await readdir(candidate);
  const engine = entries.find(
    (name) => name.endsWith('.node') && /^(lib)?query_engine[-.]/.test(name),
  );
  if (engine) {
    prismaEngineFile = path.join(candidate, engine);
    break;
  }
}
if (!prismaEngineFile) {
  console.error('[bun-binary] could not find a generated Prisma query engine (.node)');
  process.exit(1);
}

const bcryptDir = path.dirname(apiRequire.resolve('bcrypt/package.json'));
const bcryptPlatformDir = `${process.platform}-${process.arch}`;
const bcryptAddonFile = [
  path.join(bcryptDir, 'prebuilds', bcryptPlatformDir, 'bcrypt.node'),
  path.join(bcryptDir, 'build', 'Release', 'bcrypt_lib.node'),
].find((candidate) => existsSync(candidate));
if (!bcryptAddonFile) {
  console.error(
    `[bun-binary] could not find a bcrypt native addon for ${bcryptPlatformDir} under ${bcryptDir}`,
  );
  process.exit(1);
}

// --- build plugins ----------------------------------------------------------
const SHIM_NS = 'bun-binary-shim';

// Peer packages whose require() calls live in unused code paths of Nest core /
// optional SDKs. They are not installed in this project, so they can never be
// loaded at runtime under Node either.
const OPTIONAL_PEER_STUBS = new Set([
  'class-validator',
  'class-transformer',
  'proxy-agent',
  '@fastify/view',
  '@nestjs/platform-express',
  '@nestjs/microservices',
  '@nestjs/microservices/microservices-module',
  '@nestjs/websockets/socket-module',
]);

const SENTRY_PROFILING_SHIM = `
module.exports = {
  nodeProfilingIntegration() {
    return { name: 'SentryProfilingDisabledInBun', setupOnce() {} };
  },
};
`;

const SENTRY_CPU_PROFILER_SHIM = `
module.exports = {
  ProfileFormat: { THREAD: 0, CHUNK: 1, 0: 'THREAD', 1: 'CHUNK' },
  CpuProfilerBindings: { startProfiling() {}, stopProfiling() { return null; } },
  PrivateCpuProfilerBindings: undefined,
  importCppBindingsModule() { return undefined; },
};
`;

// bcrypt loads its prebuilt addon through node-gyp-build, which scans
// node_modules on disk. Inside a single-file executable the addon is embedded
// as an asset instead; bun-entry.ts exposes its virtual path on globalThis.
const NODE_GYP_BUILD_SHIM = `
module.exports = function loadEmbeddedAddon() {
  const addonPath = globalThis.__BUN_BCRYPT_ADDON__;
  if (!addonPath) {
    throw new Error('Embedded bcrypt native addon path is not configured');
  }
  return require(addonPath);
};
`;

// pino's `transport` option spawns a thread-stream worker which cannot resolve
// its dependencies inside a single-file executable. Non-production logs use
// pino-pretty, so run pino-pretty inline as the destination stream instead.
const pinoEntry = apiRequire.resolve('pino');
const pinoPrettyEntry = apiRequire.resolve('pino-pretty');
const PINO_SHIM = `
const realPino = require(${JSON.stringify(pinoEntry)});
const pretty = require(${JSON.stringify(pinoPrettyEntry)});
const rawPino = typeof realPino === 'function' ? realPino : realPino.pino;
function pinoInlinePretty(opts, dest) {
  if (
    opts && typeof opts === 'object' && opts.transport && !opts.destination && !dest &&
    opts.transport.target === 'pino-pretty'
  ) {
    const rest = Object.assign({}, opts);
    const transport = rest.transport;
    delete rest.transport;
    return rawPino(rest, pretty(transport.options || {}));
  }
  if (opts && typeof opts === 'object' && opts.transport) {
    const rest = Object.assign({}, opts);
    delete rest.transport;
    return rawPino(rest, dest);
  }
  return rawPino(opts, dest);
}
Object.assign(pinoInlinePretty, realPino);
pinoInlinePretty.pino = pinoInlinePretty;
pinoInlinePretty.default = pinoInlinePretty;
module.exports = pinoInlinePretty;
`;

const compatPlugin = {
  name: 'bun-binary-compat',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.path === '@sentry/profiling-node') {
        return { path: 'sentry-profiling-node', namespace: SHIM_NS };
      }
      if (args.path === '@sentry-internal/node-cpu-profiler' || args.path === '@sentry/node-cpu-profiler') {
        return { path: 'sentry-cpu-profiler', namespace: SHIM_NS };
      }
      if (args.path === 'pino') {
        return { path: 'pino-inline-pretty', namespace: SHIM_NS };
      }
      if (args.path === 'node-gyp-build' && args.importer.includes(`${path.sep}bcrypt${path.sep}`)) {
        return { path: 'node-gyp-build-embedded', namespace: SHIM_NS };
      }
      if (OPTIONAL_PEER_STUBS.has(args.path)) {
        return { path: `optional-peer:${args.path}`, namespace: SHIM_NS };
      }
      return undefined;
    });
    build.onLoad({ filter: /.*/, namespace: SHIM_NS }, (args) => {
      if (args.path === 'sentry-profiling-node') {
        return { contents: SENTRY_PROFILING_SHIM, loader: 'js' };
      }
      if (args.path === 'sentry-cpu-profiler') {
        return { contents: SENTRY_CPU_PROFILER_SHIM, loader: 'js' };
      }
      if (args.path === 'pino-inline-pretty') {
        return { contents: PINO_SHIM, loader: 'js' };
      }
      if (args.path === 'node-gyp-build-embedded') {
        return { contents: NODE_GYP_BUILD_SHIM, loader: 'js' };
      }
      return { contents: 'module.exports = {};', loader: 'js' };
    });
  },
};

// --- compile ----------------------------------------------------------------
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const assets = [prismaEngineFile, bcryptAddonFile];

console.log('[bun-binary] bundling:');
for (const asset of assets) console.log(`  asset: ${path.relative(repoRoot, asset)}`);

const startedAt = performance.now();
const result = await Bun.build({
  entrypoints: [entryFile],
  compile: {
    outfile: outFile,
    assets,
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
  plugins: [compatPlugin],
  minify: false,
  sourcemap: 'none',
  target: 'bun',
  ...(bytecode ? { bytecode: true } : {}),
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  console.error('[bun-binary] build failed');
  process.exit(1);
}

const { size } = await stat(outFile);
const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
console.log(`[bun-binary] wrote ${path.relative(repoRoot, outFile)}`);
console.log(`[bun-binary] size: ${(size / 1024 / 1024).toFixed(1)} MB, compile time: ${seconds}s`);
