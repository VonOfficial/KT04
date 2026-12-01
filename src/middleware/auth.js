import { prisma } from '../config/index.js';
import { readToken } from '../auth/tokens.js';
import { userSelect } from '../auth/users.js';

export async function authenticateBearer(authorization) {
  const match = /^Bearer ([^\s]+)$/i.exec(authorization ?? '');
  const claims = readToken(match?.[1], 'access');
  if (!claims) return null;

  const session = await prisma.session.findUnique({
    where: { id: claims.sessionId, userId: claims.userId, expiresAt: { gt: new Date() } },
    select: { user: { select: userSelect } },
  });
  return session && { user: session.user, claims };
}

export async function requireAuth(req, res, next) {
  const auth = await authenticateBearer(req.get('Authorization'));
  if (!auth) {
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'Требуется действующий access token' });
  }
  req.user = auth.user;
  next();
}

export function requireRoles(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Недостаточно прав' });
    }
    next();
  };
}
