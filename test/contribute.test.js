import assert from 'node:assert/strict';
import test from 'node:test';
import { withdrawSuggestion, commentOnSuggestion, suggestTranslation, voteOnSuggestion } from '../src/contribute.js';

const path = '/es/android/chat_list/Example';
const params = { lang: 'es', lang_pack: 'android', section: 'chat_list', lang_key: 'Example' };

function fixture({ plural = false, guest = false, voteClass = '', result } = {}) {
  const calls = [];
  const fields = plural
    ? '<div data-name="lang_value1" data-tokens="%d" class="key-add-suggestion-field"></div><div data-name="lang_value5" class="key-add-suggestion-field"></div>'
    : '<div data-name="lang_value" data-tokens="%s" class="key-add-suggestion-field"></div>';
  const html = `
    <div class="tr-key-full-block" data-lang="es" data-langpack="android" data-section="chat_list" data-key="Example">
      <div class="key-default-value">
        <span class="p-value"><span class="value"><mark>%s</mark><br>Source</span></span>
      </div>
      <div class="key-suggestion-wrap key-suggestion-applied" data-suggestion-id="3">
        <div class="key-suggestion-value">
          <span class="p-value"><span class="value" data-value="%s &amp; más">%s <del>menos</del><ins>&amp; más</ins></span></span>
        </div>
        <div class="key-suggestion-counters ${voteClass}">
          <a class="key-suggestion-like"></a><a class="key-suggestion-dislike"></a>
        </div>
        <form class="comment-form"><textarea name="text"></textarea></form>
      </div>
      <form class="add-suggestion-form">${fields}</form>
    </div>
    <script>ajInit({"unauth":${guest}});</script>
  `;
  const client = {
    async get(requestPath) {
      calls.push({ requestPath });
      return html;
    },
    async api(requestPath, method, payload) {
      calls.push({ requestPath, method, payload });
      return result;
    },
  };
  return { client, calls };
}

test('suggestion preview preserves text and never posts', async () => {
  const { client, calls } = fixture({ guest: true });
  const preview = await suggestTranslation(client, { path, text: '  %s\nSugerencia  ' });
  assert.equal(preview.status, 'preview');
  assert.equal(preview.text, '  %s\nSugerencia  ');
  assert.equal(preview.source, '%s\nSource');
  assert.equal(preview.currentTranslation, '%s & más');
  assert.equal(preview.placeholderTokens, '%s');
  assert.deepEqual(calls, [{ requestPath: path }]);
});

test('confirmed singular suggestion submits the page metadata without applying the translation', async () => {
  const { client, calls } = fixture({ result: { suggestion_id: 8 } });
  const result = await suggestTranslation(client, {
    path: 'https://translations.telegram.org/es/android/phrase/Example#add-translation',
    text: '%s Nuevo',
    confirm: true,
  });
  assert.deepEqual(calls, [
    { requestPath: '/es/android/phrase/Example' },
    { requestPath: path, method: 'addSuggestion', payload: { ...params, apply: 0, lang_value: '%s Nuevo' } },
  ]);
  assert.equal(result.status, 'submitted');
  assert.equal(result.url, 'https://translations.telegram.org' + path + '#translation8');
});

test('Telegram plural fields determine the exact categories and posted indexes', async () => {
  const { client, calls } = fixture({
    plural: true,
    result: {
      suggestion_html: '<div class="key-suggestion-wrap" data-suggestion-id="21"></div>',
    },
  });
  await assert.rejects(
    suggestTranslation(client, { path, plurals: { one: '%d uno', few: '%d pocos' }, confirm: true }),
    /one, other/,
  );
  const result = await suggestTranslation(client, {
    path,
    plurals: { one: '%d uno', other: '%d otros' },
    confirm: true,
  });
  assert.equal(result.suggestionId, '21');
  assert.deepEqual(calls, [
    { requestPath: path },
    { requestPath: path },
    {
      requestPath: path,
      method: 'addSuggestion',
      payload: {
        ...params,
        apply: 0,
        'lang_value[1]': '%d uno',
        'lang_value[5]': '%d otros',
      },
    },
  ]);
});

test('comments use the suggestion on the phrase and preserve message content', async () => {
  const { client, calls } = fixture({ result: { comments: 2, comments_html: '<div>Comments</div>' } });
  const text = 'Revisé la traducción.\n¡Gracias!';
  const draft = await commentOnSuggestion(client, { path: path + '#comment3_5', text });
  assert.equal(draft.status, 'preview');
  assert.equal(draft.suggestionId, '3');

  await assert.rejects(
    commentOnSuggestion(client, {
      path: path + '#translation3',
      suggestionId: '4',
      text,
      confirm: true,
    }),
    /differs from/,
  );
  const result = await commentOnSuggestion(client, { path, suggestionId: 3, text, confirm: true });
  assert.equal(result.status, 'submitted');
  assert.equal(result.comments, 2);
  assert.deepEqual(
    calls.filter((call) => call.method),
    [{ requestPath: path, method: 'suggestionAddComment', payload: { ...params, suggestion_id: '3', text } }],
  );
});

test('votes set the requested state and skip POST for the same existing vote', async () => {
  const { client, calls } = fixture({
    voteClass: 'liked',
    result: { likes: 1, dislikes: 2, state: 'disliked' },
  });
  const suggestionPath = path + '#translation3';
  const draft = await voteOnSuggestion(client, { path: suggestionPath, vote: 'dislike' });
  assert.equal(draft.status, 'preview');
  assert.equal(draft.currentVote, 'like');

  const unchanged = await voteOnSuggestion(client, { path: suggestionPath, vote: 'like', confirm: true });
  assert.equal(unchanged.status, 'unchanged');

  const result = await voteOnSuggestion(client, { path: suggestionPath, vote: 'dislike', confirm: true });
  assert.equal(result.status, 'submitted');
  assert.equal(result.dislikes, 2);
  assert.deepEqual(
    calls.filter((call) => call.method),
    [{ requestPath: path, method: 'dislikeSuggestion', payload: { ...params, suggestion_id: '3' } }],
  );
});

test('a clear vote uses Telegram’s unlike action for an existing dislike', async () => {
  const { client, calls } = fixture({ voteClass: 'disliked', result: { likes: 0, dislikes: 0, state: '' } });
  const result = await voteOnSuggestion(client, { path, suggestionId: '3', vote: 'clear', confirm: true });
  assert.equal(result.status, 'submitted');
  assert.equal(calls[1].method, 'unlikeSuggestion');
});

test('a guest can preview a clear vote but cannot submit or get an authenticated no-op', async () => {
  const { client, calls } = fixture({ guest: true });
  const args = { path, suggestionId: '3', vote: 'clear' };
  const draft = await voteOnSuggestion(client, args);
  assert.equal(draft.currentVote, null);
  await assert.rejects(voteOnSuggestion(client, { ...args, confirm: true }), /Sign in/);
  assert.equal(calls.filter((call) => call.method).length, 0);
});

test('unknown phrase, missing suggestion, off-site URL, and ambiguous confirmation are rejected', async () => {
  const { client, calls } = fixture();
  await assert.rejects(
    suggestTranslation(client, { path: path.replace('Example', 'Another'), text: 'A' }),
    /requested translation phrase/,
  );
  await assert.rejects(
    commentOnSuggestion(client, { path, suggestionId: '4', text: 'A', confirm: true }),
    /was not found/,
  );
  await assert.rejects(
    suggestTranslation(client, { path: 'https://example.com' + path, text: 'A' }),
    /translations.telegram.org/,
  );
  await assert.rejects(suggestTranslation(client, { path, text: 'A', confirm: 'true' }), /confirm: true/);
  assert.deepEqual(calls, [{ requestPath: path.replace('Example', 'Another') }, { requestPath: path }]);
});

test('server errors and ambiguous responses do not report success', async () => {
  const args = { path, text: '%s Nuevo', confirm: true };
  await assert.rejects(
    suggestTranslation(fixture({ result: { error: 'Translation already exists' } }).client, args),
    /Translation already exists/,
  );
  await assert.rejects(
    suggestTranslation(fixture({ result: {} }).client, args),
    /did not confirm a suggestion ID/,
  );
});

test('withdrawal rechecks the signed-in author and delete control before targeting one suggestion', async () => {
  const { client, calls } = fixture({ result: { ok: true } });
  const html = '<div class="header-user-item"><span class="header-auth-name">Me</span></div>' +
    (await client.get(path)).replace(' key-suggestion-applied', '').replace(
      '<div class="key-suggestion-counters',
      '<div class="key-suggestion-info"><a class="key-suggestion-delete"></a>' +
      '<span class="translation-author">Me</span></div><div class="key-suggestion-counters',
    );
  const args = { path: path + '#translation3' };
  client.get = async () => html;
  const preview = await withdrawSuggestion(client, args);
  assert.equal(preview.status, 'preview');
  assert.equal(preview.suggestion, '%s & más');
  for (const denied of [
    html.replace('key-suggestion-delete', 'key-suggestion-edit'),
    html.replace('author">Me', 'author">Other'),
    html.replace('key-suggestion-wrap', 'key-suggestion-wrap key-suggestion-applied'),
    html.replace('key-suggestion-wrap', 'key-suggestion-wrap key-suggestion-deleted'),
    html.replace('"unauth":false', '"unauth":true'),
    html + '<div class="header-user-item"><span class="header-auth-name">Me</span></div>',
  ]) {
    client.get = async () => denied;
    await assert.rejects(withdrawSuggestion(client, { ...args, confirm: true }), /Cannot verify/);
  }
  client.get = async () => html;
  await assert.rejects(withdrawSuggestion(client, { ...args, confirm: 'true' }), /confirm/);
  await assert.rejects(withdrawSuggestion(client, { ...args, suggestionId: 4, confirm: true }), /differs/);
  assert.equal(calls.length, 1);
  assert.equal((await withdrawSuggestion(client, { ...args, confirm: true })).status, 'withdrawn');
  assert.deepEqual(calls[1], { requestPath: path, method: 'suggestionDelete', payload: { ...params, suggestion_id: '3' } });
  client.api = async () => ({});
  await assert.rejects(withdrawSuggestion(client, { ...args, confirm: true }), /did not confirm/);
});
