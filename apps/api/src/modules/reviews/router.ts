import { Router } from 'express';
import { z, ZodError } from 'zod';
import { authMiddleware, type AuthRequest } from '../../middleware/auth';
import { listReviewEntries, listReviewIndex, listReviews, upsertReview } from './service';
import { attachWeeklyReviewPage, getCurrentWeeklyReviewSnapshot, listClosedWeeklyHistory } from './weeklyReviewSnapshot';

function respondError(error: unknown, res: any): void {
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'invalid request payload' });
    return;
  }

  const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status: number }).status) : 500;
  res.status(status).json({ error: error instanceof Error ? error.message : 'server error' });
}

export const reviewsRouter = Router();

reviewsRouter.use(authMiddleware);

reviewsRouter.get('/', async (req, res) => {
  try {
    const read = req.query.versioned === '1' ? listReviewEntries : listReviews;
    res.set('Cache-Control', 'private, no-store');
    res.json(await read((req as AuthRequest).user, req.query));
  } catch (error) {
    respondError(error, res);
  }
});

// Keep diary search terms out of URLs, browser history and access logs.
reviewsRouter.post('/index', async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json(await listReviewIndex((req as AuthRequest).user, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

reviewsRouter.get('/weekly-summary', async (req, res) => {
  try {
    const user = (req as AuthRequest).user;
    const base = await getCurrentWeeklyReviewSnapshot(user);
    res.json(await attachWeeklyReviewPage(user, base));
  } catch (error) {
    respondError(error, res);
  }
});

reviewsRouter.get('/weekly-history', async (req, res) => {
  try {
    const limit = z.coerce.number().int().min(1).max(52).optional().parse(req.query.limit);
    res.json(await listClosedWeeklyHistory((req as AuthRequest).user, limit));
  } catch (error) {
    respondError(error, res);
  }
});

reviewsRouter.put('/:date', async (req, res) => {
  try {
    res.json(await upsertReview((req as unknown as AuthRequest).user, req.params, req.body));
  } catch (error) {
    respondError(error, res);
  }
});
