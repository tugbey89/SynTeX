// Electron ana sürecini ve Fastify sunucusunu tek dosyalık ESM paketlerine çevirir.
// Böylece paketlenmiş uygulamada node_modules ya da tsx gerekmez.
import { build } from 'esbuild';

const banner = {
  // Paketlenen CommonJS bağımlılıkları (fastify vb.) require() kullanır.
  js: "import { createRequire as __syntexRequire } from 'node:module'; const require = __syntexRequire(import.meta.url);",
};

await build({
  entryPoints: { main: 'src/main.ts', server: '../server/src/index.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron'],
  banner,
  sourcemap: 'linked',
  logLevel: 'warning',
});
console.log('desktop/dist hazır');
