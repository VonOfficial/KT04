import { WebSocket, WebSocketServer } from 'ws';
import { prisma } from './config/index.js';
import { authenticateBearer } from './middleware/auth.js';

function rejectUpgrade(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachPostSocket(server) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 10 * 1024 });
  const credentials = new WeakMap();

  server.on('upgrade', async (request, socket, head) => {
    const destroySocket = () => socket.destroy();
    socket.on('error', destroySocket);

    if (request.url?.split('?')[0] !== '/ws/posts') {
      return rejectUpgrade(socket, '404 Not Found');
    }

    try {
      const auth = await authenticateBearer(request.headers.authorization);
      if (!auth) return rejectUpgrade(socket, '401 Unauthorized');
      if (socket.destroyed) return;

      socket.removeListener('error', destroySocket);
      sockets.handleUpgrade(request, socket, head, (client) => {
        credentials.set(client, auth.claims);
        client.on('error', () => client.terminate());
      });
    } catch (error) {
      console.error('Ошибка подключения WebSocket:', error.message);
      rejectUpgrade(socket, '500 Internal Server Error');
    }
  });

  async function publishPost({ id, title, authorId }) {
    const clients = [...sockets.clients].filter((client) => client.readyState === WebSocket.OPEN);
    if (clients.length === 0) return;

    const sessions = await prisma.session.findMany({
      where: {
        id: { in: [...new Set(clients.map((client) => credentials.get(client).sessionId))] },
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    const active = new Set(sessions.map((session) => session.id));
    const message = JSON.stringify({ type: 'post.published', post: { id, title, authorId } });
    for (const client of clients) {
      const claims = credentials.get(client);
      if (!active.has(claims.sessionId) || claims.expiresAt <= Date.now()) {
        client.close(1008, 'Access token is no longer valid');
      } else if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  return {
    publishPost,
    close() {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
  };
}
