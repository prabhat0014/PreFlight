import { Router } from 'express';
import { asyncHandler, HttpError } from '../http.js';
import { parseEmail, parsePassword } from '../validate.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, generateAgentToken, signAccessToken, requireUser
} from '../auth.js';
import { createUser, findUserByEmail, replaceAgentToken } from '../models.js';

const router = Router();

const publicUser = (u) => ({ id: u.id, email: u.email, createdAt: u.created_at });

// Creating an account also assigns the agent token.
router.post('/auth/signup', asyncHandler(async (req, res) => {
  const email = parseEmail(req.body?.email);
  const password = parsePassword(req.body?.password);

  const user = await createUser(email, await hashPassword(password), generateAgentToken());
  if (!user) throw new HttpError(409, 'An account with this email already exists');

  res.status(201).json({ accessToken: signAccessToken(user.id), user: publicUser(user) });
}));

router.post('/auth/signin', asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || password.length > 128) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const user = await findUserByEmail(email.trim().toLowerCase());
  const valid = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !valid) throw new HttpError(401, 'Invalid email or password');

  res.json({ accessToken: signAccessToken(user.id), user: publicUser(user) });
}));

// The signed-in user and their agent token (shown on the dashboard).
router.get('/me', requireUser(), (req, res) => {
  const u = req.user;
  res.json({ id: u.id, email: u.email, agentToken: u.agent_token, createdAt: u.created_at });
});

// Replaces the agent token. The old one stops working immediately.
router.post('/me/token/regenerate', requireUser(), asyncHandler(async (req, res) => {
  const agentToken = await replaceAgentToken(req.user.id, generateAgentToken());
  res.json({ agentToken });
}));

export default router;
