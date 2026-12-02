import rateLimit from 'express-rate-limit';
import { config } from './config.js';

const WINDOW_MS = 15 * 60 * 1000;

const limiter = (limit, message) => rateLimit({
  windowMs: WINDOW_MS,
  limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: message }
});

// Counters are kept per task, so the effective limit is the value times the number of running tasks.
export const authLimiter = limiter(config.authRateLimit, 'Too many attempts. Try again later.');
export const uploadLimiter = limiter(config.uploadRateLimit, 'Too many uploads. Try again later.');
