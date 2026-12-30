import { load } from 'cheerio';

const ORIGIN = 'https://translations.telegram.org';
const STATUSES = ['all', 'source', 'translated', 'untranslated'];
const PAGE_SCAN_LIMIT = 5;

function identifier(value, field) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value)) {
    throw new Error(`A valid Telegram ${field} identifier is required`);
  }
  return value;
}

function absoluteUrl(href) {
  if (!href) return null;
  const url = new URL(href, ORIGIN);
  return url.origin === ORIGIN ? url.href : null;
}

function count(text) {
  const digits = text.trim().replaceAll(',', '').replaceAll(/\s/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

function languageRecord(item) {
  return {
    code: item.lang,
    name: item.name,
    nativeName: item.native_name ?? null,
    isSource: Boolean(item.def ?? item.lang === 'en'),
    url: absoluteUrl(`/${item.lang}/`),
    ...(item.untranslated && { untranslatedByApp: item.untranslated }),
    ...(item.unreleased && { unreleasedByApp: item.unreleased }),
  };
}

export async function listLanguages(client, { query = '' } = {}) {
  let catalog;
  try {
    const result = await client.api('/', 'getLanguages', { lang: 'en' });
    if (Array.isArray(result?.data)) catalog = result.data;
  } catch {
    // The site also publishes its standard language catalog in the search selector.
  }

  let catalogSource = 'languageDirectory';
  if (!catalog?.length) {
    catalogSource = 'searchSelector';
    const $ = load(await client.get('/en/'));
    catalog = $('.tr-search-filter-lang .tr-search-filter-item[data-value]')
      .map((_, el) => ({ lang: $(el).attr('data-value'), name: $(el).text().trim() }))
      .get();
  }

  if (!catalog.length) throw new Error('Telegram did not return its language catalog');
  const needle = query.trim().toLowerCase();
  const languages = catalog
    .filter(
      (item) =>
        typeof item?.lang === 'string' &&
        /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(item.lang) &&
        typeof item.name === 'string',
    )
    .map(languageRecord)
    .filter((item) =>
      [item.code, item.name, item.nativeName].some((value) => value?.toLowerCase().includes(needle)),
    );
  return { languages, catalogSource };
}

function overviewLinks($, selector, parentPath) {
  return $(selector)
    .map((_, element) => {
      const link = $(element);
      const url = absoluteUrl(link.attr('href'));
      if (!url) return null;
      const pathname = new URL(url).pathname;
      if (!pathname.startsWith(parentPath)) return null;
      const id = pathname.slice(parentPath.length).replace(/\/$/, '');
      if (!id || id.includes('/')) return null;
      return { id, caption: link.find('.tr-section-caption, .nav-label').text().trim(), url };
    })
    .get();
}

export async function listApps(client, { language = 'en' } = {}) {
  const path = `/${identifier(language, 'language')}/`;
  const $ = load(await client.get(path));
  if (!$('.tr-section-rows').length) throw new Error(`Telegram language not found: ${language}`);

  const apps = overviewLinks($, '.tr-section-rows a.tr-section', path)
    .filter(({ id }) => id !== 'untranslated')
    .map(({ id, caption, url }) => ({ id, name: caption, url }));
  const emoji = overviewLinks($, '.tr-menu-section[data-menu-section-id="1"] a.tr-menu-item', path).find(
    ({ id }) => id === 'emoji',
  );
  if (emoji && !apps.some(({ id }) => id === 'emoji')) {
    apps.push({ id: emoji.id, name: emoji.caption, url: emoji.url, hasPhraseSections: false });
  }
  return { language, apps };
}

export async function listSections(client, { language, app }) {
  const path = `/${identifier(language, 'language')}/${identifier(app, 'app')}/`;
  const $ = load(await client.get(path));
  if (app === 'emoji' && $('.tr-emoji-keywords').length) {
    return { language, app, stringCount: null, sections: [] };
  }
  if (!$('.tr-sections').length) throw new Error(`Telegram app not found: ${language}/${app}`);

  const sections = overviewLinks($, '.tr-sections a.tr-section', path).map(({ id, caption, url }) => {
    const match = /^(.*?)\s*\(([\d,\s]+)\)$/.exec(caption);
    return { id, name: match?.[1] ?? caption, stringCount: match ? count(match[2]) : null, url };
  });
  return { language, app, stringCount: count($('.tr-header-counter').first().text()), sections };
}

function readText($, element) {
  const value = element.clone();
  value.find('br').replaceWith('\n');
  value.find('img[alt]').each((_, img) => $(img).replaceWith($('<span>').text($(img).attr('alt'))));
  return value.text();
}

function readValue($, block) {
  const forms = block.find('.p-value[data-label]');
  if (forms.length) {
    return Object.fromEntries(
      forms
        .map((_, node) => {
          const form = $(node);
          return [[form.attr('data-label'), readText($, form.find('.value').first())]];
        })
        .get(),
    );
  }
  const value = block.find('.value').first();
  return value.length ? readText($, value) : null;
}

function readSuggestion($, block) {
  const link = block.find('a[data-suggestion-id]').first();
  return {
    id: link.attr('data-suggestion-id') ?? null,
    text: readValue($, block),
    url: absoluteUrl(link.attr('href')),
  };
}

function readRows($, rows) {
  return rows
    .map((_, element) => {
      const row = $(element);
      const language = row.attr('data-lang');
      const app = row.attr('data-langpack');
      const section = row.attr('data-section');
      const key = row.attr('data-key');
      if (!language || !app || !section || !key) return null;
      const sourceText = readValue($, row.find('.tr-value-default').first());
      const current = row.find('.tr-value-suggestions > .tr-value').first();
      const primary = current.length ? readSuggestion($, current) : null;
      const explicitlyUntranslated =
        section === 'untranslated' || row.find('.tr-value-untranslated').length > 0;
      const applied = explicitlyUntranslated ? null : primary;
      const suggestions = row
        .find('.tr-value-suggestion')
        .map((_, node) => readSuggestion($, $(node)))
        .get();
      if (explicitlyUntranslated && primary?.text != null) suggestions.unshift(primary);
      let status = 'untranslated';
      if (language === 'en') status = 'source';
      else if (applied?.text != null) status = 'translated';

      return {
        language,
        app,
        section,
        key,
        status,
        sourceText,
        translation: applied?.text ?? null,
        appliedSuggestionId: applied?.id ?? null,
        suggestions,
        hasBindings: row.find('.has-binding').length > 0,
        screenshotUrl: absoluteUrl(row.find('.tr-value-photo[href]').first().attr('href')),
        url: absoluteUrl(row.attr('data-href')),
      };
    })
    .get();
}

function encodeCursor(path, status, position, total) {
  return Buffer.from(JSON.stringify({ path, status, position, total })).toString('base64url');
}

function decodeCursor(cursor, path, status) {
  try {
    if (typeof cursor !== 'string' || cursor.length > 8192 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) {
      throw new Error();
    }
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const { position, total } = parsed;
    if (
      parsed.path !== path ||
      parsed.status !== status ||
      !Number.isSafeInteger(position.offset) ||
      position.offset < 0 ||
      !Number.isSafeInteger(position.skip) ||
      position.skip < 0 ||
      (position.offsetData !== undefined && typeof position.offsetData !== 'string') ||
      (total !== null && (!Number.isSafeInteger(total) || total < 0))
    )
      throw new Error();
    return parsed;
  } catch {
    throw new Error('Use a cursor returned for this exact Telegram listing and filter');
  }
}

async function readPageResponse(request) {
  try {
    return await request();
  } catch (error) {
    if (!/^Telegram returned HTTP 50[0234]$/.test(error.message)) throw error;
    return request();
  }
}

async function readPage(client, path, position, missingMessage) {
  let html;
  if (position.offset) {
    const { offset, offsetData } = position;
    const result = await readPageResponse(() =>
      client.post(path, {
        offset,
        ...(offsetData !== undefined && { offset_data: offsetData }),
        more: 1,
      }),
    );
    html = result?.more_html;
    if (typeof html !== 'string') throw new Error('Telegram did not return the next phrase page');
  } else {
    html = await readPageResponse(() => client.get(path));
  }

  const $ = load(html);
  const container = position.offset ? $.root() : $('.tr-keys.load-more-container').first();
  if (!container.length) throw new Error(missingMessage);

  const button = container.find('.tr-load-more[data-offset]').first();
  const offset = Number(button.attr('data-offset'));
  const next = Number.isSafeInteger(offset) &&
    offset > position.offset && {
      offset,
      offsetData: button.attr('data-offset-data'),
      skip: 0,
    };
  return {
    rows: readRows($, container.find('.tr-key-row[data-key]')),
    next: next || null,
    total: count($('.tr-header-counter').first().text()),
  };
}

async function paginate(
  client,
  path,
  { cursor, limit = 30, status = 'all' },
  missingMessage = 'Telegram phrase listing not found',
  exactSource,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Limit must be an integer from 1 to 100');
  }
  if (!STATUSES.includes(status)) throw new Error(`Status must be one of ${STATUSES.join(', ')}`);

  const filter = exactSource ? status + ':exact' : status;
  const start =
    cursor === undefined
      ? { position: { offset: 0, skip: 0 }, total: null }
      : decodeCursor(cursor, path, filter);
  let { position, total } = start;
  const strings = [];
  for (let pageNumber = 0; position && pageNumber < PAGE_SCAN_LIMIT; pageNumber += 1) {
    const page = await readPage(client, path, position, missingMessage);
    if (!position.offset) total = page.total ?? page.rows.length;
    let index = position.skip;
    while (index < page.rows.length && strings.length < limit) {
      const row = page.rows[index++];
      if (exactSource && row.sourceText !== exactSource) continue;
      if (status === 'all' || row.status === status) strings.push(row);
    }
    position = index < page.rows.length ? { ...position, skip: index } : page.next;
    if (strings.length === limit) break;
  }

  return {
    strings,
    total: !exactSource && status === 'all' ? total : null,
    hasMore: Boolean(position),
    nextCursor: position ? encodeCursor(path, filter, position, total) : null,
    url: absoluteUrl(path),
  };
}

export async function listStrings(client, { language, app, section, ...options }) {
  const path = `/${identifier(language, 'language')}/${identifier(app, 'app')}/${identifier(section, 'section')}/`;
  return paginate(client, path, options);
}

export async function listUntranslated(client, { language, cursor, limit }) {
  const path = `/${identifier(language, 'language')}/untranslated/`;
  return paginate(
    client,
    path,
    { cursor, limit },
    'Telegram untranslated listing is unavailable for this language or session',
  );
}

// Only transform explicit search queries. Never rewrite results or submitted text.
const latinLetters = new Map(Array.from('АВСЕНКМОРТХаеорсхуіј', (letter, i) =>
  [letter, 'ABCEHKMOPTXaeopcxyij'[i]]));

export async function searchStrings(client, {
  query, language = 'en', app, where = 'all', latinCounterpart = false, ...options
}) {
  if (typeof query !== 'string' || !query.trim()) throw new Error('A search query is required');
  if (!['all', 'key', 'text'].includes(where)) throw new Error('Search must be in all, key, or text');

  let exactSource;
  if (latinCounterpart) {
    if (where === 'key') throw Error('Counterpart search requires source text.');
    where = 'text';
    exactSource = Array.from(query.trim(), (letter) => latinLetters.get(letter) ?? letter).join('');
  }
  const params = new URLSearchParams();
  if (app !== undefined) params.set('lang_pack', identifier(app, 'app'));
  if (where !== 'all') params.set('where', where);
  params.set('query', exactSource ?? query.trim());
  return paginate(client, `/${identifier(language, 'language')}/search?${params}`, options, undefined, exactSource);
}
