// Running from the command line (npm run dev / npm start). The desktop app
// starts the server in its own process with startServer() instead.
import { findTectonic } from './compiler.ts';
import { PROJECTS_DIR, startServer, stopServer } from './index.ts';

const url = await startServer();
console.log(`SynTeX server: ${url}`);
console.log(`Projects folder: ${PROJECTS_DIR}`);
console.log(findTectonic() ? 'Tectonic found.' : 'WARNING: Tectonic not found; compiling won\'t work.');

// Ctrl+C or a stop request: send what Google Drive doesn't have yet, then quit.
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1); // pressed again: don't wait
    stopping = true;
    console.log('Sending unsent changes to Google Drive…');
    stopServer().finally(() => process.exit(0));
  });
}
