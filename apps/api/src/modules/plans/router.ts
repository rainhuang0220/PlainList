import { Router } from 'express';
import { ZodError } from 'zod';
import { authMiddleware, type AuthRequest } from '../../middleware/auth';
import { applyPlanBatch, createPlan, deletePlan, getPlanImpact, listPlans, listTrashedPlans, restorePlan, stopHabit, updatePlan } from './service';

function respondError(error: unknown, res: any): void {
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'invalid request payload' });
    return;
  }

  const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status: number }).status) : 500;
  if (!Number.isInteger(status) || status < 400 || status >= 500) {
    res.status(500).json({ error: '处理计划失败，请稍后重试。' });
    return;
  }
  res.status(status).json({ error: error instanceof Error ? error.message : 'invalid request' });
}

export const plansRouter = Router();

plansRouter.use(authMiddleware);

plansRouter.get('/', async (req, res) => {
  try {
    res.json(await listPlans((req as AuthRequest).user));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.post('/', async (req, res) => {
  try {
    res.json(await createPlan((req as AuthRequest).user, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.post('/batch', async (req, res) => {
  try {
    res.json(await applyPlanBatch((req as AuthRequest).user, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.patch('/:id', async (req, res) => {
  try {
    res.json(await updatePlan((req as unknown as AuthRequest).user, req.params, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.get('/trash', async (req, res) => {
  try {
    res.json(await listTrashedPlans((req as AuthRequest).user));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.get('/:id/impact', async (req, res) => {
  try {
    res.json(await getPlanImpact((req as unknown as AuthRequest).user, req.params));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.post('/:id/stop', async (req, res) => {
  try {
    res.json(await stopHabit((req as unknown as AuthRequest).user, req.params, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.post('/:id/restore', async (req, res) => {
  try {
    res.json(await restorePlan((req as unknown as AuthRequest).user, req.params, req.body));
  } catch (error) {
    respondError(error, res);
  }
});

plansRouter.delete('/:id', async (req, res) => {
  try {
    await deletePlan((req as unknown as AuthRequest).user, req.params, req.query);
    res.json({ ok: true });
  } catch (error) {
    respondError(error, res);
  }
});
