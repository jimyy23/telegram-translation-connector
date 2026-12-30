import { listSections } from './browse.js';
import { pageConfig } from './client.js';

const plural = ['zero', 'one', 'two', 'few', 'many', 'other'];
function forms(value) {
  if (value == null || typeof value === 'string') return value ?? null;
  return Object.fromEntries(Object.entries(value).map(([index, text]) => [plural[index] ?? index, text]));
}

export async function languagePack(client, { language, app, query = '', offset = 0, limit = 50 }) {
  const { stringCount: expectedCount } = await listSections(client, { language, app });
  const read = () =>
    client.api('/' + language + '/' + app + '/', 'getLangPackFull', { lang: language, lang_pack: app });
  const response = await read();
  let rows = response.data?.[app];
  if (!Array.isArray(rows)) throw Error('Language pack unavailable');
  if (expectedCount !== null && rows.length < expectedCount) {
    // Telegram sometimes returns a partial index during refresh. Keep the larger result.
    try {
      const retry = (await read()).data?.[app];
      if (Array.isArray(retry) && retry.length > rows.length) rows = retry;
    } catch {
      // Report the count mismatch alongside the available rows.
    }
  }
  const warnings =
    expectedCount !== null && rows.length < expectedCount
      ? [`Telegram returned ${rows.length} of ${expectedCount} listed strings. The index may be incomplete.`]
      : [];
  const needle = query.toLowerCase();
  const matches = needle
    ? rows.filter((r) =>
        [r.key, r.def_value, r.value].some((value) =>
          (typeof value === 'string' ? [value] : Object.values(value ?? {})).some((t) =>
            t.toLowerCase().includes(needle),
          ),
        ),
      )
    : rows;
  const strings = matches.slice(offset, offset + limit).map((row) => ({
    key: row.key,
    section: row.section,
    sourceText: forms(row.def_value),
    translation: forms(row.value),
    path: '/' + [language, app, row.section, row.key].map(encodeURIComponent).join('/'),
  }));
  return {
    language,
    app,
    rtl: !!response.rtl,
    expectedCount,
    warnings,
    total: matches.length,
    strings,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
  };
}

export async function emojiKeywords(client, { language, query = '', offset = 0, limit = 50 }) {
  const path = '/' + language + '/emoji';
  const entries = client.emoji
    ? await client.emoji(path)
    : pageConfig(await client.get(path)).state?.initKeywords;
  if (!Array.isArray(entries)) throw Error('Emoji keywords unavailable');
  const byWord = new Map();
  for (const { k, e, d } of entries) {
    if (!byWord.has(k)) byWord.set(k, new Set());
    for (const emoji of e.split(' ')) {
      if (d) byWord.get(k).delete(emoji);
      else byWord.get(k).add(emoji);
    }
  }
  const matches = [...byWord].filter(
    ([word, set]) =>
      set.size &&
      (word.toLowerCase().includes(query.toLowerCase()) || [...set].some((e) => e.includes(query))),
  );
  return {
    language,
    total: matches.length,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
    keywords: matches
      .slice(offset, offset + limit)
      .map(([keyword, values]) => ({ keyword, emoji: [...values] })),
  };
}
