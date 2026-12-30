import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { z } from 'zod';
import { glossaryTools, initGlossary } from '../src/glossary.js';

const chinese = { sourceLanguage: 'en', targetLanguage: 'zh-hans' };
const spanish = { sourceLanguage: 'en', targetLanguage: 'es' };

function toolsFor(db) {
  initGlossary(db);
  return (name, args) => {
    const [, schema, run] = glossaryTools['glossary_' + name];
    return run(db, z.strictObject(schema).parse(args));
  };
}

function memoryGlossary(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return toolsFor(db);
}

const terms = (page) => page.entries.map((entry) => entry.source);

test('glossary persists entries and normalizes lookup without changing displayed text', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'telegram-glossary-'));
  const path = join(dir, 'glossary.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  const source = 'Ｐｉｎ　Message';
  let saved;
  try {
    const call = toolsFor(db);
    ({ entry: saved } = call('upsert', {
      sourceLanguage: 'EN', targetLanguage: 'ZH_HANS',
      source, target: '置顶消息', notes: 'Use for chats',
    }));
    call('upsert', { ...spanish, source, target: 'Fijar mensaje' });
  } finally {
    db.close();
  }
  assert.equal(saved.source, source);
  assert.equal(saved.targetLanguage, 'zh-hans');
  assert.ok(Number.isFinite(Date.parse(saved.createdAt)));

  const reopened = new DatabaseSync(path);
  try {
    const call = toolsFor(reopened);
    assert.deepEqual(call('get', { ...chinese, source: ' PIN\n MESSAGE ' }), { entry: saved });
    const { entry: updated } = call('upsert', { ...chinese, source: 'Pin Message', target: '固定消息' });
    assert.equal(updated.createdAt, saved.createdAt);
    assert.equal(updated.notes, 'Use for chats');
    assert.equal(call('get', { ...spanish, source }).entry.target, 'Fijar mensaje');
    assert.equal(call('upsert', { ...chinese, source, target: '置顶消息', notes: '' }).entry.notes, '');
    assert.deepEqual(terms(call('list', chinese)), [source]);
  } finally {
    reopened.close();
  }
});

test('lists language pairs and paginates searches in deterministic source order', (t) => {
  const call = memoryGlossary(t);
  for (const [source, target, notes] of [
    ['Message', '消息', 'Chat navigation'],
    ['Message request', '消息请求', 'Inbox'],
    ['Photo 100%', '照片', 'Send a message'],
  ]) call('upsert', { ...chinese, source, target, notes });
  call('upsert', { ...spanish, source: 'Message', target: 'Mensaje' });

  assert.deepEqual(call('pairs', { limit: 1 }), {
    pairs: [{ ...spanish, count: 1 }],
    nextOffset: 1,
  });
  assert.deepEqual(call('pairs', { offset: 1, limit: 1 }), {
    pairs: [{ ...chinese, count: 3 }],
    nextOffset: null,
  });
  const first = call('list', { ...chinese, limit: 2 });
  assert.deepEqual(terms(first), ['Message', 'Message request']);
  assert.equal(first.nextOffset, 2);
  assert.deepEqual(terms(call('list', { ...chinese, offset: first.nextOffset })), ['Photo 100%']);

  assert.deepEqual(terms(call('search', { ...chinese, field: 'source', query: 'MESSAGE', mode: 'exact' })), ['Message']);
  assert.deepEqual(terms(call('search', { ...chinese, field: 'target', query: '消息', mode: 'prefix' })), ['Message', 'Message request']);
  assert.deepEqual(terms(call('search', { ...chinese, field: 'notes', query: 'a MESSAGE' })), ['Photo 100%']);
  assert.deepEqual(terms(call('search', { ...chinese, query: '%' })), ['Photo 100%']);
  assert.deepEqual(terms(call('search', { ...chinese, field: 'source', query: 'Message', mode: 'prefix', offset: 1 })), ['Message request']);
  assert.deepEqual(call('search', { ...spanish, field: 'target', query: '消息' }), { entries: [], nextOffset: null });
});

test('matches whole Latin words and Chinese phrases inside continuous text', (t) => {
  const call = memoryGlossary(t);
  for (const [source, target] of [
    ['Pin', '置顶'],
    ['Pinned Message', '置顶消息'],
    ['Message', '消息'],
    ['App', '应用'],
  ]) call('upsert', { ...chinese, source, target });

  const input = { ...chinese, text: 'Pinwheel, Happy. Open the PINNED\nmessage. You can PIN it.', limit: 2 };
  const first = call('match', input);
  assert.deepEqual(terms(first), ['Pinned Message', 'Message']);
  assert.equal(first.nextOffset, 2);
  const second = call('match', { ...input, offset: first.nextOffset });
  assert.deepEqual(terms(second), ['Pin']);
  assert.equal(second.nextOffset, null);
  assert.deepEqual(terms(call('match', { ...chinese, text: '打开App设置' })), ['App']);
  assert.deepEqual(
    terms(call('match', { ...chinese, field: 'target', text: '查看置顶消息并标记已读' })),
    ['Pinned Message', 'Message', 'Pin'],
  );
});

test('deletion previews require confirmation and remain scoped to the requested pair', (t) => {
  const call = memoryGlossary(t);
  const source = 'Message';
  const { entry } = call('upsert', { ...chinese, source, target: '消息' });
  call('upsert', { ...spanish, source, target: 'Mensaje' });

  assert.deepEqual(call('delete', { ...chinese, source }), { entry, deleted: false, requiresConfirmation: true });
  assert.deepEqual(call('get', { ...chinese, source }), { entry });
  assert.deepEqual(
    call('delete', { ...chinese, source: 'MESSAGE', confirm: true }),
    { entry, deleted: true, requiresConfirmation: false },
  );
  assert.deepEqual(call('get', { ...chinese, source }), { entry: null });
  assert.deepEqual(
    call('delete', { ...chinese, source, confirm: true }),
    { entry: null, deleted: false, requiresConfirmation: false },
  );
  assert.equal(call('get', { ...spanish, source }).entry.target, 'Mensaje');
  assert.deepEqual(call('pairs', {}).pairs, [{ ...spanish, count: 1 }]);
});

test('glossary rejects invalid keys, blank text and out-of-range pagination', (t) => {
  const call = memoryGlossary(t);
  assert.throws(() => call('upsert', { ...chinese, source: '   ', target: '消息' }), /nonblank/);
  assert.throws(() => call('upsert', { ...chinese, source: 'Message', target: '\0' }), /NUL/);
  assert.throws(() => call('match', { ...chinese, text: '\ud800' }), /Unicode/);
  assert.throws(() => call('list', { ...chinese, targetLanguage: '../en' }), /pattern/);
  assert.throws(() => call('pairs', { limit: 101 }), /100/);
  assert.throws(() => call('pairs', { offset: -1 }), />=0/);
  assert.deepEqual(call('pairs', {}), { pairs: [], nextOffset: null });
});
