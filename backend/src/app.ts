import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import passport from 'passport';
import { Strategy as JwtStrategy, ExtractJwt } from 'passport-jwt';
import expressWinston from 'express-winston';
import logger from './utils/logger';
import authRouter from './routes/auth';
import projectsRouter from './routes/projects';
import roomsRouter from './routes/rooms';
import aiRouter from './routes/ai';
import metricsRouter from './routes/metrics';
import retroRouter from './routes/retro';
import analysisRouter from './routes/analysis';
import requestLogger from './middleware/requestLogger';
import { User } from './db/schema';
import type { JwtPayload } from './types/auth';
import './types/auth'; // register Express.User augmentation

const authRateLimit: import('express').RequestHandler =
  process.env.NODE_ENV === 'production'
    ? rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 20,
        // Password guessing and reset codes are POSTs; GETs (/me on every
        // server-rendered page, /providers, the Microsoft redirects) stay unlimited.
        skip: (req) => req.method === 'GET',
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many requests, please try again later.' },
      })
    : (_req, _res, next) => next();

export function createApp(): Application {
  const app = express();

  // Trust the nginx reverse-proxy so req.protocol reflects X-Forwarded-Proto.
  // This is required for secure cookies to work correctly:
  // - HTTP (local/Docker without HTTPS) → secure: false
  // - HTTPS (ngrok / production TLS)    → secure: true
  app.set('trust proxy', 1);

  app.use(
    expressWinston.logger({
      winstonInstance: logger,
      meta: true,
      msg: 'HTTP {{req.method}} {{req.url}} {{res.statusCode}}',
      expressFormat: false,
      colorize: false,
      ignoredRoutes: ['/api/health'],
      headerBlacklist: ['authorization', 'cookie'],
    }),
  );

  app.use(helmet());

  const frontendUrls = (process.env.FRONTEND_URL ?? 'http://localhost:3000')
    .split(',').map(s => s.trim()).filter(Boolean);
  app.use(cors({
    origin: frontendUrls.length === 1 ? frontendUrls[0] : frontendUrls,
    credentials: true,
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());

  // ── JWT Strategy ────────────────────────────────────────────────────────────
  const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-jwt-secret-change-me';

  const cookieExtractor = (req: Request): string | null => req?.cookies?.token ?? null;

  passport.use(
    new JwtStrategy(
      {
        jwtFromRequest: cookieExtractor,
        secretOrKey: JWT_SECRET,
      },
      async (payload: JwtPayload, done) => {
        try {
          const user = await User.findByPk(payload.id);
          if (!user) return done(null, false);
          const u = user.get({ plain: true });
          // A password account merged into another one has no session any more
          if (u.merged_into) return done(null, false);
          return done(null, {
            id: u.id,
            displayName: u.display_name,
            email: u.email,
            authProvider: u.entra_oid ? 'microsoft' : 'password',
          });
        } catch (err) {
          return done(err, false);
        }
      },
    ),
  );

  app.use(passport.initialize());

  // Soft JWT check — populates req.user if token is valid, continues if not.
  // This allows guest-accessible routes to work without requiring authentication.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    passport.authenticate(
      'jwt',
      { session: false },
      (_err: unknown, user: Express.User | false) => {
        if (user) req.user = user;
        next();
      },
    )(req, _res, next);
  });

  app.use(requestLogger);

  app.use('/api/auth', authRateLimit, authRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/rooms', roomsRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/metrics', metricsRouter);
  app.use('/api/retro', retroRouter);
  app.use('/api/analysis', analysisRouter);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  return app;
}
