import express from 'express';
import helmet from 'helmet';
import { requestLogger } from './logger.js';
import { errorHandler, notFound } from './http.js';
import { authLimiter } from './limits.js';
import healthRoutes from './routes/health.js';
import uploadRoutes from './routes/uploads.js';
import authRoutes from './routes/auth.js';
import scanRoutes from './routes/scans.js';
import reportRoutes from './routes/reports.js';

export function createApp() {
  const app = express();

  // One proxy hop: the Application Load Balancer. Needed for the client IP (rate limits) and the https scheme.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(requestLogger);

  // Report links: GET /r/{reportId}
  app.use(reportRoutes);

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', healthRoutes);

  // Agent uploads parse their own (larger) JSON body.
  app.use('/api/uploads', uploadRoutes);

  app.use('/api', express.json({ limit: '16kb' }));
  app.use('/api/auth', authLimiter);
  app.use('/api', authRoutes);
  app.use('/api', scanRoutes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
