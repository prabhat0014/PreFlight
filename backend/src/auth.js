import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { HttpError, asyncHandler } from './http.js';
import { findUserById, findUserByAgentToken } from './models.js';

const scryptAsync = promisify(scrypt);

// scrypt parameters (OWASP-recommended combination with a small memory footprint for Fargate).
const N = 16384;
const R = 8;
const P = 5;
const KEY_LEN = 64;

export const TOKEN_PREFIX = 'pf_';
const ISSUER = 'preflight';

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const [scheme, n, r, p, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p)
  });
  return timingSafeEqual(actual, expected);
}

// Verified against when the email is unknown, so sign-in takes the same time either way.
export const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

export const generateAgentToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url');

export const signAccessToken = (userId) =>
  jwt.sign({ sub: userId }, config.jwtSecret, { algorithm: 'HS256', expiresIn: config.jwtTtl, issuer: ISSUER });

// Authenticates `Authorization: Bearer <credential>`.
// The credential is a session JWT, or (when allowAgentToken is set) a PreFlight agent token.
export function requireUser({ allowAgentToken = false } = {}) {
  return asyncHandler(async (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    if (!match) throw new HttpError(401, 'Authentication required');
    const credential = match[1];

    let user;
    if (credential.startsWith(TOKEN_PREFIX)) {
      if (!allowAgentToken) throw new HttpError(401, 'Authentication required');
      user = await findUserByAgentToken(credential);
    } else {
      let claims;
      try {
        claims = jwt.verify(credential, config.jwtSecret, { algorithms: ['HS256'], issuer: ISSUER });
      } catch {
        throw new HttpError(401, 'Invalid or expired session');
      }
      user = await findUserById(claims.sub);
    }
    if (!user) throw new HttpError(401, 'Authentication required');
    req.user = user;
    next();
  });
}
