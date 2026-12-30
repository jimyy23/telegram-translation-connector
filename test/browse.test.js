import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  listApps,
  listLanguages,
  listSections,
  listStrings,
  listUntranslated,
  searchStrings,
} from '../src/browse.js';

const SITE = 'https://translations.telegram.org';
const scope = { language: 'es', app: 'android', section: 'login' };
const scopePath = '/es/android/login/';

function row(key, suggestion = '', value = 'English text', applied = '') {
  const href = `${scopePath}${key}`;
  return `<div class="tr-key-row" data-href="${href}" data-key="${key}"
      data-lang="es" data-langpack="android" data-section="login">
      <a class="tr-value-photo" href="/screenshots/1/phrase/${key}"></a>
      <div class="tr-value-body">
        <span class="has-binding binding"></span>
        <div class="tr-value-default">${value === 'English text' ? `<span class="value">${value}</span>` : value}</div>
        <div class="tr-value-suggestions">${applied}${suggestion}</div>
      </div>
    </div>`;
}

function phrasePage(rows, more = '', total = 0) {
  return `<span class="tr-header-counter">${total}</span>
    <section class="tr-keys load-more-container">${rows}${more}</section>`;
}

test('language catalog includes identifiers and supports native-name queries', async () => {
  const client = {
    async api(path, method, parameters) {
      assert.equal(path, '/');
      assert.equal(method, 'getLanguages');
      assert.deepEqual(parameters, { lang: 'en' });
      return {
        data: [
          { lang: 'en', name: 'English', native_name: 'English', def: true },
          { lang: 'es', name: 'Spanish', native_name: 'Español', untranslated: { ios: 12 } },
        ],
      };
    },
  };

  const result = await listLanguages(client, { query: 'ESPAÑOL' });
  assert.deepEqual(result, {
    catalogSource: 'languageDirectory',
    languages: [
      {
        code: 'es',
        name: 'Spanish',
        nativeName: 'Español',
        isSource: false,
        url: `${SITE}/es/`,
        untranslatedByApp: { ios: 12 },
      },
    ],
  });
});

test('language catalog falls back to the search selector after a rejected API call', async () => {
  const client = {
    async api() {
      throw new Error('HTTP 403');
    },
    async get(path) {
      assert.equal(path, '/en/');
      return `<div class="tr-search-filter-lang">
        <a class="tr-search-filter-item" data-value="en">English</a>
        <a class="tr-search-filter-item" data-value="zh-hans">Chinese (Simplified)</a>
      </div>`;
    },
  };

  const result = await listLanguages(client, { query: 'zh-' });
  assert.deepEqual(result, {
    catalogSource: 'searchSelector',
    languages: [
      {
        code: 'zh-hans',
        name: 'Chinese (Simplified)',
        nativeName: null,
        isSource: false,
        url: `${SITE}/zh-hans/`,
      },
    ],
  });
});

test('app and section overviews use the browse grid and preserve counts', async () => {
  const languageHtml = `<nav><div class="tr-menu-section" data-menu-section-id="1">
    <a class="tr-menu-item" href="/es/emoji"><span class="nav-label">Emoji</span></a>
    </div></nav>
    <section class="tr-section-rows">
      <a class="tr-section" href="/es/android/"><div class="tr-section-caption">Android</div></a>
      <a class="tr-section" href="/es/untranslated/"><div class="tr-section-caption">Untranslated</div></a>
    </section>`;
  const appHtml = `<span class="tr-header-counter">1,220</span><section class="tr-sections">
    <a class="tr-section" href="/es/android/login/"><div class="tr-section-caption">Log In (1,220)</div></a>
    <a class="tr-section" href="/es/android/calls/"><div class="tr-section-caption">Calls (0)</div></a>
    </section>`;
  const pages = {
    '/es/': languageHtml,
    '/es/android/': appHtml,
    '/es/emoji/': '<div class="tr-emoji-keywords"></div>',
  };
  const client = {
    async get(path) {
      return pages[path];
    },
  };

  assert.deepEqual(await listApps(client, { language: 'es' }), {
    language: 'es',
    apps: [
      { id: 'android', name: 'Android', url: `${SITE}/es/android/` },
      { id: 'emoji', name: 'Emoji', url: `${SITE}/es/emoji`, hasPhraseSections: false },
    ],
  });
  assert.deepEqual(await listSections(client, { language: 'es', app: 'emoji' }), {
    language: 'es',
    app: 'emoji',
    stringCount: null,
    sections: [],
  });
  assert.deepEqual(await listSections(client, { language: 'es', app: 'android' }), {
    language: 'es',
    app: 'android',
    stringCount: 1220,
    sections: [
      { id: 'login', name: 'Log In', stringCount: 1220, url: `${SITE}${scopePath}` },
      { id: 'calls', name: 'Calls', stringCount: 0, url: `${SITE}/es/android/calls/` },
    ],
  });
});

test('phrase rows preserve plural forms, breaks, decoded tokens, and individual suggestions', async () => {
  const applied = `<div class="tr-value"><a data-suggestion-id="7" href="${scopePath}Count#translation7">
    <span class="pluralized">
      <span class="p-value" data-label="one"><span class="value">Uno</span></span>
      <span class="p-value" data-label="other"><span class="value"><mark>%d</mark> mensajes</span></span>
    </span></a></div>`;
  const suggestion = `<div class="tr-value-suggestion">
    <a href="${scopePath}Count#translation9" data-suggestion-id="9">
      <span class="value">¿Cuántos? &amp; ¿Dónde?<br>Uno &lt; Dos</span>
    </a></div>`;
  const source = `<span class="pluralized">
    <span class="p-value" data-label="one"><span class="value">One<br>message</span></span>
    <span class="p-value" data-label="other"><span class="value">%d messages</span></span>
    </span>`;
  const client = {
    async get() {
      return phrasePage(row('Count', suggestion, source, applied), '', 1);
    },
  };
  const {
    strings: [result],
    hasMore,
  } = await listStrings(client, scope);

  assert.equal(hasMore, false);
  assert.deepEqual(result, {
    ...scope,
    key: 'Count',
    status: 'translated',
    sourceText: { one: 'One\nmessage', other: '%d messages' },
    translation: { one: 'Uno', other: '%d mensajes' },
    appliedSuggestionId: '7',
    suggestions: [
      { id: '9', text: '¿Cuántos? & ¿Dónde?\nUno < Dos', url: `${SITE}${scopePath}Count#translation9` },
    ],
    hasBindings: true,
    screenshotUrl: `${SITE}/screenshots/1/phrase/Count`,
    url: `${SITE}${scopePath}Count`,
  });
});

test('pagination resumes within pages and crosses upstream page boundaries', async () => {
  const more = '<div class="tr-load-more" data-offset="2" data-offset-data="anchor"></div>';
  const client = {
    async get(path) {
      assert.equal(path, scopePath);
      return phrasePage(row('One') + row('Two'), more, 4);
    },
    async post(path, params) {
      assert.equal(path, scopePath);
      assert.deepEqual(params, { offset: 2, offset_data: 'anchor', more: 1 });
      return { more_html: row('Three') + row('Four') };
    },
  };

  const first = await listStrings(client, { ...scope, limit: 1 });
  assert.deepEqual(
    first.strings.map(({ key }) => key),
    ['One'],
  );
  const second = await listStrings(client, { ...scope, cursor: first.nextCursor, limit: 2 });
  assert.deepEqual(
    second.strings.map(({ key }) => key),
    ['Two', 'Three'],
  );
  assert.equal(second.total, 4);
  const third = await listStrings(client, { ...scope, cursor: second.nextCursor, limit: 2 });
  assert.deepEqual(
    third.strings.map(({ key }) => key),
    ['Four'],
  );
  assert.equal(third.nextCursor, null);
  await assert.rejects(
    listStrings(client, { ...scope, cursor: first.nextCursor, status: 'translated' }),
    /exact Telegram listing/,
  );
});

test('search forwards Telegram query parameters and filters by translation status', async () => {
  const client = {
    async get(url) {
      assert.equal(url, '/es/search?lang_pack=android&where=key&query=Whats+%26+New');
      const applied =
        '<div class="tr-value"><a data-suggestion-id="1"><span class="value">Hola</span></a></div>';
      return phrasePage(row('One') + row('Two', '', 'English text', applied), '', 2);
    },
  };
  const result = await searchStrings(client, {
    language: 'es',
    app: 'android',
    where: 'key',
    status: 'untranslated',
    query: 'Whats & New',
  });

  assert.deepEqual(
    result.strings.map(({ key, status }) => [key, status]),
    [['One', 'untranslated']],
  );
  assert.equal(result.total, null);
});

test('empty supported sections are distinguished from redirects to another page', async () => {
  const client = {
    async get() {
      return phrasePage('<div class="tr-key-row-empty">No phrases in section</div>');
    },
  };
  const result = await listStrings(client, scope);
  assert.deepEqual(result.strings, []);
  assert.equal(result.total, 0);
  await assert.rejects(
    listStrings({ get: async () => '<main>Translations</main>' }, scope),
    /listing not found/,
  );
  await assert.rejects(listStrings(client, { ...scope, section: '../recent' }), /section identifier/);
});

test('untranslated listing preserves pending suggestions and retries a transient HTTP error', async () => {
  let attempts = 0;
  const client = {
    async get(path) {
      assert.equal(path, '/es/untranslated/');
      attempts += 1;
      if (attempts === 1) throw new Error('Telegram returned HTTP 500');
      const pending =
        '<div class="tr-value"><a data-suggestion-id="1"><span class="value">Hola</span></a></div>';
      const source = '<span class="tr-value-untranslated"></span><span class="value">Hello</span>';
      return phrasePage(
        row('One', '', source, pending).replace('data-section="login"', 'data-section="untranslated"'),
        '',
        1,
      );
    },
  };
  const result = await listUntranslated(client, { language: 'es' });
  assert.equal(attempts, 2);
  assert.equal(result.total, 1);
  assert.equal(result.strings[0].status, 'untranslated');
  assert.equal(result.strings[0].translation, null);
  assert.equal(result.strings[0].suggestions[0].text, 'Hola');
  await assert.rejects(
    listUntranslated({ get: async () => '<main>Translations</main>' }, { language: 'es' }),
    /untranslated listing is unavailable/,
  );
});

test('opt-in Latin counterpart search maps Cyrillic С and filters exact sources before paging', async () => {
  const client = {
    async get(url) {
      if (url.endsWith('query=%D0%A1ancel')) return phrasePage('');
      assert.equal(url, '/es/search?where=text&query=Cancel');
      const item = (key, value) => row(key, '', '<span class="value">' + value + '</span>');
      return phrasePage(item('A', 'Cancel now') + item('B', 'Cancel') + item('C', 'Cancel'));
    },
  };
  const args = { language: 'es', query: '\u0421ancel', limit: 1 };
  assert.deepEqual((await searchStrings(client, args)).strings, []);
  const exact = { ...args, latinCounterpart: true };
  const first = await searchStrings(client, exact);
  assert.equal(first.strings[0].key, 'B');
  assert.equal(first.total, null);
  const next = await searchStrings(client, { ...exact, cursor: first.nextCursor });
  assert.equal(next.strings[0].key, 'C');
  await assert.rejects(searchStrings(client, {
    language: 'es', query: 'Cancel', where: 'text', cursor: first.nextCursor,
  }), /cursor/);
});
