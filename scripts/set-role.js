import { Role } from '@prisma/client';
import { prisma } from '../src/config/index.js';

const [email, role] = process.argv.slice(2);
if (!email || !Object.values(Role).includes(role)) {
  console.error('Использование: npm run db:role -- email@example.com USER|MODERATOR|ADMIN');
  process.exitCode = 1;
} else {
  try {
    const user = await prisma.user.update({
      where: { email: email.trim().toLowerCase() },
      data: { role },
      select: { email: true, role: true },
    });
    console.log(`${user.email}: ${user.role}`);
  } catch (error) {
    console.error(error.code === 'P2025' ? 'Пользователь не найден. Сначала зарегистрируйте его.' : error.message);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
