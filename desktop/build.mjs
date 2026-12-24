// Bundles the Electron main process and the Fastify server into single-file ESM bundles,
// so the packaged app needs neither node_modules nor tsx.
import { build } from 'esbuild';

const banner = {
  // Bundled CommonJS dependencies (fastify etc.) use require().
  js: "import { createRequire as __syntexRequire } from 'node:module'; const require = __syntexRequire(import.meta.url);",
};

// For a build of one's own (e.g. for one research group), Google client settings in the environment are
// embedded; they're never stored in the repository, and published installers have none.
// SYNTEX_GOOGLE_* variables set when the app runs, and settings saved in it, take precedence.
const google = {
  clientId: process.env.SYNTEX_GOOGLE_CLIENT_ID ?? '',
  clientSecret: process.env.SYNTEX_GOOGLE_CLIENT_SECRET ?? '',
};

await build({
  entryPoints: { main: 'src/main.ts', server: '../server/src/index.ts' },
  define: { __SYNTEX_GOOGLE_BUILTIN__: JSON.stringify(google) },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // node-pty is a native module: loaded from node_modules at run time, not bundled.
  // bufferutil and utf-8-validate are optional speed-ups of ws that aren't installed.
  external: ['electron', 'node-pty', 'bufferutil', 'utf-8-validate'],
  banner,
  sourcemap: 'linked',
  logLevel: 'warning',
});
// In sandboxed windows the preload script must be CommonJS.
await build({
  entryPoints: { preload: 'src/preload.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'warning',
});
console.log(`desktop/dist ready${google.clientId ? ' (with Google client settings)' : ''}`);
