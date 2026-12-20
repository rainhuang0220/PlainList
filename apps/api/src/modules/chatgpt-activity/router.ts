import { Router, type Response } from 'express';
import { ZodError } from 'zod';
import { authMiddleware, type AuthRequest } from '../../middleware/auth';
import { listSourceDays, excludeSourceDay } from './sources';
import { refreshExcludedDay, getChatgptActivityConnection, listChatgptDailyJournals, reconcileChatgptActivity, recomposeHistoricalDailyJournals, reportChatgptActivityProgress } from './service';

export const chatgptActivityRouter = Router();
chatgptActivityRouter.use(authMiddleware);

function respond(error: unknown, res: Response) {
  const status = error instanceof ZodError ? 400 : Number((error as { status?: number })?.status ?? 500);
  const message = status >= 500 ? 'activity temporarily unavailable' : status === 404 ? 'activity source not found' : 'invalid request';
  res.status(status).json({ error: message });
}

chatgptActivityRouter.get('/sources', async (req, res) => {
  try { res.json(await listSourceDays((req as AuthRequest).user, req.query.date)); }
  catch (error) { respond(error, res); }
});
chatgptActivityRouter.delete('/sources/:id/days/:date', async (req, res) => {
  try {
    const user = (req as unknown as AuthRequest).user;
    const date = await excludeSourceDay(user, req.params);
    // The durable queue retries failed composition even if this request ends here.
    await refreshExcludedDay(user, date).catch(() => undefined);
    res.status(204).end();
  } catch (error) { respond(error, res); }
});
chatgptActivityRouter.get('/journals', async (req, res) => {
  try { res.json(await listChatgptDailyJournals((req as AuthRequest).user, String(req.query.from ?? ''), String(req.query.to ?? ''))); }
  catch (error) { respond(error, res); }
});
chatgptActivityRouter.get('/connection', async (req, res) => {
  try { res.json(await getChatgptActivityConnection((req as AuthRequest).user)); }
  catch (error) { respond(error, res); }
});
chatgptActivityRouter.post('/connection', async (req, res) => {
  try { res.json(await reportChatgptActivityProgress((req as AuthRequest).user, req.body)); }
  catch (error) { respond(error, res); }
});
chatgptActivityRouter.post('/reconcile', async (req, res) => {
  try { res.json(await reconcileChatgptActivity((req as AuthRequest).user, req.body)); }
  catch (error) { respond(error, res); }
});
chatgptActivityRouter.post('/recompose-daily', async (req, res) => {
  try {
    const user = (req as AuthRequest).user;
    if (!user.isAdmin) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    res.json(await recomposeHistoricalDailyJournals(user, { tryModel: true }));
  } catch (error) { respond(error, res); }
});
