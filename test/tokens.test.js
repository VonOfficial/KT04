import { beforeAll, test } from '@jest/globals';
import assert from 'node:assert/strict';
import { issueTokens, readToken } from '../src/auth/tokens.js';

beforeAll(() => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-for-tests-only';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-for-tests-only';
});

test('JWT-утилита проверяет тип токена и подпись', () => {
  const issued = issueTokens(1, 'unit-session', 'unit-refresh');
  assert.equal(readToken(issued.accessToken, 'access').userId, 1);
  assert.equal(readToken(issued.refreshToken, 'refresh').refreshId, 'unit-refresh');
  assert.equal(readToken(issued.refreshToken, 'access'), null);
  assert.equal(readToken(`${issued.accessToken}x`, 'access'), null);
});
