import type { AuthenticatedUser, AppendActivityDigestInput } from '@plainlist/shared';
import { appendActivityDigestSchema, canonicalHash } from '@plainlist/shared';
import { stringArray } from './content';
import { withTransaction } from '../../db/transaction';
import { readSourceDates, replaceSourceDates } from './sourceDates';

interface SourceRow { id: number; content_hash: string; status: string; schema_version: string; excluded_dates?: unknown; }
export interface DigestIngestResult { sourceId: number; factCount: number; created: boolean; affectedDates: string[]; }

function serviceError(status: number, message: string): Error & { status: number } { return Object.assign(new Error(message), { status }); }

function mysqlDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace('T', ' ').replace('Z', '').slice(0, 23);
}

function factCandidates(input: AppendActivityDigestInput): Array<{ key: string; dateKey: string; category: string; title: string; summary: string; output: 'produced' | 'partial' | 'not_applicable' | 'unknown'; exploration: 'explored' | 'not_applicable' | 'unknown' }> {
  if (input.localFacts?.length) return input.localFacts.map((fact, index) => ({ key: `local:${index}`, dateKey: fact.dateKey, category: fact.category, title: fact.title, summary: fact.title, output: fact.completed ? 'produced' : 'partial', exploration: fact.category === 'research' || fact.category === 'learning' ? 'explored' : 'not_applicable' }));
  const entries: Array<{ category: string; values: string[]; output: 'produced' | 'partial' | 'not_applicable' | 'unknown'; exploration: 'explored' | 'not_applicable' | 'unknown' }> = [
    { category: 'activity', values: input.activities, output: 'not_applicable', exploration: 'unknown' },
    { category: 'output', values: input.outputs, output: 'produced', exploration: 'not_applicable' },
    { category: 'learning', values: input.learnings, output: 'not_applicable', exploration: 'explored' },
    { category: 'decision', values: input.decisions, output: 'partial', exploration: 'not_applicable' },
    { category: 'unresolved', values: input.unresolved, output: 'unknown', exploration: 'unknown' },
  ];
  const candidates = entries.flatMap((entry) => entry.values.map((value, index) => ({
    key: `${entry.category}:${index}`, dateKey: input.dateKey, category: entry.category, title: value.slice(0, 240), summary: value.slice(0, 600), output: entry.output, exploration: entry.exploration,
  })));
  return candidates.length ? candidates : [{ key: 'summary:0', dateKey: input.dateKey, category: 'summary', title: input.summary.slice(0, 240), summary: input.summary.slice(0, 600), output: 'unknown', exploration: 'unknown' }];
}

export async function appendActivityDigest(user: AuthenticatedUser, payload: unknown): Promise<DigestIngestResult> {
  const input = appendActivityDigestSchema.parse(payload);
  const sourceType = input.sourceType ?? 'chatgpt-explicit-digest';
  const contentHash = canonicalHash(input);
  const write = () => withTransaction(async db => {
    const [existingRows] = await db.query(
      `SELECT id, content_hash, schema_version, status, excluded_dates FROM activity_sources WHERE user_id = ? AND source_type = ? AND idempotency_key = ? LIMIT 1 FOR UPDATE`,
      [user.id, sourceType, input.idempotencyKey],
    );
    const existing = Array.isArray(existingRows) && existingRows.length ? existingRows[0] as SourceRow : null;
    const local = sourceType === 'chatgpt-local-sync';
    if (existing && (existing.status === 'deleted' || (existing.schema_version === 'v2' && existing.content_hash === contentHash))) {
      const [pending] = local ? await db.query(
        'SELECT date_key FROM activity_recompute_queue WHERE user_id = ? AND needs_journal = 1 ORDER BY date_key', [user.id],
      ) : [[]];
      const affectedDates = (pending as Array<{ date_key: string }>).map(row => row.date_key);
      return { sourceId: existing.id, factCount: 0, created: false, affectedDates };
    }

    const excluded = new Set(stringArray(existing?.excluded_dates));
    const facts = factCandidates(input).filter(fact => !excluded.has(fact.dateKey));
    const semanticDates = (input.dailySemanticFacts ?? []).map(fact => fact.dateKey).filter(date => !excluded.has(date));
    const factDates = [...facts.map(fact => fact.dateKey), ...semanticDates].sort();
    const dateStart = factDates[0] ?? input.dateKey;
    const dateEnd = factDates.at(-1) ?? input.dateKey;
    let sourceId: number;
    let oldDates: string[] = [];
    if (existing) {
      sourceId = existing.id;
      oldDates = await readSourceDates(db, user.id, sourceId);
      await db.query(
        `UPDATE activity_sources SET external_id = ?, date_start = ?, date_end = ?, occurred_at = ?, schema_version = 'v2', compact_payload = ?, content_hash = ?, status = 'active', deleted_at = NULL WHERE id = ? AND user_id = ?`,
        [input.sourceExternalId, dateStart, dateEnd, mysqlDateTime(input.occurredAt), JSON.stringify(input), contentHash, sourceId, user.id],
      );
      await db.query('DELETE FROM activity_facts WHERE source_id = ? AND user_id = ?', [sourceId, user.id]);
    } else {
      const [result] = await db.query(
        `INSERT INTO activity_sources (user_id, source_type, external_id, idempotency_key, date_start, date_end, occurred_at, schema_version, compact_payload, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'v2', ?, ?)`,
        [user.id, sourceType, input.sourceExternalId, input.idempotencyKey, dateStart, dateEnd, mysqlDateTime(input.occurredAt), JSON.stringify(input), contentHash],
      );
      sourceId = Number((result as { insertId: number }).insertId);
    }

    for (const fact of facts) {
      const factHash = canonicalHash({ sourceHash: contentHash, fact });
      await db.query(
        `INSERT INTO activity_facts (user_id, source_id, date_key, fact_key, category, title, summary, outcome, output_state, exploration_state, related_goal_ids, evidence, confidence, input_hash, fact_hash, extractor_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'medium', ?, ?, 'chatgpt-digest-v1')`,
        [user.id, sourceId, fact.dateKey, fact.key, fact.category, fact.title, fact.summary, fact.output, fact.exploration, JSON.stringify(input.candidateGoalRelations.map((item) => item.goalId)), JSON.stringify([{ source: sourceType, key: fact.key }]), contentHash, factHash],
      );
    }
    const affectedDates = await replaceSourceDates(db, user.id, sourceId, factDates, local, oldDates);
    return { sourceId, factCount: facts.length, created: !existing, affectedDates };
  });
  try {
    return await write();
  } catch (error) {
    // Two clients may have observed the same missing key before either insert.
    const code = (error as { code?: string }).code;
    if (code === 'ER_DUP_ENTRY' || code === 'ER_LOCK_DEADLOCK') return write();
    throw error;
  }
}

export async function deleteActivitySource(user: AuthenticatedUser, params: unknown): Promise<void> {
  const id = Number((params as { id?: unknown }).id);
  if (!Number.isInteger(id) || id <= 0) throw serviceError(400, 'invalid activity source id');
  await withTransaction(async db => {
    const [rows] = await db.query(
      `SELECT s.source_type, d.date_key FROM activity_sources s
       LEFT JOIN activity_source_dates d ON d.source_id = s.id AND d.user_id = s.user_id
       WHERE s.id = ? AND s.user_id = ? AND s.status = 'active' FOR UPDATE`, [id, user.id],
    );
    const sources = rows as Array<{ date_key: string | null; source_type: string }>;
    const [result] = await db.query(
      `UPDATE activity_sources SET status = 'deleted', compact_payload = NULL, deleted_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND status = 'active'`, [id, user.id],
    );
    if (!Number((result as { affectedRows: number }).affectedRows)) throw serviceError(404, 'activity source not found');
    await db.query('DELETE FROM activity_facts WHERE source_id = ? AND user_id = ?', [id, user.id]);
    await replaceSourceDates(db, user.id, id, [], sources[0]?.source_type === 'chatgpt-local-sync',
      sources.flatMap(row => row.date_key ? [row.date_key] : []));
  });
}
