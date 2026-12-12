// Running from the command line (npm run dev / npm start). The desktop app
// starts the server in its own process with startServer() instead.
import { findTectonic } from './compiler.ts';
import { PROJECTS_DIR, startServer } from './index.ts';

const url = await startServer();
console.log(`SynTeX server: ${url}`);
console.log(`Projects folder: ${PROJECTS_DIR}`);
console.log(findTectonic() ? 'Tectonic found.' : 'WARNING: Tectonic not found; compiling won\'t work.');
