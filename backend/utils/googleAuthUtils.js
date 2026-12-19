import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_GOOGLE_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);
const MAX_CLOCK_SKEW_SECONDS = 300;

let cachedJwks = null;
let cachedJwksExpiresAt = 0;

/**
 * Error thrown when a Google ID token fails validation or signature checks.
 */
export class GoogleTokenVerificationError extends Error {
  constructor(message, statusCode = 401) {
    super(message);
    this.name = 'GoogleTokenVerificationError';
    this.statusCode = statusCode;
  }
}

function parseMaxAgeMs(cacheControlHeader) {
  if (!cacheControlHeader || typeof cacheControlHeader !== 'string') {
    return 60 * 60 * 1000;
  }
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return 60 * 60 * 1000;
  const seconds = parseInt(match[1], 10);
  if (!Number.isFinite(seconds) || seconds <= 0) return 60 * 60 * 1000;
  return seconds * 1000;
}

async function defaultFetchJwks() {
  const response = await fetch(GOOGLE_JWKS_URL);
  if (!response.ok) {
    throw new GoogleTokenVerificationError(
      'Unable to verify Google credentials right now.',
      503
    );
  }
  const body = await response.json();
  const maxAgeMs = parseMaxAgeMs(response.headers.get('cache-control'));
  return {
    keys: Array.isArray(body?.keys) ? body.keys : [],
    maxAgeMs,
  };
}

async function getGoogleSigningKey(kid, { fetchJwks = defaultFetchJwks, forceRefresh = false } = {}) {
  const now = Date.now();
  if (forceRefresh || !cachedJwks || now >= cachedJwksExpiresAt) {
    const result = await fetchJwks();
    cachedJwks = Array.isArray(result?.keys) ? result.keys : [];
    cachedJwksExpiresAt = now + (result?.maxAgeMs || 60 * 60 * 1000);
  }

  let jwk = cachedJwks.find((k) => k?.kid === kid && k?.kty === 'RSA');

  // If kid is missing from a still-fresh cache, refresh once to handle key rotation.
  if (!jwk && !forceRefresh) {
    const refreshed = await fetchJwks();
    cachedJwks = Array.isArray(refreshed?.keys) ? refreshed.keys : [];
    cachedJwksExpiresAt = Date.now() + (refreshed?.maxAgeMs || 60 * 60 * 1000);
    jwk = cachedJwks.find((k) => k?.kid === kid && k?.kty === 'RSA');
  }

  if (!jwk) {
    throw new GoogleTokenVerificationError('Invalid Google ID token.');
  }

  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

/**
 * Verifies a Google ID token's RS256 signature, issuer, audience, expiry,
 * and `email_verified === true` claim using Google's public JWKS.
 */
export async function verifyGoogleIdToken(
  idToken,
  { expectedAudience, fetchJwks = defaultFetchJwks, bypassCache = false } = {}
) {
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new GoogleTokenVerificationError('Google ID token is required.', 400);
  }

  if (!expectedAudience || typeof expectedAudience !== 'string') {
    throw new GoogleTokenVerificationError('Google authentication is not configured.', 500);
  }

  const decoded = jwt.decode(idToken.trim(), { complete: true });
  if (!decoded || typeof decoded !== 'object' || !decoded.header || !decoded.payload) {
    throw new GoogleTokenVerificationError('Invalid Google ID token.');
  }

  const { alg, kid } = decoded.header;
  if (alg !== 'RS256' || typeof kid !== 'string' || !kid) {
    throw new GoogleTokenVerificationError('Invalid Google ID token.');
  }

  const publicKey = await getGoogleSigningKey(kid, {
    fetchJwks,
    forceRefresh: bypassCache,
  });

  let verifiedPayload;
  try {
    verifiedPayload = jwt.verify(idToken.trim(), publicKey, {
      algorithms: ['RS256'],
      audience: expectedAudience,
      issuer: Array.from(VALID_GOOGLE_ISSUERS),
    });
  } catch (err) {
    if (err?.name === 'TokenExpiredError') {
      throw new GoogleTokenVerificationError('Google ID token has expired.');
    }
    throw new GoogleTokenVerificationError('Invalid Google ID token.');
  }

  if (
    !verifiedPayload ||
    typeof verifiedPayload !== 'object' ||
    typeof verifiedPayload.sub !== 'string' ||
    !verifiedPayload.sub ||
    typeof verifiedPayload.email !== 'string' ||
    !verifiedPayload.email
  ) {
    throw new GoogleTokenVerificationError('Invalid Google ID token claims.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    typeof verifiedPayload.exp !== 'number' ||
    !Number.isFinite(verifiedPayload.exp) ||
    verifiedPayload.exp <= nowSeconds
  ) {
    throw new GoogleTokenVerificationError('Google ID token has expired or is missing expiration.');
  }

  if (
    typeof verifiedPayload.iat !== 'number' ||
    !Number.isFinite(verifiedPayload.iat) ||
    verifiedPayload.iat <= 0 ||
    verifiedPayload.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS ||
    verifiedPayload.iat > verifiedPayload.exp
  ) {
    throw new GoogleTokenVerificationError('Invalid Google ID token issue time.');
  }

  if (Array.isArray(verifiedPayload.aud) && verifiedPayload.aud.length > 1) {
    if (
      typeof verifiedPayload.azp !== 'string' ||
      !verifiedPayload.azp ||
      verifiedPayload.azp !== expectedAudience
    ) {
      throw new GoogleTokenVerificationError('Invalid Google ID token authorized party.');
    }
  }

  if (verifiedPayload.email_verified !== true) {
    throw new GoogleTokenVerificationError('Google email address is not verified.');
  }

  return {
    googleId: verifiedPayload.sub,
    email: verifiedPayload.email,
    name: typeof verifiedPayload.name === 'string' ? verifiedPayload.name : undefined,
    picture: typeof verifiedPayload.picture === 'string' ? verifiedPayload.picture : undefined,
  };
}
