import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import Joi from 'joi';

export const userFields = {
  email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(254),
  name: Joi.string().trim().min(1).max(100),
};

export const passwordField = Joi.string().min(1).max(72, 'utf8');
export const newPasswordField = passwordField.min(8);
export const roleField = Joi.string().valid(...Object.values(Role));

export const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
};

export function hashPassword(password) {
  return bcrypt.hash(password, 12);
}
