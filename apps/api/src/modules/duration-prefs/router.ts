import { Router, type Response } from 'express';
import { ZodError } from 'zod';
import { authMiddleware, type AuthRequest } from '../../middleware/auth';
import { getDurationChartPrefs, upsertDurationChartPrefs } from './service';

function respondError(error: unknown, res: Response): void {
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'invalid request payload' });
    return;
  }

  if (error instanceof Error && 'status' in error && error.status === 409) {
    res.status(409).json({ error: error.message });
    return;
  }
  res.status(500).json({ error: 'server error' });
}

export const durationPrefsRouter = Router();

durationPrefsRouter.use(authMiddleware);

durationPrefsRouter.get('/', async (req, res) => {
  try {
    res.json(await getDurationChartPrefs((req as AuthRequest).user, req.query));
  } catch (error) {
    respondError(error, res);
  }
});

durationPrefsRouter.put('/', async (req, res) => {
  try {
    res.json(await upsertDurationChartPrefs((req as AuthRequest).user, req.query, req.body));
  } catch (error) {
    respondError(error, res);
  }
});
