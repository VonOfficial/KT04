import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcrypt';
import { Router } from 'express';
import Joi from 'joi';
import { refreshLifetime, issueTokens, readToken } from '../auth/tokens.js';
import { hashPassword, newPasswordField, passwordField, userFields, userSelect } from '../auth/users.js';
import { prisma } from '../config/index.js';
import { requireAuth } from '../middleware/auth.js';
import validate from '../middleware/validate.js';

const registerSchema = Joi.object({
  name: userFields.name.required(),
  email: userFields.email.required(),
  password: newPasswordField.required(),
}).required();

const loginSchema = Joi.object({
  email: userFields.email.required(),
  password: passwordField.required(),
}).required();

const router = Router();
const refreshCookie = 'refreshToken';
const dummyHash = '$2b$12$B7.psqlwmTcxdT6wEiLFm.9.fDZwuA8yLieXs38dLKQOZ22iYLSzy';

function cookieOptions(req) {
  return { httpOnly: true, secure: req.app.get('env') === 'production', sameSite: 'strict', path: '/auth' };
}

function sendTokens(req, res, tokens) {
  res.cookie(refreshCookie, tokens.refreshToken, { ...cookieOptions(req), maxAge: refreshLifetime * 1000 });
  res.json({ accessToken: tokens.accessToken });
}

router.post('/register', validate(registerSchema), async (req, res) => {
  const { password, ...user } = req.validated.body;
  const passwordHash = await hashPassword(password);
  const created = await prisma.user.create({ data: { ...user, passwordHash }, select: userSelect });
  res.status(201).json(created);
});

router.post('/login', validate(loginSchema), async (req, res) => {
  const { email, password } = req.validated.body;
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true } });
  const matches = await bcrypt.compare(password, user?.passwordHash ?? dummyHash);
  if (!matches || !user?.passwordHash) {
    return res.status(401).json({ error: 'Неверный email или пароль' });
  }

  const id = randomUUID();
  const refreshId = randomUUID();
  const tokens = issueTokens(user.id, id, refreshId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + refreshLifetime * 1000);
  try {
    await prisma.user.update({
      where: { id: user.id, passwordHash: user.passwordHash },
      data: { sessions: {
        deleteMany: { expiresAt: { lte: now } },
        create: { id, refreshId, expiresAt },
      } },
      select: { id: true },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }
    throw error;
  }
  sendTokens(req, res, tokens);
});

router.post('/refresh', async (req, res) => {
  const claims = readToken(req.cookies[refreshCookie], 'refresh');
  if (!claims?.refreshId) return res.status(401).json({ error: 'Требуется действующий refresh token' });

  const refreshId = randomUUID();
  const tokens = issueTokens(claims.userId, claims.sessionId, refreshId);
  const now = new Date();
  const { count } = await prisma.session.updateMany({
    where: {
      id: claims.sessionId,
      userId: claims.userId,
      refreshId: claims.refreshId,
      expiresAt: { gt: now },
    },
    data: { refreshId, expiresAt: new Date(now.getTime() + refreshLifetime * 1000) },
  });
  if (count === 0) return res.status(401).json({ error: 'Требуется действующий refresh token' });
  sendTokens(req, res, tokens);
});

router.post('/logout', async (req, res) => {
  const claims = readToken(req.cookies[refreshCookie], 'refresh');
  if (claims) {
    await prisma.session.deleteMany({ where: { id: claims.sessionId, userId: claims.userId } });
  }
  res.clearCookie(refreshCookie, cookieOptions(req)).status(204).end();
});

router.get('/me', requireAuth, (req, res) => res.json(req.user));

export default router;
