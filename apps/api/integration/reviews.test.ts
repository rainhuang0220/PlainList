import { once } from 'node:events';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Page, Request as BrowserRequest } from 'playwright';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import mysql, { type Connection, type Pool } from 'mysql2/promise';
import { createReviewClock, normalizeWeekStart } from '@plainlist/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listReviewEntries, listReviewIndex, listReviews, upsertReview } from '../src/modules/reviews/service';

// Unlike TEMPORARY TABLE, a fresh local schema is visible on both device
// connections. Never use the configured application pool or an existing schema.
const socketPath = process.env.PLAINLIST_TEST_MYSQL_SOCKET;
const url = process.env.PLAINLIST_TEST_MYSQL_URL;
let pool: Pool;
vi.mock('../src/config/env', () => ({ env: { APP_TIME_ZONE: 'Asia/Shanghai', JWT_SECRET: 'local-diary-fixture' } }));
vi.mock('../src/db/pool', () => ({
  pool: {
    getConnection: () => pool.getConnection(),
    query: (sql: string, args: unknown[]) => pool.query(sql, args),
  },
}));

describe.skipIf(!socketPath || !url)('versioned diaries on MySQL', () => {
  const date = createReviewClock({ timezone: 'Asia/Shanghai' }).currentDateKey();
  const range = { from: date, to: date };
  const user = { id: 1, username: 'first', isAdmin: false };
  const second = { id: 2, username: 'second', isAdmin: false };
  const database = 'plainlist_test_reviews_' + randomUUID().replaceAll('-', '');
  let db: Connection;
  let created = false;

  beforeAll(async () => {
    const target = new URL(url!);
    if (target.protocol !== 'mysql:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
        || !/^\/plainlist_test(?:_[a-z0-9_]+)?$/.test(target.pathname)) {
      throw new Error('The integration test requires a loopback MySQL plainlist_test database');
    }
    const config = {
      socketPath, user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
      dateStrings: true, charset: 'utf8mb4',
    };
    db = await mysql.createConnection({ ...config, multipleStatements: true });
    await db.query('CREATE DATABASE ?? DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [database]);
    created = true;
    await db.query('USE ??', [database]);
    await db.query(await readFile(join(__dirname, '../../../packages/db/schema.sql'), 'utf8'));
    await db.query("INSERT INTO users (id, username, password) VALUES (1, 'first', 'unused'), (2, 'second', 'unused')");
    pool = mysql.createPool({ ...config, database, connectionLimit: 2 });
    const devices = await Promise.all([pool.getConnection(), pool.getConnection()]);
    devices.forEach(device => device.release());
  }, 30_000);

  afterAll(async () => {
    try {
      await pool?.end();
    } finally {
      try {
        if (created) await db.query('DROP DATABASE ??', [database]);
      } finally {
        await db?.end();
      }
    }
  }, 30_000);

  it('selects one winner for simultaneous first saves and edits, then rejects stale and unversioned clears', async () => {
    const save = (version: number, content: string) => upsertReview(user, { date }, { version, content });
    await expect(listReviewEntries(user, range)).resolves.toEqual({ entries: {} });
    for (const version of [0, 1]) {
      const drafts = ['手机输入法 📝', '另一台设备 🖥️'].map(text => text + version);
      const attempts = await Promise.allSettled(drafts.map(content => save(version, content)));
      const winner = attempts.findIndex(attempt => attempt.status === 'fulfilled');
      expect(winner).toBeGreaterThanOrEqual(0);
      const next = version + 1;
      const content = drafts[winner];
      expect(attempts[winner]).toEqual({ status: 'fulfilled', value: { ok: true, version: next } });
      expect(attempts[1 - winner]).toMatchObject({ status: 'rejected', reason: { status: 409 } });
      // Lost reply, out-of-date recovery, and a legacy autosave from a slow first read.
      await expect(save(version, content)).resolves.toEqual({ ok: true, version: next });
      await expect(save(version, '')).rejects.toMatchObject({ status: 409 });
      await expect(upsertReview(user, { date }, { content: '' })).rejects.toMatchObject({ status: 428 });
      await expect(listReviewEntries(user, range)).resolves.toEqual({ entries: { [date]: { content, version: next } } });
      await expect(listReviewIndex(user, range)).resolves.toEqual([{ dateKey: date, preview: content, matches: true, version: next }]);
      await expect(listReviews(user, range)).resolves.toEqual({ [date]: content });
      await expect(listReviewEntries(second, range)).resolves.toEqual({ entries: {} });
    }
    await expect(save(2, '')).resolves.toEqual({ ok: true, version: 3 });
    await expect(save(0, '过期草稿')).rejects.toMatchObject({ status: 409 });
    await expect(listReviewEntries(user, range)).resolves.toEqual({ entries: { [date]: { content: '', version: 3 } } });
    await expect(listReviewIndex(user, range)).resolves.toEqual([]);
  });

  it('commits text, revision and week invalidation together and preserves all three on rollback', async () => {
    const save = (version: number, content: string) => upsertReview(second, { date }, { version, content });
    const key = 'weekly_ai_summary:' + normalizeWeekStart(date);
    await save(0, '确认原文');
    await db.query(`INSERT INTO weekly_review_snapshots
      (user_id, review_as_of_date, window_start_date, window_end_date, status)
      VALUES (2, ?, ?, ?, 'ready')`, [date, date, date]);
    await db.query("INSERT INTO user_settings (user_id, key_name, value) VALUES (2, ?, 'old')", [key]);
    await db.query("CREATE TRIGGER fail_invalidation BEFORE DELETE ON user_settings FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='rollback fixture'");
    try {
      await expect(save(0, '其他旧稿')).rejects.toMatchObject({ status: 409 });
      await expect(save(0, '确认原文')).resolves.toEqual({ ok: true, version: 1 });
      await expect(save(1, '变更正文')).rejects.toThrow(/rollback fixture/);
    } finally {
      await db.query('DROP TRIGGER fail_invalidation');
    }
    const weekState = async () => (await db.query(`SELECT status,
      (SELECT COUNT(*) FROM user_settings WHERE user_id = 2 AND key_name = ?) AS cached
      FROM weekly_review_snapshots WHERE user_id = 2`, [key]))[0];
    await expect(weekState()).resolves.toEqual([{ status: 'ready', cached: 1 }]);
    await expect(listReviewEntries(second, range)).resolves.toEqual({ entries: { [date]: { content: '确认原文', version: 1 } } });
    await expect(save(1, '变更正文')).resolves.toEqual({ ok: true, version: 2 });
    await expect(weekState()).resolves.toEqual([{ status: 'pending', cached: 0 }]);
    await expect(listReviewEntries(second, range)).resolves.toEqual({ entries: { [date]: { content: '变更正文', version: 2 } } });
  });

  // Optional because the regular MySQL lane has no Chromium or Web build.
  // The browser harness supplies the clock and non-diary APIs only. Route the
  // actual HTTP contract through auth, the production router and two DB clients.
  if (process.env.PLAINLIST_TEST_DIARY_WEB === '1') {
    it('protects a real diary across IME input, a delayed read and concurrent devices', async () => {
      const { setup } = createRequire(__filename)('../../web/scripts/p1-browser-fixture.cjs');
      const { reviewsRouter } = await import('../src/modules/reviews/router');
      const { signToken } = await import('../src/middleware/auth');
      const account = { id: 5, username: 'alpha', isAdmin: false };
      await db.query("INSERT INTO users(id, username, password) VALUES (5, 'alpha', 'unused')");
      await upsertReview(account, { date }, { content: '整篇原文', version: 0 });
      const read = async () => (await listReviewEntries(account, range)).entries[date];
      const app = express();
      app.use(express.json(), reviewsRouter);
      const http = app.listen(0, '127.0.0.1');
      const cleanups: Array<() => Promise<void>> = [];
      let release!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      try {
        await once(http, 'listening');
        const { port } = http.address() as AddressInfo;
        const headers = { Authorization: 'Bearer ' + signToken(account), 'Content-Type': 'application/json' };
        let holding = true;
        const writes: number[] = [];
        const handle = async (path: string, request: BrowserRequest) => {
          if (path !== '/reviews' && path !== '/reviews/' + date && path !== '/reviews/index') return;
          const url = new URL(request.url());
          const response = await fetch('http://127.0.0.1:' + port + path.slice('/reviews'.length) + url.search, {
            method: request.method(), headers, body: request.postData(),
          });
          const json = await response.json();
          if (path === '/reviews' && holding) await blocked;
          if (request.method() === 'PUT') writes.push(response.status);
          return { status: response.status, json };
        };
        const page: Page = await setup({ after: (fn: () => Promise<void>) => cleanups.push(fn) }, handle, {
          android: true, width: 360, fixedTime: date + 'T10:00:00+08:00',
        });
        await page.locator('.day-secondary-tab').last().tap();
        const box = page.locator('.review-textarea');
        await box.focus();
        const ime = await page.context().newCDPSession(page);
        await ime.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
        await page.waitForTimeout(650);
        expect(await box.inputValue()).toBe('ni');
        expect(writes).toEqual([]);
        expect(await read()).toEqual({ content: '整篇原文', version: 1 });
        await ime.send('Input.insertText', { text: '你' });
        await page.evaluate(() => window.dispatchEvent(new Event('plainlist:background')));
        await page.waitForTimeout(450);
        expect(writes).toEqual([]);
        holding = false;
        release();
        await page.locator('.review-remote-text').filter({ hasText: '整篇原文' }).waitFor();
        await page.locator('.review-use-server').tap();
        expect(await box.inputValue()).toBe('整篇原文');
        expect(await read()).toEqual({ content: '整篇原文', version: 1 });

        await upsertReview(account, { date }, { content: '电脑更新', version: 1 });
        await page.evaluate(() => window.dispatchEvent(new Event('plainlist:resume')));
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.review-textarea')?.value === '电脑更新');
        await upsertReview(account, { date }, { content: '电脑再次更新', version: 2 });
        await box.fill('手机修改');
        await page.locator('.review-remote-text').filter({ hasText: '电脑再次更新' }).waitFor();
        expect(await box.inputValue()).toBe('手机修改');
        expect(writes).toEqual([409]);
        expect(await read()).toEqual({ content: '电脑再次更新', version: 3 });
        page.once('dialog', dialog => dialog.accept());
        await page.locator('.review-use-local').tap();
        await page.locator('.review-save-hint.saved').waitFor();
        expect(writes).toEqual([409, 200]);
        expect(await read()).toEqual({ content: '手机修改', version: 4 });
      } finally {
        release();
        http.close();
        for (const callback of cleanups.reverse()) await callback();
      }
    }, 60_000);
  }
});
