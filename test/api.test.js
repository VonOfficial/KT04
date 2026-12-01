import { afterAll, beforeAll, beforeEach, jest, test } from '@jest/globals';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcrypt';
import supertest from 'supertest';
import { WebSocket } from 'ws';
import { issueTokens } from '../src/auth/tokens.js';

const temp = mkdtempSync(join(tmpdir(), 'kt04-'));
const password = 'Test-pass-2026';
let createApp;
let createBlogServer;
let prisma;
let app;
let http;
let tokens;
let passwordHash;
let admin;
let adminToken;

beforeAll(async () => {
  process.env.PORT = '0';
  process.env.DATABASE_URL = `file:${join(temp, 'test.db').replaceAll('\\', '/')}`;
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-for-tests-only';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-for-tests-only';
  writeFileSync(join(temp, 'test.db'), '');
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: new URL('../', import.meta.url), env: process.env, stdio: 'pipe',
  });
  ({ prisma } = await import('../src/config/index.js'));
  ({ createApp } = await import('../src/app.js'));
  ({ createBlogServer } = await import('../src/server.js'));
  passwordHash = await bcrypt.hash(password, 4);
});

beforeEach(async () => {
  await prisma.$transaction([
    prisma.post.deleteMany(),
    prisma.tag.deleteMany(),
    prisma.user.deleteMany(),
  ]);
  app = createApp();
  http = supertest(app);
  tokens = new Map();
  admin = await prisma.user.create({
    data: { name: 'Admin', email: 'admin@example.com', role: 'ADMIN', passwordHash },
  });
  adminToken = await tokenFor(admin.id);
});

afterAll(async () => {
  await prisma?.$disconnect();
  rmSync(temp, { recursive: true, force: true });
});

function request(method, path, data, token = adminToken, client = http) {
  const call = client[method.toLowerCase()](path);
  if (token) call.set('Authorization', `Bearer ${token}`);
  if (data !== undefined) call.send(data);
  return call;
}

async function tokenFor(userId) {
  if (tokens.has(userId)) return tokens.get(userId);

  const id = randomUUID();
  const refreshId = randomUUID();
  await prisma.session.create({ data: {
    id, userId, refreshId, expiresAt: new Date(Date.now() + 3600000),
  } });
  const { accessToken } = issueTokens(userId, id, refreshId);
  tokens.set(userId, accessToken);
  return accessToken;
}

async function user(email = 'von@example.com', role = 'USER') {
  return prisma.user.create({ data: { name: 'Von', email, passwordHash, role } });
}

async function post(authorId, extra = {}) {
  const response = await request('POST', '/api/posts', { title: 'Prisma Guide', ...extra }, await tokenFor(authorId));
  assert.equal(response.status, 201);
  return response.body;
}

test('создание пользователя: статус, нормализация, роль по умолчанию', async () => {
  const response = await request('POST', '/api/users', {
    name: ' Von ', email: 'VON@Example.com', password,
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.email, 'von@example.com');
  assert.equal(response.body.name, 'Von');
  assert.equal(response.body.role, 'USER');
  assert.equal(response.headers.location, `/api/users/${response.body.id}`);
});

test('список пользователей: пагинация и meta', async () => {
  await user();
  const second = await user('second@example.com');
  const response = await request('GET', '/api/users?page=1&limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.body.data[0].id, second.id);
  assert.deepEqual(response.body.meta, { total: 3, page: 1, limit: 1, pages: 3 });
  const page2 = await request('GET', '/api/users?page=2&limit=1');
  assert.equal(page2.body.data.length, 1);
  assert.notEqual(page2.body.data[0].id, second.id);
});

test('пользователь возвращается с постами в порядке createdAt DESC', async () => {
  const author = await user();
  const first = await post(author.id);
  await prisma.post.update({ where: { id: first.id }, data: { createdAt: new Date('2020-01-01') } });
  const second = await post(author.id);
  const response = await request('GET', `/api/users/${author.id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.posts.map((item) => item.id), [second.id, first.id]);
});

test('PATCH пользователя меняет только переданные поля', async () => {
  const author = await user();
  const response = await request('PATCH', `/api/users/${author.id}`, { name: 'New name' });
  assert.equal(response.status, 200);
  assert.equal(response.body.name, 'New name');
  assert.equal(response.body.role, 'USER');
  assert.equal(response.body.email, author.email);
});

test('удаление пользователя без постов возвращает 204', async () => {
  const author = await user();
  const response = await request('DELETE', `/api/users/${author.id}`);
  assert.equal(response.status, 204);
  assert.equal((await request('GET', `/api/users/${author.id}`)).status, 404);
});

test('пользователя с постами нельзя удалить: 409, данные сохранены', async () => {
  const author = await user();
  const created = await post(author.id);
  assert.equal((await request('DELETE', `/api/users/${author.id}`)).status, 409);
  assert.equal((await request('GET', `/api/posts/${created.id}`)).status, 200);
});

test('дубликат email при создании и обновлении возвращает 409', async () => {
  await user();
  assert.equal((await request('POST', '/api/users', { name: 'Other', email: 'VON@example.com', password })).status, 409);
  const second = await user('second@example.com');
  assert.equal((await request('PATCH', `/api/users/${second.id}`, { email: 'von@example.com' })).status, 409);
});

test('валидация пользователя: email, имя, роль, пустой PATCH, лишние поля', async () => {
  for (const body of [
    {}, { name: 'Von', email: 'broken' }, { name: ' ', email: 'v@example.com' },
    { name: 'Von', email: 'v@example.com', password, role: 'ADMIN' },
    { name: 'Von', email: 'v@example.com', password, id: 1 },
  ]) {
    assert.equal((await request('POST', '/api/users', body)).status, 400);
  }
  assert.equal((await request('PATCH', '/api/users/1', {})).status, 400);
});

test('создание поста: значения по умолчанию, автор, теги, GET по id', async () => {
  const author = await user();
  const created = await post(author.id);
  assert.equal(created.published, false);
  assert.equal(created.content, null);
  assert.equal(created.author.id, author.id);
  assert.deepEqual(created.tags, []);
  const response = await request('GET', `/api/posts/${created.id}`);
  assert.equal(response.status, 200);
  assert.equal(response.body.author.email, author.email);
});

test('connectOrCreate создает новые теги и повторно использует существующие', async () => {
  const author = await user();
  const first = await post(author.id, { tags: ['Prisma', 'Node.js', 'Prisma'] });
  const second = await post(author.id, { tags: ['Prisma'] });
  assert.equal(first.tags.length, 2);
  assert.equal(first.tags.find((tag) => tag.name === 'Prisma').id, second.tags[0].id);
  assert.equal(await prisma.tag.count(), 2);
});

test('POST отклоняет подмену автора до создания поста и тегов', async () => {
  const response = await request('POST', '/api/posts', {
    title: 'Invalid author', authorId: 2147483647, tags: ['Rollback'],
  });
  assert.equal(response.status, 400);
  assert.equal(await prisma.post.count(), 0);
  assert.equal(await prisma.tag.count(), 0);
});

test('каждый фильтр и их сочетание, published=false и пагинация', async () => {
  const first = await user();
  const second = await user('second@example.com');
  await post(first.id, { title: 'Prisma Guide', published: false });
  const match = await post(first.id, { title: 'PRISMA Advanced', published: true });
  await post(second.id, { title: 'Prisma Other', published: true });
  await post(first.id, { title: 'Express Guide', published: true });

  const filtered = await request('GET', `/api/posts?search=pRiSmA&published=true&authorId=${first.id}&page=1&limit=1`);
  assert.equal(filtered.status, 200);
  assert.deepEqual(filtered.body.data.map((item) => item.id), [match.id]);
  assert.deepEqual(filtered.body.meta, { total: 1, page: 1, limit: 1, pages: 1 });
  assert.equal((await request('GET', '/api/posts?search=PRISMA')).body.meta.total, 3);
  assert.equal((await request('GET', '/api/posts?published=false')).body.meta.total, 1);
  assert.equal((await request('GET', `/api/posts?authorId=${second.id}`)).body.meta.total, 1);
  const all = await request('GET', '/api/posts?page=2&limit=2');
  assert.equal(all.body.data.length, 2);
  assert.deepEqual(all.body.meta, { total: 4, page: 2, limit: 2, pages: 2 });
});

test('поиск по кириллице без учета регистра применяется до пагинации', async () => {
  const author = await user();
  await post(author.id, { title: 'Первый ПОСТ', published: true });
  await post(author.id, { title: 'Второй пост', published: true });
  await post(author.id, { title: 'Пост в черновиках', published: false });
  const response = await request('GET', '/api/posts?search=пОсТ&published=true&page=2&limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].title, 'Первый ПОСТ');
  assert.deepEqual(response.body.meta, { total: 2, page: 2, limit: 1, pages: 2 });
});

test('символы % и _ в поиске считаются обычным текстом', async () => {
  const author = await user();
  await post(author.id, { title: '100% ready_now' });
  await post(author.id, { title: 'Other post' });
  for (const search of ['%', '_']) {
    const response = await request('GET', `/api/posts?search=${encodeURIComponent(search)}`);
    assert.equal(response.body.meta.total, 1);
    assert.equal(response.body.data[0].title, '100% ready_now');
  }
});

test('пустой результат и страница за пределами списка', async () => {
  const empty = await request('GET', '/api/posts');
  assert.deepEqual(empty.body, { data: [], meta: { total: 0, page: 1, limit: 10, pages: 0 } });
  const author = await user();
  await post(author.id);
  const response = await request('GET', '/api/posts?page=3&limit=1');
  assert.deepEqual(response.body, { data: [], meta: { total: 1, page: 3, limit: 1, pages: 1 } });
});

test('PATCH поста меняет автора, публикацию, контент и набор тегов', async () => {
  const first = await user();
  const second = await user('second@example.com');
  const created = await post(first.id, { tags: ['Old', 'Shared'], content: 'Text' });
  const other = await post(first.id, { tags: ['Shared'] });
  const response = await request('PATCH', `/api/posts/${created.id}`, {
    title: 'Updated', content: null, published: true, authorId: second.id, tags: ['New', 'Shared'],
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.author.id, second.id);
  assert.equal(response.body.content, null);
  assert.equal(response.body.published, true);
  assert.deepEqual(response.body.tags.map((tag) => tag.name), ['New', 'Shared']);
  assert.equal((await request('GET', `/api/posts/${other.id}`)).body.tags[0].name, 'Shared');
});

test('PATCH сохраняет неуказанные поля и очищает теги через []', async () => {
  const author = await user();
  const created = await post(author.id, { published: true, tags: ['Prisma'], content: 'Text' });
  const response = await request('PATCH', `/api/posts/${created.id}`, { title: 'Renamed' });
  assert.equal(response.body.published, true);
  assert.equal(response.body.content, 'Text');
  assert.equal(response.body.tags.length, 1);
  const cleared = await request('PATCH', `/api/posts/${created.id}`, { tags: [] });
  assert.deepEqual(cleared.body.tags, []);
});

test('неудачный PATCH с автором откатывает остальные изменения', async () => {
  const author = await user();
  const created = await post(author.id, { tags: ['Original'] });
  const response = await request('PATCH', `/api/posts/${created.id}`, {
    authorId: 2147483647, title: 'Changed', tags: ['Must rollback'],
  });
  assert.equal(response.status, 404);
  const unchanged = await request('GET', `/api/posts/${created.id}`);
  assert.equal(unchanged.body.title, created.title);
  assert.deepEqual(unchanged.body.tags.map((tag) => tag.name), ['Original']);
  assert.equal(await prisma.tag.count({ where: { name: 'Must rollback' } }), 0);
});

test('удаление поста очищает связи и позволяет удалить автора', async () => {
  const author = await user();
  const created = await post(author.id, { tags: ['Keep'] });
  assert.equal((await request('DELETE', `/api/posts/${created.id}`)).status, 204);
  assert.equal((await request('GET', `/api/posts/${created.id}`)).status, 404);
  assert.equal((await request('DELETE', `/api/users/${author.id}`)).status, 204);
  const tag = await prisma.tag.findUnique({ where: { name: 'Keep' }, include: { posts: true } });
  assert.deepEqual(tag.posts, []);
});

test('валидация поста: обязательные поля, типы, теги, пустой PATCH', async () => {
  for (const body of [
    {}, { title: ' ' }, { title: 'Title', published: 'false' },
    { title: 'Title', tags: [''] }, { title: 'Title', tags: [1] },
    { title: 'Title', unknown: true },
  ]) {
    assert.equal((await request('POST', '/api/posts', body)).status, 400);
  }
  assert.equal((await request('PATCH', '/api/posts/1', {})).status, 400);
});

test('неверные query-параметры и id возвращают 400', async () => {
  for (const path of [
    '/api/posts?page=0', '/api/posts?limit=101', '/api/posts?page=1.5',
    '/api/posts?published=maybe', '/api/posts?authorId=abc', '/api/posts?authorId=-1',
    '/api/posts?page=1&page=2', '/api/posts?unknown=1', '/api/users?limit=0',
    '/api/users/abc', '/api/posts/0', '/api/posts/2147483648',
  ]) {
    assert.equal((await request('GET', path)).status, 400, path);
  }
});

test('несуществующие записи и маршруты возвращают 404', async () => {
  for (const resource of ['users', 'posts']) {
    assert.equal((await request('GET', `/api/${resource}/2147483647`)).status, 404);
    assert.equal((await request('DELETE', `/api/${resource}/2147483647`)).status, 404);
    const body = resource === 'users' ? { name: 'Missing' } : { title: 'Missing' };
    assert.equal((await request('PATCH', `/api/${resource}/2147483647`, body)).status, 404);
  }
  assert.equal((await request('GET', '/api/missing')).status, 404);
});

test('некорректный JSON возвращает 400 в JSON-формате', async () => {
  const response = await http.post('/api/users').type('json').send('{broken');
  assert.equal(response.status, 400);
  assert.deepEqual(response.body, { error: 'Некорректный JSON' });
});

test('регистрация нормализует email, хеширует пароль и выдаёт роль USER', async () => {
  const response = await http.post('/auth/register').send({ name: ' Von ', email: 'VON@Example.com', password });
  assert.equal(response.status, 201);
  assert.equal(response.body.name, 'Von');
  assert.equal(response.body.email, 'von@example.com');
  assert.equal(response.body.role, 'USER');
  assert.equal(response.body.passwordHash, undefined);
  const stored = await prisma.user.findUniqueOrThrow({ where: { id: response.body.id } });
  assert.notEqual(stored.passwordHash, password);
  assert.equal(await bcrypt.compare(password, stored.passwordHash), true);
});

test('повторная регистрация с тем же email возвращает 409', async () => {
  await user('von@example.com');
  await http.post('/auth/register').send({ name: 'Von', email: 'VON@example.com', password }).expect(409);
  await http.post('/auth/register')
    .send({ name: 'Admin?', email: 'new@example.com', password, role: 'ADMIN' })
    .expect(400);
});

// В bcrypt учитываются байты, поэтому 37 кириллических символов превышают лимит 72.
test('регистрация отклоняет пароль длиннее 72 байт', async () => {
  await http.post('/auth/register')
    .send({ name: 'Von', email: 'von@example.com', password: 'я'.repeat(37) })
    .expect(400);
});

test('логин выдаёт access token и refresh token в HttpOnly cookie', async () => {
  const account = await user();
  const response = await http.post('/auth/login').send({ email: account.email, password }).expect(200);
  assert.equal(typeof response.body.accessToken, 'string');
  assert.equal(response.body.refreshToken, undefined);
  assert.match(response.headers['set-cookie'][0], /^refreshToken=.*; Path=\/auth; .*HttpOnly; SameSite=Strict$/);
  await request('GET', '/auth/me', undefined, response.body.accessToken).expect(200, {
    id: account.id, email: account.email, name: account.name, role: account.role,
    createdAt: account.createdAt.toISOString(),
  });
});

test('неверный пароль и неизвестный email возвращают одинаковый 401', async () => {
  const account = await user();
  for (const email of [account.email, 'missing@example.com']) {
    await http.post('/auth/login').send({ email, password: 'wrong-password' })
      .expect(401, { error: 'Неверный email или пароль' });
  }
});

test('защищённые маршруты требуют действующий access token', async () => {
  await http.get('/auth/me').expect(401);
  await http.get('/api/posts').expect(401);
  await http.get('/auth/me').set('Authorization', 'Bearer invalid').expect(401);
  await request('GET', '/api/posts').expect(200);
});

test('refresh меняет cookie, повторное использование старой cookie отклоняется', async () => {
  const account = await user();
  const agent = supertest.agent(app);
  const login = await agent.post('/auth/login').send({ email: account.email, password }).expect(200);
  const oldCookie = login.headers['set-cookie'][0].split(';')[0];
  const refreshed = await agent.post('/auth/refresh').expect(200);
  assert.notEqual(refreshed.body.accessToken, login.body.accessToken);
  assert.notEqual(refreshed.headers['set-cookie'][0].split(';')[0], oldCookie);
  await request('GET', '/auth/me', undefined, refreshed.body.accessToken).expect(200);
  await http.post('/auth/refresh').set('Cookie', oldCookie).expect(401);
  await http.post('/auth/refresh').expect(401);
});

test('одновременные refresh-запросы используют cookie только один раз', async () => {
  const account = await user();
  const login = await http.post('/auth/login').send({ email: account.email, password }).expect(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const responses = await Promise.all([
    http.post('/auth/refresh').set('Cookie', cookie),
    http.post('/auth/refresh').set('Cookie', cookie),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);
});

test('logout очищает cookie и отзывает сессию', async () => {
  const account = await user();
  const agent = supertest.agent(app);
  const login = await agent.post('/auth/login').send({ email: account.email, password }).expect(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const logout = await agent.post('/auth/logout').expect(204);
  assert.match(logout.headers['set-cookie'][0], /^refreshToken=; Path=\/auth; .*HttpOnly; SameSite=Strict$/);
  await http.post('/auth/refresh').set('Cookie', cookie).expect(401);
  await request('GET', '/auth/me', undefined, login.body.accessToken).expect(401);
});

test('USER редактирует свой пост, а попытка изменить чужой возвращает 403', async () => {
  const owner = await user();
  const other = await user('other@example.com');
  const created = await post(owner.id);
  const path = `/api/posts/${created.id}`;
  await request('PATCH', path, { title: 'Other' }, await tokenFor(other.id)).expect(403);
  const result = await request('PATCH', path, { title: 'Owner' }, await tokenFor(owner.id)).expect(200);
  assert.equal(result.body.title, 'Owner');
});

test('чужой USER получает 403 при удалении поста, владелец получает 204', async () => {
  const owner = await user();
  const other = await user('other@example.com');
  const created = await post(owner.id);
  const path = `/api/posts/${created.id}`;
  await request('DELETE', path, undefined, await tokenFor(other.id)).expect(403);
  await request('DELETE', path, undefined, await tokenFor(owner.id)).expect(204);
});

test('MODERATOR редактирует и удаляет чужие посты', async () => {
  const owner = await user();
  const moderator = await user('moderator@example.com', 'MODERATOR');
  const created = await post(owner.id);
  const path = `/api/posts/${created.id}`;
  const token = await tokenFor(moderator.id);
  await request('PATCH', path, { title: 'Moderated' }, token).expect(200);
  await request('DELETE', path, undefined, token).expect(204);
});

test('список пользователей доступен MODERATOR и ADMIN, хеши скрыты в ответах', async () => {
  const owner = await user();
  const moderator = await user('moderator@example.com', 'MODERATOR');
  const ownerToken = await tokenFor(owner.id);
  await request('GET', '/api/users', undefined, ownerToken).expect(403);
  for (const token of [await tokenFor(moderator.id), adminToken]) {
    const response = await request('GET', '/api/users', undefined, token).expect(200);
    assert.ok(response.body.data.every((record) => !('passwordHash' in record)));
  }
  const created = await post(owner.id);
  assert.equal(created.author.passwordHash, undefined);
});

test('смена роли доступна только ADMIN и сразу влияет на права', async () => {
  const account = await user();
  const moderator = await user('moderator@example.com', 'MODERATOR');
  const path = `/admin/users/${account.id}/role`;
  const token = await tokenFor(account.id);
  await request('PATCH', path, { role: 'ADMIN' }, token).expect(403);
  await request('PATCH', path, { role: 'ADMIN' }, await tokenFor(moderator.id)).expect(403);
  await request('PATCH', `/api/users/${account.id}`, { role: 'ADMIN' }).expect(400);
  await request('PATCH', path, { role: 'MODERATOR' }).expect(200);
  await request('GET', '/api/users', undefined, token).expect(200);
  await request('PATCH', path, { role: 'USER' }).expect(200);
  await request('GET', '/api/users', undefined, token).expect(403);
});

test('старому аккаунту можно назначить пароль и затем войти', async () => {
  const account = await prisma.user.create({ data: { name: 'Legacy', email: 'legacy@example.com' } });
  await http.post('/auth/login').send({ email: account.email, password }).expect(401);
  await request('PATCH', `/api/users/${account.id}`, { password }).expect(200);
  await http.post('/auth/login').send({ email: account.email, password }).expect(200);
});

test('Helmet добавляет заголовки, JSON больше 10 КБ возвращает 413', async () => {
  await http.get('/').expect('X-Frame-Options', 'SAMEORIGIN').expect('X-Content-Type-Options', 'nosniff');
  await http.post('/auth/register').send({ name: 'x'.repeat(10 * 1024) }).expect(413);
  await http.post('/auth/logout').type('text').send('x'.repeat(10 * 1024 + 1)).expect(413);
  await http.post('/auth/register').type('text').send('ignored body').expect(415);
});

test('11-й запрос на логин за 15 минут возвращает 429', async () => {
  for (let i = 0; i < 10; i += 1) {
    await http.post('/auth/login').send({}).expect(400);
  }
  await http.post('/auth/login').send({}).expect(429).expect('Retry-After', /^89[0-9]$|^900$/);
});

test('production скрывает ошибку и стек от клиента', async () => {
  app.set('env', 'production');
  const lookup = jest.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('Internal details'));
  const logging = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await http.post('/auth/login').send({ email: 'von@example.com', password })
      .expect(500, { error: 'Внутренняя ошибка сервера' });
  } finally {
    lookup.mockRestore();
    logging.mockRestore();
  }
});

test('WebSocket требует access token и сообщает о публикации поста', async () => {
  const { server, closeSockets } = createBlogServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = supertest(server);
  const url = `ws://127.0.0.1:${server.address().port}/ws/posts`;
  let socket;
  try {
    const denied = new WebSocket(url);
    const [error] = await once(denied, 'error');
    assert.match(error.message, /401/);

    socket = new WebSocket(url, { headers: { Authorization: `Bearer ${adminToken}` } });
    await once(socket, 'open');
    const events = [];
    socket.on('message', (message) => events.push(JSON.parse(message)));

    const draft = await request('POST', '/api/posts', { title: 'Draft' }, adminToken, client).expect(201);
    const path = `/api/posts/${draft.body.id}`;
    const first = once(socket, 'message', { signal: AbortSignal.timeout(2000) });
    await request('PATCH', path, { published: true }, adminToken, client).expect(200);
    await first;
    await request('PATCH', path, { title: 'Edited' }, adminToken, client).expect(200);

    const second = once(socket, 'message', { signal: AbortSignal.timeout(2000) });
    const direct = await request('POST', '/api/posts', { title: 'Published', published: true }, adminToken, client).expect(201);
    await second;
    assert.deepEqual(events, [
      { type: 'post.published', post: { id: draft.body.id, title: 'Draft', authorId: admin.id } },
      { type: 'post.published', post: { id: direct.body.id, title: 'Published', authorId: admin.id } },
    ]);
  } finally {
    socket?.terminate();
    closeSockets();
    await new Promise((resolve) => server.close(resolve));
  }
});
