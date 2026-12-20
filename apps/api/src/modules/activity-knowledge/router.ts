import { Router, type Response } from 'express';
import { ZodError } from 'zod';
import { authMiddleware, type AuthRequest } from '../../middleware/auth';
import { appendActivityDigest, deleteActivitySource } from './service';
import { generateDailyDigest } from './daily';
import { generateWeeklyIntelligence } from './weekly';
import { getWeekContext } from './context';

export const activityKnowledgeRouter = Router();
activityKnowledgeRouter.use(authMiddleware);
function respond(error: unknown, res: Response) {
  const status = error instanceof ZodError ? 400 : Number((error as { status?: number })?.status ?? 500);
  const message = status >= 500 ? 'activity temporarily unavailable' : status === 404 ? 'activity source not found' : 'invalid request';
  res.status(status).json({ error: message });
}

activityKnowledgeRouter.post('/sources/chatgpt-digest', async (req, res) => { try { res.status(201).json(await appendActivityDigest((req as AuthRequest).user, req.body)); } catch (error) { respond(error, res); } });
activityKnowledgeRouter.delete('/sources/:id', async (req, res) => { try { await deleteActivitySource((req as unknown as AuthRequest).user, req.params); res.status(204).end(); } catch (error) { respond(error, res); } });
activityKnowledgeRouter.post('/daily/generate', async (req, res) => { try { res.json(await generateDailyDigest((req as AuthRequest).user, String(req.body?.dateKey ?? ''))); } catch (error) { respond(error, res); } });
activityKnowledgeRouter.get('/weekly', async (req, res) => {
 try {
  const context = await getWeekContext((req as AuthRequest).user, String(req.query?.weekStart ?? ''));
  res.json({
   status: context.status,
   content: context.intelligence && { ...context.intelligence, suggestedNextFocus: context.intelligence.nextFocus },
  });
 } catch (error) { respond(error, res); }
});
activityKnowledgeRouter.post('/weekly/generate', async (req, res) => { try { res.json(await generateWeeklyIntelligence((req as AuthRequest).user, String(req.body?.weekStart ?? ''))); } catch (error) { respond(error, res); } });
