import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const accessLifetime = 15 * 60;
export const refreshLifetime = 7 * 24 * 60 * 60;

export function getTokenSecrets() {
  const { JWT_ACCESS_SECRET: access, JWT_REFRESH_SECRET: refresh } = process.env;
  if (!access || !refresh || access === refresh || access.length < 32 || refresh.length < 32) {
    throw new Error('Для JWT нужны два разных ключа длиной от 32 символов. Локально их создаёт npm run setup.');
  }
  return { access, refresh };
}

export function issueTokens(userId, sessionId, refreshId) {
  const secrets = getTokenSecrets();
  const options = { algorithm: 'HS256', issuer: 'blog-api', subject: String(userId) };
  return {
    accessToken: jwt.sign({ sid: sessionId }, secrets.access, {
      ...options,
      audience: 'blog-access',
      jwtid: randomUUID(),
      expiresIn: accessLifetime,
    }),
    refreshToken: jwt.sign({ sid: sessionId }, secrets.refresh, {
      ...options,
      audience: 'blog-refresh',
      jwtid: refreshId,
      expiresIn: refreshLifetime,
    }),
  };
}

export function readToken(token, type) {
  if (!token) return null;
  const secret = getTokenSecrets()[type];
  try {
    const claims = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: 'blog-api',
      audience: `blog-${type}`,
    });
    const userId = Number(claims.sub);
    if (!Number.isInteger(userId) || userId < 1 || typeof claims.sid !== 'string') return null;
    if (!Number.isFinite(claims.exp)) return null;
    return { userId, sessionId: claims.sid, refreshId: claims.jti, expiresAt: claims.exp * 1000 };
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) return null;
    throw error;
  }
}
