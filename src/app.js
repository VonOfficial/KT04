import cookieParser from 'cookie-parser';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { requireAuth } from './middleware/auth.js';
import errorHandler from './middleware/errorHandler.js';
import authRouter from './routes/auth.js';
import postsRouter from './routes/posts.js';
import usersRouter, { adminUsersRouter } from './routes/users.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.locals.publishPost = () => {};

  app.use(helmet());
  app.use('/auth', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.post('/auth/login', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Слишком много попыток входа. Повторите позже' },
  }));
  app.use(express.json({ limit: '10kb' }));
  app.use(express.raw({ limit: '10kb', type: () => true }));
  app.use((req, res, next) => {
    if (Buffer.isBuffer(req.body) && req.body.length > 0) {
      return res.status(415).json({ error: 'Поддерживается Content-Type application/json' });
    }
    next();
  });
  app.use(cookieParser());

  app.get('/', (req, res) => {
    res.json({
      message: 'Blog API',
      auth: '/auth/me',
      users: '/api/users',
      posts: '/api/posts',
      websocket: '/ws/posts',
    });
  });
  app.use('/auth', authRouter);
  app.use('/api/users', requireAuth, usersRouter);
  app.use('/api/posts', requireAuth, postsRouter);
  app.use('/admin/users', requireAuth, adminUsersRouter);
  app.use((req, res) => res.status(404).json({ error: 'Маршрут не найден' }));
  app.use(errorHandler);

  return app;
}
