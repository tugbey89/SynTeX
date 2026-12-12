// Komut satırından çalıştırma (npm run dev / npm start). Masaüstü uygulaması
// sunucuyu doğrudan startServer() ile kendi sürecinde başlatır.
import { findTectonic } from './compiler.ts';
import { PROJECTS_DIR, startServer } from './index.ts';

const url = await startServer();
console.log(`SynTeX sunucusu: ${url}`);
console.log(`Projeler klasörü: ${PROJECTS_DIR}`);
console.log(findTectonic() ? 'Tectonic bulundu.' : 'UYARI: Tectonic bulunamadı, derleme çalışmayacak.');
