import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { getTokenSecrets } from './auth/tokens.js';
import { port, prisma } from './config/index.js';
import { attachPostSocket } from './postSocket.js';

export function createBlogServer() {
  getTokenSecrets();
  const app = createApp();
  const server = createServer(app);
  const sockets = attachPostSocket(server);
  app.locals.publishPost = (post) => {
    sockets.publishPost(post).catch((error) => {
      console.error('Ошибка отправки события WebSocket:', error.message);
    });
  };
  return { server, closeSockets: sockets.close };
}

async function start() {
  const { server, closeSockets } = createBlogServer();
  await prisma.$connect();
  server.listen(port, () => {
    console.log(`API запущено: http://localhost:${server.address().port}`);
  });
  server.on('error', async (error) => {
    console.error('Ошибка запуска сервера:', error.message);
    closeSockets();
    await prisma.$disconnect();
    process.exitCode = 1;
  });
  const shutdown = () => {
    closeSockets();
    server.close(async () => {
      await prisma.$disconnect();
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await start();
  } catch (error) {
    console.error('Не удалось запустить API:', error.message);
    await prisma.$disconnect();
    process.exitCode = 1;
  }
}
