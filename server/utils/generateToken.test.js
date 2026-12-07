import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import generateToken from './generateToken.js';

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = 'test-only-jwt-secret';

after(() => {
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

describe('generateToken', () => {
  it('signs the ID and expires after 30 days', () => {
    const token = generateToken('company-123');
    const payload = jwt.verify(token, process.env.JWT_SECRET);

    assert.equal(payload.id, 'company-123');
    assert.equal(payload.exp - payload.iat, 30 * 24 * 60 * 60);
  });
});
