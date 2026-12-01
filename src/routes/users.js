import { Role } from '@prisma/client';
import { Router } from 'express';
import Joi from 'joi';
import { hashPassword, newPasswordField, roleField, userFields, userSelect } from '../auth/users.js';
import { prisma } from '../config/index.js';
import { requireRoles } from '../middleware/auth.js';
import validate, { idSchema, paginationSchema } from '../middleware/validate.js';

const router = Router();
export const adminUsersRouter = Router();
const staffOnly = requireRoles(Role.MODERATOR, Role.ADMIN);
const adminOnly = requireRoles(Role.ADMIN);

const createSchema = Joi.object({
  email: userFields.email.required(),
  name: userFields.name.required(),
  password: newPasswordField.required(),
}).required();
const updateSchema = Joi.object({ ...userFields, password: newPasswordField }).min(1).required();
const roleSchema = Joi.object({ role: roleField.required() }).required();

router.get('/', staffOnly, validate(paginationSchema, 'query'), async (req, res) => {
  const { page, limit } = req.validated.query;
  const [data, total] = await prisma.$transaction([
    prisma.user.findMany({
      select: userSelect,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
    prisma.user.count(),
  ]);
  res.json({ data, meta: { total, page, limit, pages: Math.ceil(total / limit) } });
});

router.get('/:id', staffOnly, validate(idSchema, 'params'), async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.validated.params.id },
    select: {
      ...userSelect,
      posts: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
    },
  });
  if (!user) return res.status(404).json({ error: 'Пользователь не найден' });
  res.json(user);
});

router.post('/', adminOnly, validate(createSchema), async (req, res) => {
  const { password, ...user } = req.validated.body;
  const passwordHash = await hashPassword(password);
  const created = await prisma.user.create({ data: { ...user, passwordHash }, select: userSelect });
  res.location(`/api/users/${created.id}`).status(201).json(created);
});

router.patch('/:id', adminOnly, validate(idSchema, 'params'), validate(updateSchema), async (req, res) => {
  const { password, ...data } = req.validated.body;
  if (password !== undefined) {
    data.passwordHash = await hashPassword(password);
    data.sessions = { deleteMany: {} };
  }
  const user = await prisma.user.update({
    where: { id: req.validated.params.id },
    data,
    select: userSelect,
  });
  res.json(user);
});

router.delete('/:id', adminOnly, validate(idSchema, 'params'), async (req, res) => {
  await prisma.user.delete({ where: { id: req.validated.params.id } });
  res.status(204).end();
});

adminUsersRouter.patch('/:id/role', adminOnly, validate(idSchema, 'params'), validate(roleSchema), async (req, res) => {
  const user = await prisma.user.update({
    where: { id: req.validated.params.id },
    data: req.validated.body,
    select: userSelect,
  });
  res.json(user);
});

export default router;
