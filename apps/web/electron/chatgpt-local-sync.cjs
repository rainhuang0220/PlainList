const { createHash } = require('node:crypto');
const { lstat, readdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { extractDailyActivity, sanitizeUserText } = require('./daily-semantic-fact.cjs');

const SOURCE_TYPE = 'chatgpt-local-sync';
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const DEFAULT_HISTORICAL_START_DATE = '2026-08-01';

function archiveActivityDates(archive) {
  const dates = (archive.messages || []).map((message) => message.dateKey).filter(Boolean).sort();
  if (dates.length) return dates;
  const fallback = dateKey(archive.updatedAt);
  return fallback ? [fallback] : [];
}

function archiveMeetsHistoricalStart(archive, startDate = DEFAULT_HISTORICAL_START_DATE) {
  if (!startDate) return true;
  const dates = archiveActivityDates(archive);
  return dates.some((date) => date >= startDate);
}

const shanghaiDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function shanghaiDateKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = shanghaiDay.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

function dateKey(iso) {
  return shanghaiDateKey(iso);
}

function canonicalHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function parseArchive(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_archive');
  const conversationId = String(value.conversation_id || '').trim();
  if (conversationId.length > 255) throw new Error('invalid_archive');
  if (!conversationId) throw new Error('missing_conversation_id');
  const rawMessages = Array.isArray(value.messages) ? value.messages : [];
  const messages = rawMessages.map((message) => {
    const id = String(message?.message_id || '').trim();
    const role = String(message?.role || '').trim();
    const occurredAt = typeof message?.occurred_at === 'string' ? message.occurred_at : '';
    const content = typeof message?.content === 'string' ? message.content.trim() : '';
    const messageDateKey = dateKey(occurredAt);
    if (!id || !['user', 'assistant', 'system', 'tool'].includes(role) || !messageDateKey) return null;
    return { id, role, occurredAt, dateKey: messageDateKey, content };
  }).filter(Boolean);
  const updatedAt = typeof value.update_time === 'string' && dateKey(value.update_time)
    ? value.update_time
    : messages.at(-1)?.occurredAt || null;
  if (!updatedAt) throw new Error('missing_update_time');
  return {
    sourceType: SOURCE_TYPE,
    conversationId,
    title: typeof value.title === 'string' ? value.title.trim().slice(0, 200) : '',
    createdAt: typeof value.create_time === 'string' ? value.create_time : null,
    updatedAt,
    messages,
    canonicalHash: canonicalHash({
      extractorVersion: 3, conversationId,
      updatedAt,
      messages: messages.map(({ id, role, occurredAt, content }) => ({ id, role, occurredAt, content })),
    }),
  };
}

function extractEventTitle(text, status, kind) {
  const cleaned = sanitizeUserText(text).replace(/^(?:今天我?|我今天|我)?(?:已(?:经)?)?(?:计划|完成了?|讨论了?)?/, '');
  const names = cleaned.match(/PlainList|Foreshadow|chatgpt-local-sync|DashScope|qwen[\w.+-]*|DeepSeek[\w.+-]*|scheduler|titlebar|Web|Desktop|Android|iOS|v?\d+\.\d+(?:\.\d+)?|[\u4e00-\u9fff]{2,12}(?:论文|项目|周报|小记|画像)?/gi) || [];
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))].slice(0, 4);
  const verb = status === 'planned' ? '计划' : status === 'discussed' ? '讨论' : status === 'completed'
    ? '完成'
    : /修复|排查|bug/i.test(cleaned) ? '修复'
      : /研究|阅读|论文/.test(cleaned) ? '研究'
        : /学习|课程/.test(cleaned) ? '学习'
          : '推进';
  if (unique.length) return `${verb}${unique.join(' ')}`.slice(0, 80);
  const fallback = { engineering: '软件工程', research: '研究', learning: '学习', planning: '规划' }[kind] || '工作';
  return `${verb}${fallback}`;
}

function buildLocalDigest(archive) {
  const { entries, truncatedFacts } = extractDailyActivity(archive);
  const facts = entries.map(({ sentence, kind, semantic }) => ({
    dateKey: semantic.dateKey,
    category: kind,
    title: extractEventTitle(sentence, semantic.status, kind),
    completed: semantic.status === 'completed',
  }));
  const latest = facts.at(-1);
  return {
    sourceType: SOURCE_TYPE,
    sourceExternalId: archive.conversationId,
    idempotencyKey: canonicalHash({ sourceType: SOURCE_TYPE, conversationId: archive.conversationId }).slice(0, 64),
    dateKey: latest?.dateKey || dateKey(archive.updatedAt),
    occurredAt: archive.updatedAt,
    summary: facts.length ? '从 ChatGPT 本地对话中提取到有意义的用户活动。' : '没有可提取的用户活动。',
    activities: facts.map((fact) => fact.title),
    outputs: facts.filter((fact) => fact.completed).map((fact) => fact.title),
    learnings: [],
    decisions: [],
    unresolved: [],
    localFacts: facts,
    dailySemanticFacts: entries.map(item => item.semantic),
    ...(truncatedFacts ? { truncatedFacts } : {}),
  };
}

async function readStableJson(filePath, before, dependencies = {}) {
  const read = dependencies.readFile || readFile;
  const stat = dependencies.lstat || lstat;
  let text;
  try {
    text = await read(filePath, dependencies.signal ? { encoding: 'utf8', signal: dependencies.signal } : 'utf8');
    dependencies.signal?.throwIfAborted();
    const after = await stat(filePath);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      return { ok: false, code: 'file_changed_during_read' };
    }
  } catch {
    return { ok: false, code: 'file_unavailable' };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, code: 'partial_json' };
  }
}

async function scanArchiveDirectory(rootDirectory, signal) {
  const archives = [];
  const issues = [];
  const jsonRoot = path.join(rootDirectory, 'JSON');

  async function visit(directory) {
    signal?.throwIfAborted();
    const relativeDirectory = path.relative(jsonRoot, directory).split(path.sep);
    if (relativeDirectory.some((segment) => segment === '已删除' || segment === 'Deleted')) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      issues.push({ code: 'directory_unavailable', path: directory, retryable: true });
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      signal?.throwIfAborted();
      const filePath = path.join(directory, entry.name);
      let info;
      try {
        info = await lstat(filePath);
      } catch {
        issues.push({ code: 'file_unavailable', path: filePath, retryable: true });
        continue;
      }
      signal?.throwIfAborted();
      if (info.isSymbolicLink()) {
        issues.push({ code: 'symlink_skipped', path: filePath, retryable: false });
        continue;
      }
      if (info.isDirectory()) {
        await visit(filePath);
        continue;
      }
      if (!info.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      if (info.size > MAX_ARCHIVE_BYTES) {
        issues.push({ code: 'oversize_json', path: filePath, retryable: false });
        continue;
      }
      const stableRead = await readStableJson(filePath, info, { signal });
      signal?.throwIfAborted();
      if (!stableRead.ok) {
        issues.push({ code: stableRead.code, path: filePath, retryable: true });
        continue;
      }
      try {
        archives.push({ ...parseArchive(stableRead.value), path: path.relative(rootDirectory, filePath) });
      } catch (error) {
        issues.push({ code: error instanceof Error ? error.message : 'invalid_archive', path: filePath, retryable: false });
      }
    }
  }

  await visit(jsonRoot);
  signal?.throwIfAborted();
  return { archives, issues: issues.sort((left, right) => left.code.localeCompare(right.code)) };
}

function detectChangedArchives(archives, state = {}) {
  const changed = [];
  const unchanged = [];
  const nextState = { ...state };
  for (const archive of archives) {
    const previous = state[archive.conversationId] || {};
    const previousHash = previous.lastProcessedHash || previous.canonicalHash;
    const requiresHistoricalBackfill = previous.processingStatus === 'bootstrap_skipped';
    if (previousHash === archive.canonicalHash && !requiresHistoricalBackfill) unchanged.push(archive);
    else changed.push(archive);
    nextState[archive.conversationId] = {
      sourceType: SOURCE_TYPE,
      sourceExternalId: archive.conversationId,
      canonicalHash: archive.canonicalHash,
      lastSeenUpdateTime: archive.updatedAt,
      lastProcessedHash: previous.lastProcessedHash || previous.canonicalHash || null,
      lastSuccessfulDigestAt: previous.lastSuccessfulDigestAt || null,
      processingStatus: previousHash === archive.canonicalHash && !requiresHistoricalBackfill ? 'up_to_date' : 'pending',
      safeErrorCode: null,
    };
  }
  return { changed, unchanged, nextState };
}

module.exports = {
  MAX_ARCHIVE_BYTES,
  SOURCE_TYPE,
  DEFAULT_HISTORICAL_START_DATE,
  archiveMeetsHistoricalStart,
  buildLocalDigest,
  canonicalHash,
  dateKey,
  detectChangedArchives,
  parseArchive,
  readStableJson,
  scanArchiveDirectory,
  shanghaiDateKey,
};
