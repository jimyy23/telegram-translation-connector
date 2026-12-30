import { z } from 'zod';

const defaultLimit = 50;
const maxLimit = 100;
const paging = {
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - maxLimit).optional(),
  limit: z.number().int().min(1).max(maxLimit).optional(),
};
const language = z.string().max(128).regex(/^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/);
const pair = {
  sourceLanguage: language.describe('Source language code, for example en'),
  targetLanguage: language.describe('Target language code, for example zh-hans'),
};
const glossaryText = (max) =>
  z.string().max(max).refine((value) => value.isWellFormed() && !value.includes('\0'), 'Use valid Unicode text without NUL');
const nonblankText = (max) => glossaryText(max).refine((value) => normalize(value) !== '', 'Enter nonblank text');
const term = nonblankText(1000);
const entryKey = { ...pair, source: term };
const columns = `
  source_language AS sourceLanguage,
  target_language AS targetLanguage,
  source,
  target,
  notes,
  created_at AS createdAt,
  updated_at AS updatedAt
`;
const pairCondition = 'source_language = ? AND target_language = ?';
const entryCondition = pairCondition + ' AND source_key = ?';
const searchColumns = { source: 'source_key', target: 'target_key', notes: 'notes_key' };

export function initGlossary(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS glossary_entries (
      source_language TEXT NOT NULL,
      target_language TEXT NOT NULL,
      source_key TEXT NOT NULL,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      target_key TEXT NOT NULL,
      notes TEXT NOT NULL,
      notes_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_language, target_language, source_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS glossary_target_lookup
      ON glossary_entries (source_language, target_language, target_key, source_key);
  `);
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

function languages({ sourceLanguage, targetLanguage }) {
  return [sourceLanguage, targetLanguage].map((code) => code.toLowerCase().replaceAll('_', '-'));
}

function page(key, rows, offset, limit) {
  const items = [];
  for (const row of rows) {
    if (items.length === limit) return { [key]: items, nextOffset: offset + limit };
    items.push({ ...row });
  }
  return { [key]: items, nextOffset: null };
}

function listPairs(db, { offset = 0, limit = defaultLimit }) {
  const rows = db.prepare(`
    SELECT source_language AS sourceLanguage, target_language AS targetLanguage, count(*) AS count
    FROM glossary_entries
    GROUP BY source_language, target_language
    ORDER BY source_language, target_language
    LIMIT ? OFFSET ?
  `).all(limit + 1, offset);
  return page('pairs', rows, offset, limit);
}

function listEntries(db, args) {
  const { offset = 0, limit = defaultLimit } = args;
  return listByCondition(db, languages(args), '', offset, limit);
}

function listByCondition(db, parameters, extraCondition, offset, limit) {
  const rows = db.prepare(`
    SELECT ${columns} FROM glossary_entries
    WHERE ${pairCondition} ${extraCondition}
    ORDER BY source_key
    LIMIT ? OFFSET ?
  `).all(...parameters, limit + 1, offset);
  return page('entries', rows, offset, limit);
}

function prefixEnd(prefix) {
  const chars = Array.from(prefix);
  while (chars.length) {
    const codePoint = chars.pop().codePointAt(0);
    if (codePoint === 0xD7FF) return chars.join('') + '\uE000';
    if (codePoint < 0x10FFFF) return chars.join('') + String.fromCodePoint(codePoint + 1);
  }
  return null;
}

function searchEntries(db, args) {
  const { field = 'all', mode = 'substring', offset = 0, limit = defaultLimit } = args;
  const query = normalize(args.query);
  const fields = field === 'all' ? Object.values(searchColumns) : [searchColumns[field]];
  const parameters = languages(args);
  const end = mode === 'prefix' ? prefixEnd(query) : null;
  const predicates = fields.map((column) => {
    parameters.push(query);
    if (mode === 'exact') return `${column} = ?`;
    if (mode === 'substring') return `instr(${column}, ?) > 0`;
    if (end === null) return `${column} >= ?`;
    parameters.push(end);
    return `(${column} >= ? AND ${column} < ?)`;
  });
  return listByCondition(db, parameters, `AND (${predicates.join(' OR ')})`, offset, limit);
}

const wordChar = /[\p{L}\p{M}\p{N}\p{Pc}]/u;
const cjk = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Bopomofo}]/u;

function joinsWord(left, right) {
  return wordChar.test(left) && wordChar.test(right) && !cjk.test(left) && !cjk.test(right);
}

function containsTerm(text, term) {
  const first = String.fromCodePoint(term.codePointAt(0));
  const last = Array.from(term).at(-1);
  for (let start = text.indexOf(term); start !== -1; start = text.indexOf(term, start + first.length)) {
    const end = start + term.length;
    const before = Array.from(text.slice(Math.max(0, start - 2), start)).at(-1) ?? '';
    const after = end < text.length ? String.fromCodePoint(text.codePointAt(end)) : '';
    if (!joinsWord(before, first) && !joinsWord(last, after)) return true;
  }
  return false;
}

function* matchingEntries(rows, text, offset) {
  for (const { matchKey, ...entry } of rows) {
    if (!containsTerm(text, matchKey)) continue;
    if (offset > 0) {
      offset--;
      continue;
    }
    yield entry;
  }
}

function matchEntries(db, args) {
  const { field = 'source', offset = 0, limit = defaultLimit } = args;
  const text = normalize(args.text);
  const matchColumn = searchColumns[field];
  const rows = db.prepare(`
    SELECT ${columns}, ${matchColumn} AS matchKey
    FROM glossary_entries
    WHERE ${pairCondition} AND instr(?, ${matchColumn}) > 0
    ORDER BY length(${matchColumn}) DESC, source_key
  `).iterate(...languages(args), text);
  return page('entries', matchingEntries(rows, text, offset), offset, limit);
}

function getEntry(db, args) {
  const entry = db.prepare(`
    SELECT ${columns} FROM glossary_entries WHERE ${entryCondition}
  `).get(...languages(args), normalize(args.source));
  return { entry: entry ? { ...entry } : null };
}

function upsertEntry(db, args) {
  const { source, target, notes } = args;
  const notesKey = notes === undefined ? null : normalize(notes);
  const timestamp = new Date().toISOString();
  const entry = db.prepare(`
    INSERT INTO glossary_entries (
      source_language, target_language, source_key, source, target, target_key,
      notes, notes_key, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, coalesce(?, ''), coalesce(?, ''), ?, ?)
    ON CONFLICT (source_language, target_language, source_key) DO UPDATE SET
      source = excluded.source,
      target = excluded.target,
      target_key = excluded.target_key,
      notes = coalesce(?, glossary_entries.notes),
      notes_key = coalesce(?, glossary_entries.notes_key),
      updated_at = excluded.updated_at
    RETURNING ${columns}
  `).get(
    ...languages(args), normalize(source), source, target, normalize(target),
    notes ?? null, notesKey, timestamp, timestamp, notes ?? null, notesKey,
  );
  return { entry: { ...entry } };
}

function deleteEntry(db, args) {
  if (!args.confirm) {
    const { entry } = getEntry(db, args);
    return { entry, deleted: false, requiresConfirmation: entry !== null };
  }
  const entry = db.prepare(`
    DELETE FROM glossary_entries WHERE ${entryCondition} RETURNING ${columns}
  `).get(...languages(args), normalize(args.source));
  return { entry: entry ? { ...entry } : null, deleted: entry !== undefined, requiresConfirmation: false };
}

export const glossaryTools = {
  glossary_pairs: ['List language pairs and their local glossary entry counts.', paging, listPairs],
  glossary_list: ['List local glossary entries for a language pair.', { ...pair, ...paging }, listEntries],
  glossary_search: [
    'Search source terms, translations, or notes for a language pair. Defaults to substring matching across all fields.',
    {
      ...pair,
      query: nonblankText(8000),
      field: z.enum(['all', 'source', 'target', 'notes']).optional(),
      mode: z.enum(['exact', 'prefix', 'substring']).optional(),
      ...paging,
    },
    searchEntries,
  ],
  glossary_match: [
    'Find saved glossary terms in text for a language pair, with longer matches first. Matches source terms by default.',
    { ...pair, text: nonblankText(32000), field: z.enum(['source', 'target']).optional(), ...paging },
    matchEntries,
  ],
  glossary_get: ['Read a local glossary entry by its source term and language pair.', entryKey, getEntry],
  glossary_upsert: [
    'Create or update a local glossary entry by source term and language pair. Omit notes to retain them or pass an empty string to clear them.',
    { ...entryKey, target: term, notes: glossaryText(8000).optional() },
    upsertEntry,
    true,
  ],
  glossary_delete: [
    'Preview or delete a local glossary entry. Set confirm to true after approving the preview.',
    { ...entryKey, confirm: z.boolean().default(false) },
    deleteEntry,
    true,
  ],
};
