import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

import {
  verifyGoogleIdToken,
  GoogleTokenVerificationError,
} from '../utils/googleAuthUtils.js';
import { createGoogleMobileAuthHandler } from '../controllers/authController.js';
import authRoutes from '../routes/authRoutes.js';
import { inMemoryDB } from '../config/inMemoryStore.js';

const TEST_CLIENT_ID = 'test-web-client-id.apps.googleusercontent.com';
const TEST_JWT_SECRET = 'test_habitforge_jwt_secret_12345';

const { privateKey: primaryPrivateKey, publicKey: primaryPublicKey } =
  crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const primaryJwk = {
  ...primaryPublicKey.export({ format: 'jwk' }),
  kid: 'test-kid-1',
  alg: 'RS256',
  use: 'sig',
};

const { privateKey: secondaryPrivateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});

function createSignedIdToken(
  payloadOverrides = {},
  {
    privateKey = primaryPrivateKey,
    kid = 'test-kid-1',
    algorithm = 'RS256',
    expiresIn = '1h',
    omitExp = false,
    noTimestamp = false,
  } = {},
) {
  const payload = {
    sub: 'google-sub-123',
    email: 'user@example.com',
    email_verified: true,
    name: 'Test User',
    picture: 'https://example.com/avatar.png',
    aud: TEST_CLIENT_ID,
    iss: 'https://accounts.google.com',
    ...payloadOverrides,
  };

  const signOptions = {
    algorithm,
    header: { kid, alg: algorithm },
    ...(omitExp ? {} : { expiresIn }),
    ...(noTimestamp ? { noTimestamp: true } : {}),
  };

  if (algorithm === 'HS256') {
    return jwt.sign(payload, 'hs256-secret', signOptions);
  }

  return jwt.sign(payload, privateKey, signOptions);
}

function mockFetchJwks() {
  return Promise.resolve({
    keys: [primaryJwk],
    maxAgeMs: 60_000,
  });
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
  return res;
}

function resetInMemoryStore() {
  inMemoryDB.users.length = 0;
  if (Array.isArray(inMemoryDB.notifications)) {
    inMemoryDB.notifications.length = 0;
  }
}

test('authRoutes registers POST /google/mobile', () => {
  const routeLayer = authRoutes.stack.find(
    (layer) => layer.route && layer.route.path === '/google/mobile',
  );
  assert.ok(routeLayer, 'POST /google/mobile route should be registered');
  assert.equal(routeLayer.route.methods.post, true);
});

test('verifyGoogleIdToken accepts a valid RS256 Google ID token', async () => {
  const idToken = createSignedIdToken();
  const claims = await verifyGoogleIdToken(idToken, {
    expectedAudience: TEST_CLIENT_ID,
    fetchJwks: mockFetchJwks,
    bypassCache: true,
  });

  assert.equal(claims.googleId, 'google-sub-123');
  assert.equal(claims.email, 'user@example.com');
  assert.equal(claims.name, 'Test User');
  assert.equal(claims.picture, 'https://example.com/avatar.png');
});

test('verifyGoogleIdToken rejects token signed by an unknown key', async () => {
  const idToken = createSignedIdToken(
    {},
    { privateKey: secondaryPrivateKey, kid: 'test-kid-1' },
  );

  await assert.rejects(
    () =>
      verifyGoogleIdToken(idToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects token with incorrect audience', async () => {
  const idToken = createSignedIdToken({ aud: 'wrong-client-id.apps.googleusercontent.com' });

  await assert.rejects(
    () =>
      verifyGoogleIdToken(idToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects expired token', async () => {
  const idToken = createSignedIdToken({}, { expiresIn: '-10s' });

  await assert.rejects(
    () =>
      verifyGoogleIdToken(idToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects unverified email', async () => {
  const idToken = createSignedIdToken({ email_verified: false });

  await assert.rejects(
    () =>
      verifyGoogleIdToken(idToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects malformed or non-RS256 token', async () => {
  const hs256Token = createSignedIdToken({}, { algorithm: 'HS256' });

  await assert.rejects(
    () =>
      verifyGoogleIdToken('not-a-jwt', {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );

  await assert.rejects(
    () =>
      verifyGoogleIdToken(hs256Token, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('googleMobileAuth returns 400 when idToken is missing', async () => {
  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const handler = createGoogleMobileAuthHandler({
      verifyToken: async () => {
        throw new Error('should not verify when idToken is missing');
      },
    });
    const req = { body: {} };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.ok(res.body?.message);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
  }
});

test('googleMobileAuth creates a new user for a valid Google ID token', async () => {
  resetInMemoryStore();
  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const idToken = createSignedIdToken({
      sub: 'google-new-1',
      email: 'newgoogle@example.com',
      name: 'New Google User',
    });
    const handler = createGoogleMobileAuthHandler({
      verifyToken: (token, opts) =>
        verifyGoogleIdToken(token, {
          ...opts,
          fetchJwks: mockFetchJwks,
          bypassCache: true,
        }),
    });
    const req = { body: { idToken } };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body?.token);
    const decoded = jwt.verify(res.body.token, TEST_JWT_SECRET);
    assert.ok(decoded.id);
    assert.equal(res.body.user.email, 'newgoogle@example.com');
    assert.equal(res.body.user.name, 'New Google User');
    assert.equal(res.body.user.isPremium, false);
    assert.equal(inMemoryDB.users.length, 1);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
    resetInMemoryStore();
  }
});

test('googleMobileAuth authenticates an existing Google-linked user', async () => {
  resetInMemoryStore();
  inMemoryDB.users.push({
    _id: 'user-existing-google',
    name: 'Existing Google',
    email: 'existing@example.com',
    googleId: 'google-existing-1',
    role: 'user',
    status: 'active',
    xp: 250,
    level: 3,
    isPremium: false,
    badges: [],
    timezone: 'UTC',
    theme: 'dark',
    notificationPreferences: {},
  });

  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const idToken = createSignedIdToken({
      sub: 'google-existing-1',
      email: 'existing@example.com',
    });
    const handler = createGoogleMobileAuthHandler({
      verifyToken: (token, opts) =>
        verifyGoogleIdToken(token, {
          ...opts,
          fetchJwks: mockFetchJwks,
          bypassCache: true,
        }),
    });
    const req = { body: { idToken } };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body?.token);
    assert.equal(res.body.user.id, 'user-existing-google');
    assert.equal(res.body.user.xp, 250);
    assert.equal(inMemoryDB.users.length, 1);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
    resetInMemoryStore();
  }
});

test('googleMobileAuth links an existing local account by verified email', async () => {
  resetInMemoryStore();
  inMemoryDB.users.push({
    _id: 'user-local-1',
    name: 'Local User',
    email: 'local@example.com',
    password: 'hashed-password',
    role: 'user',
    status: 'active',
    xp: 120,
    level: 2,
    isPremium: false,
    badges: [],
    timezone: 'UTC',
    theme: 'dark',
    notificationPreferences: {},
  });

  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const idToken = createSignedIdToken({
      sub: 'google-linked-sub',
      email: 'local@example.com',
    });
    const handler = createGoogleMobileAuthHandler({
      verifyToken: (token, opts) =>
        verifyGoogleIdToken(token, {
          ...opts,
          fetchJwks: mockFetchJwks,
          bypassCache: true,
        }),
    });
    const req = { body: { idToken } };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.body?.token);
    assert.equal(res.body.user.id, 'user-local-1');
    assert.equal(inMemoryDB.users[0].googleId, 'google-linked-sub');
    assert.equal(inMemoryDB.users.length, 1);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
    resetInMemoryStore();
  }
});

test('googleMobileAuth returns 403 for a blocked user', async () => {
  resetInMemoryStore();
  inMemoryDB.users.push({
    _id: 'user-blocked-1',
    name: 'Blocked User',
    email: 'blocked@example.com',
    googleId: 'google-blocked-1',
    role: 'user',
    status: 'blocked',
    xp: 0,
    level: 1,
    isPremium: false,
    badges: [],
    timezone: 'UTC',
    theme: 'dark',
    notificationPreferences: {},
  });

  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const idToken = createSignedIdToken({
      sub: 'google-blocked-1',
      email: 'blocked@example.com',
    });
    const handler = createGoogleMobileAuthHandler({
      verifyToken: (token, opts) =>
        verifyGoogleIdToken(token, {
          ...opts,
          fetchJwks: mockFetchJwks,
          bypassCache: true,
        }),
    });
    const req = { body: { idToken } };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body?.token, undefined);
    assert.ok(res.body?.message);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
    resetInMemoryStore();
  }
});

test('googleMobileAuth rejects linking when email is already linked to a different Google ID', async () => {
  resetInMemoryStore();
  inMemoryDB.users.push({
    _id: 'user-other-google',
    name: 'Original Google Owner',
    email: 'shared@example.com',
    googleId: 'google-original-owner',
    role: 'user',
    status: 'active',
    xp: 300,
    level: 4,
    isPremium: false,
    badges: [],
    timezone: 'UTC',
    theme: 'dark',
    notificationPreferences: {},
  });

  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.GOOGLE_CLIENT_ID = TEST_CLIENT_ID;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  try {
    const idToken = createSignedIdToken({
      sub: 'google-different-attacker',
      email: 'shared@example.com',
    });
    const handler = createGoogleMobileAuthHandler({
      verifyToken: (token, opts) =>
        verifyGoogleIdToken(token, {
          ...opts,
          fetchJwks: mockFetchJwks,
          bypassCache: true,
        }),
    });
    const req = { body: { idToken } };
    const res = createMockRes();

    await handler(req, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body?.token, undefined);
    assert.equal(inMemoryDB.users[0].googleId, 'google-original-owner');
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevClientId;
    process.env.JWT_SECRET = prevJwtSecret;
    resetInMemoryStore();
  }
});

test('verifyGoogleIdToken rejects token missing exp claim', async () => {
  const idToken = createSignedIdToken({}, { omitExp: true });

  await assert.rejects(
    () =>
      verifyGoogleIdToken(idToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects token with invalid or missing iat claim', async () => {
  const missingIatToken = createSignedIdToken({}, { noTimestamp: true });
  await assert.rejects(
    () =>
      verifyGoogleIdToken(missingIatToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );

  const invalidIatToken = createSignedIdToken(
    { iat: 0 },
    { noTimestamp: true },
  );
  await assert.rejects(
    () =>
      verifyGoogleIdToken(invalidIatToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken rejects future-issued token', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const futureToken = createSignedIdToken(
    { iat: nowSeconds + 600, exp: nowSeconds + 4200 },
    { omitExp: true, noTimestamp: true },
  );

  await assert.rejects(
    () =>
      verifyGoogleIdToken(futureToken, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );
});

test('verifyGoogleIdToken validates azp when audience has multiple values', async () => {
  const multiAudMissingAzp = createSignedIdToken({
    aud: [TEST_CLIENT_ID, 'other-client.apps.googleusercontent.com'],
  });
  await assert.rejects(
    () =>
      verifyGoogleIdToken(multiAudMissingAzp, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );

  const multiAudInvalidAzp = createSignedIdToken({
    aud: [TEST_CLIENT_ID, 'other-client.apps.googleusercontent.com'],
    azp: 'other-client.apps.googleusercontent.com',
  });
  await assert.rejects(
    () =>
      verifyGoogleIdToken(multiAudInvalidAzp, {
        expectedAudience: TEST_CLIENT_ID,
        fetchJwks: mockFetchJwks,
        bypassCache: true,
      }),
    (err) => err instanceof GoogleTokenVerificationError && err.statusCode === 401,
  );

  const multiAudValidAzp = createSignedIdToken({
    aud: [TEST_CLIENT_ID, 'other-client.apps.googleusercontent.com'],
    azp: TEST_CLIENT_ID,
  });
  const claims = await verifyGoogleIdToken(multiAudValidAzp, {
    expectedAudience: TEST_CLIENT_ID,
    fetchJwks: mockFetchJwks,
    bypassCache: true,
  });
  assert.equal(claims.googleId, 'google-sub-123');
});

