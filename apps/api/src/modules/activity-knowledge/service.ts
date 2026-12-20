import type { AuthenticatedUser, AppendActivityDigestInput } from '@plainlist/shared';
import { appendActivityDigestSchema, canonicalHash } from '@plainlist/shared';
import { assembleUpload, discardUpload } from './batches';
import { assertedSummary } from '../chatgpt-activity/semanticFact';
import { stringArray } from './content';
import { withTransaction } from '../../db/transaction';
import { readSourceDates, replaceSourceDates } from './sourceDates';

interface SourceRow { last_upload_id?: string; id: number; content_hash: string; status: string; schema_version: string; excluded_dates?: unknown; }
export interface DigestIngestResult { pending?: boolean; sourceId: number; factCount: number; created: boolean; affectedDates: string[]; }

function serviceError(status: number, message: string): Error & { status: number } { return Object.assign(new Error(message), { status }); }

function mysqlDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace('T', ' ').replace('Z', '').slice(0, 23);
}

function factCandidates(input: AppendActivityDigestInput): Array<{ key: string; dateKey: string; category: string; title: string; summary: string; output: 'produced' | 'partial' | 'not_applicable' | 'unknown'; exploration: 'explored' | 'not_applicable' | 'unknown' }> {
  if (input.localFacts || (input.sourceType === 'chatgpt-local-sync' && input.dailySemanticFacts?.length)) {
    const local = input.localFacts ?? [];
    const semantic = input.dailySemanticFacts ?? [];
    const aligned = local.length === semantic.length && local.every((fact, i) => fact.dateKey === semantic[i].dateKey);
    const covered = new Set(local.map(fact => fact.dateKey));
    const facts: ReturnType<typeof factCandidates> = local.map((fact, index) => {
      const claim = aligned ? semantic[index] : undefined;
      const summary = claim ? assertedSummary(claim.summary, claim.status) : fact.title;
      const planned = claim?.status === 'planned' || fact.category === 'planning';
      return {
        key: `local:${index}`, dateKey: fact.dateKey, category: planned ? 'planning' : fact.category,
        title: planned && !fact.title.startsWith('计划') ? summary.slice(0, 240) : fact.title, summary,
        output: planned ? 'unknown' : (claim ? claim.status === 'completed' : fact.completed) ? 'produced' : 'partial',
        exploration: !planned && (fact.category === 'research' || fact.category === 'learning') ? 'explored' : 'not_applicable',
      };
    });
    // Previous desktop builds sent additional dates only in the semantic list.
    semantic.forEach((claim, index) => {
      if (covered.has(claim.dateKey)) return;
      const summary = assertedSummary(claim.summary, claim.status);
      facts.push({
        key: `semantic:${index}`, dateKey: claim.dateKey, title: summary.slice(0, 240), summary,
        category: claim.status === 'planned' ? 'planning' : 'activity',
        output: claim.status === 'completed' ? 'produced' : claim.status === 'progress' ? 'partial' : 'unknown',
        exploration: 'unknown',
      });
    });
    // Old senders could include explicit undated lists as well as semantic
    // evidence. Preserve their original date when no local list was supplied.
    if (!input.localFacts && !semantic.some(item => item.dateKey === input.dateKey)
        && [input.activities, input.outputs, input.learnings, input.decisions, input.unresolved].some(items => items.length)) {
      facts.push(...factCandidates({ ...input, dailySemanticFacts: undefined }));
    }
    return facts;
  }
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
  const part = appendActivityDigestSchema.parse(payload);
  const sourceType = part.sourceType ?? 'chatgpt-explicit-digest';
  const uploadId = part.batch?.uploadId ?? null;
  const write = () => withTransaction(async db => {
    const [existingRows] = await db.query(
      `SELECT id, content_hash, schema_version, status, excluded_dates, last_upload_id FROM activity_sources WHERE user_id = ? AND source_type = ? AND idempotency_key = ? LIMIT 1 FOR UPDATE`,
      [user.id, sourceType, part.idempotencyKey],
    );
    const existing = Array.isArray(existingRows) && existingRows.length ? existingRows[0] as SourceRow : null;
    const local = sourceType === 'chatgpt-local-sync';
    const duplicate = existing && (existing.status === 'deleted' || (uploadId && existing.last_upload_id === uploadId)
      || (!uploadId && existing.schema_version === 'v2' && existing.content_hash === canonicalHash(part)));
    if (existing && duplicate) {
      const [pending] = local ? await db.query(
        'SELECT date_key FROM activity_recompute_queue WHERE user_id = ? AND needs_journal = 1 ORDER BY date_key', [user.id],
      ) : [[]];
      const affectedDates = (pending as Array<{ date_key: string }>).map(row => row.date_key);
      return { sourceId: existing.id, factCount: 0, created: false, affectedDates };
    }

    const assembled = await assembleUpload(db, user.id, part);
    if (!assembled) return { sourceId: existing?.id ?? 0, pending: true, factCount: 0, created: false, affectedDates: [] };
    const input = { ...assembled };
    const contentHash = canonicalHash(input);
    const excluded = new Set(stringArray(existing?.excluded_dates));
    if (local && excluded.size) {
      input.localFacts = input.localFacts?.filter(item => !excluded.has(item.dateKey));
      input.dailySemanticFacts = input.dailySemanticFacts?.filter(item => !excluded.has(item.dateKey));
      // Undated legacy convenience fields cannot safely be attributed.
      input.activities = []; input.outputs = []; input.decisions = []; input.learnings = []; input.unresolved = [];
    }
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
        `UPDATE activity_sources SET external_id = ?, date_start = ?, date_end = ?, occurred_at = ?, schema_version = 'v2', compact_payload = ?, content_hash = ?, last_upload_id = ?, status = 'active', deleted_at = NULL WHERE id = ? AND user_id = ?`,
        [input.sourceExternalId, dateStart, dateEnd, mysqlDateTime(input.occurredAt), JSON.stringify(input), contentHash, uploadId, sourceId, user.id],
      );
      await db.query('DELETE FROM activity_facts WHERE source_id = ? AND user_id = ?', [sourceId, user.id]);
    } else {
      const [result] = await db.query(
        `INSERT INTO activity_sources (user_id, source_type, external_id, idempotency_key, date_start, date_end, occurred_at, schema_version, compact_payload, content_hash, last_upload_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'v2', ?, ?, ?)`,
        [user.id, sourceType, input.sourceExternalId, input.idempotencyKey, dateStart, dateEnd, mysqlDateTime(input.occurredAt), JSON.stringify(input), contentHash, uploadId],
      );
      sourceId = Number((result as { insertId: number }).insertId);
    }

    if (local && !uploadId && existing) await discardUpload(db, user.id, part.idempotencyKey);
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
      `SELECT s.source_type, s.idempotency_key, d.date_key FROM activity_sources s
       LEFT JOIN activity_source_dates d ON d.source_id = s.id AND d.user_id = s.user_id
       WHERE s.id = ? AND s.user_id = ? AND s.status = 'active' FOR UPDATE`, [id, user.id],
    );
    const sources = rows as Array<{ date_key: string | null; source_type: string; idempotency_key: string }>;
    const [result] = await db.query(
      `UPDATE activity_sources SET status = 'deleted', compact_payload = NULL, deleted_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND status = 'active'`, [id, user.id],
    );
    if (!Number((result as { affectedRows: number }).affectedRows)) throw serviceError(404, 'activity source not found');
    await db.query('DELETE FROM activity_facts WHERE source_id = ? AND user_id = ?', [id, user.id]);
    if (sources[0]?.source_type === 'chatgpt-local-sync') await discardUpload(db, user.id, sources[0].idempotency_key);
    await replaceSourceDates(db, user.id, id, [], sources[0]?.source_type === 'chatgpt-local-sync',
      sources.flatMap(row => row.date_key ? [row.date_key] : []));
  });
}
