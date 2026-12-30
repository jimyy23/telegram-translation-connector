import assert from 'node:assert/strict';
import test from 'node:test';
import { getString, parseDetail } from '../src/detail.js';

const path = '/zh-hans/ios/unsorted/Example.Count';
const canonicalPath = '/zh-hans/ios/general/Example.Count';
const url = 'https://translations.telegram.org' + canonicalPath;
const comment = (id, text) => `
  <div class="key-suggestion-comment-wrap js-comment-wrap" data-comment-id="${id}">
    <div class="comment-head">
      <span class="comment-author"><span dir="auto">Reader</span></span>
      <span class="comment-date">Aug 21, 2022 at 08:30</span>
    </div>
    <div class="comment-text">${text}</div>
  </div>`;

const html = `
  <div class="tr-key-full-block js-key-data" data-lang="zh-hans" data-langpack="ios" data-section="general" data-key="Example.Count">
    <h3 class="tr-header"><a class="tr-back" href="/zh-hans/ios/general/"></a>Example.Count
      <div class="binding-items">
        <a class="binding-item binding-item-current" href="${canonicalPath}">iOS</a>
        <a class="binding-item" data-langpack="macos" data-key="Example" href="/zh-hans/macos/unsorted/Example">macOS</a>
      </div>
    </h3>
    <div class="key-screenshots-wrap">
      <a class="screenshot-thumb" href="/screenshots/1/phrase/Example.Count" style="background-image:url('https://telegra.ph/example.jpg')">
        <div class="screenshot-key" data-key="Example.Count" data-coordinates="0.1,0.2,0.3,0.4"></div>
      </a>
    </div>
    <div class="key-default-sections"><div class="sections-group"><a href="/zh-hans/ios/general/">General</a></div></div>
    <div class="key-default">
      <div class="key-description">Shown in the list</div>
      <div class="key-default-value"><span class="pluralized"><span class="p-value" data-label="one"><span class="value">1 item</span></span><span class="p-value" data-label="other"><span class="value"><mark class="token">%@</mark> items<br>remaining</span></span></span></div>
      <div class="key-default-info"><span class="key-chars-count">18</span></div>
    </div>
    <div class="key-history-wrap"></div>
    <div class="key-suggestions">
      <div class="key-suggestion-wrap key-suggestion-applied" data-suggestion-id="3">
        <div class="key-status-labels"><span class="key-status key-status-applied">Applied</span></div>
        <div class="key-suggestion-value"><span class="p-value" data-label="other"><span class="value" data-p="5" data-value="还有 %@ 项"><mark class="token">%@</mark> 项</span></span></div>
        <div class="key-chars-count">7/18</div>
        <div class="key-suggestion-counters liked"><a class="key-suggestion-like">5</a><a class="key-suggestion-dislike">2</a><a class="key-suggestion-comment">2</a></div>
        <div class="key-suggestion-info">
          <span class="translation-author"><a href="/people/example">First translator</a></span>
          <time class="translation-date" datetime="2022-08-20T15:00:00Z">Aug 20, 2022 at 15:00</time>
        </div>
        <div class="key-suggestion-comments">
          <div class="comments-show-all-wrap"><span class="comments-show-all">Show all 2 comments</span></div>
          ${comment(7, 'One<br>two')}
        </div>
      </div>
      <div class="key-suggestion-wrap" data-suggestion-id="1">
        <div class="key-status-labels"><span class="key-status key-status-applied">Applied</span></div>
        <div class="key-suggestion-value"><span class="p-value"><span class="value" data-value="旧版本"><del>removed</del><ins>旧版本</ins></span></span></div>
      </div>
    </div>
    <form class="add-suggestion-form">
      <div class="form-group"><label>Other</label><div class="key-add-suggestion-field" data-name="lang_value5" data-value="还有 %@ 项" data-tokens="%@"></div></div>
      <div class="chars-count" data-length="18"></div>
    </form>
  </div>`;

test('parses source and plural forms, selected translation, history status and page metadata', () => {
  const detail = parseDetail(html, path);
  assert.equal(detail.url, url);
  assert.equal(detail.path, canonicalPath);
  assert.equal(detail.language, 'zh-hans');
  assert.equal(detail.platform, 'ios');
  assert.equal(detail.section, 'general');
  assert.equal(detail.description, 'Shown in the list');
  assert.deepEqual(detail.source.forms, [
    { pluralCategory: 'one', pluralIndex: null, text: '1 item', tokens: [] },
    { pluralCategory: 'other', pluralIndex: null, text: '%@ items\nremaining', tokens: ['%@'] },
  ]);
  assert.equal(detail.source.text, '%@ items\nremaining');
  assert.equal(detail.source.characterCount, 18);
  assert.equal(detail.currentTranslation.id, 3);
  assert.equal(detail.currentTranslation.text, '还有 %@ 项');
  assert.equal(detail.currentTranslation.author, 'First translator');
  assert.equal(detail.currentTranslation.authorUrl, 'https://translations.telegram.org/people/example');
  assert.equal(detail.currentTranslation.date, 'Aug 20, 2022 at 15:00');
  assert.equal(detail.currentTranslation.dateTime, '2022-08-20T15:00:00Z');
  assert.equal(detail.currentTranslation.referenceCharacterCount, 18);
  assert.equal(detail.currentTranslation.viewerVote, 'like');
  assert.equal(detail.currentTranslation.likes, 5);
  assert.equal(detail.currentTranslation.dislikes, 2);
  assert.equal(detail.currentTranslation.commentsComplete, false);
  assert.equal(detail.currentTranslation.comments[0].text, 'One\ntwo');
  assert.equal(detail.currentTranslation.comments[0].url, url + '#comment3_7');
  assert.equal(detail.suggestions[1].applied, false);
  assert.equal(detail.suggestions[1].text, '旧版本');
  assert.equal(detail.historyLoaded, false);
  assert.deepEqual(detail.suggestionForm.fields[0], {
    name: 'lang_value5',
    label: 'Other',
    pluralIndex: 5,
    value: '还有 %@ 项',
    tokens: '%@',
  });
  assert.equal(detail.sections[0].label, 'General');
  assert.equal(detail.bindings[1].platform, 'macos');
  assert.equal(detail.screenshots[0].imageUrl, 'https://telegra.ph/example.jpg');
  assert.deepEqual(detail.screenshots[0].highlights[0].coordinates, [0.1, 0.2, 0.3, 0.4]);
});

test('reads version history and fetches only incomplete comment threads', async () => {
  const calls = [];
  const client = {
    async get(input) {
      assert.equal(input, path);
      return html;
    },
    async api(input, method, params) {
      assert.equal(input, path);
      calls.push([method, params]);
      if (method === 'getKeyHistory') {
        return {
          history_html: `
          <div class="key-history"><div class="tr-key-history-row">
            <div class="key-history-value"><span class="p-value"><span class="value">Older version</span></span></div>
            <div class="key-history-info"><span class="translation-author">Original translator</span>
              <span class="translation-date">Jul 21, 2022 at 01:23</span><span class="key-history-lang">English</span>
            </div>
          </div></div>`,
        };
      }
      return { comments: 2, comments_html: comment(6, 'Earlier') + comment(7, 'One<br>two') };
    },
  };
  const detail = await getString(client, { path });
  assert.deepEqual(calls, [
    ['getKeyHistory', { lang: 'zh-hans', lang_pack: 'ios', lang_key: 'Example.Count' }],
    [
      'suggestionGetComments',
      { lang: 'zh-hans', lang_pack: 'ios', lang_key: 'Example.Count', section: 'general', suggestion_id: 3 },
    ],
  ]);
  assert.equal(detail.historyLoaded, true);
  assert.equal(detail.history[0].text, 'Older version');
  assert.equal(detail.history[0].author, 'Original translator');
  assert.equal(detail.history[0].language, 'English');
  assert.equal(detail.currentTranslation.commentsComplete, true);
  assert.deepEqual(
    detail.currentTranslation.comments.map((item) => item.id),
    [6, 7],
  );
  assert.deepEqual(detail.warnings, []);
});

test('preserves available data when the optional requests fail or are disabled', async () => {
  let calls = 0;
  const client = {
    get: async () => html,
    async api(_, method) {
      calls += 1;
      if (method === 'getKeyHistory') return { error: 'History is temporarily unavailable.' };
      throw new Error('Request timed out.');
    },
  };
  const failed = await getString(client, { path });
  assert.equal(failed.historyLoaded, false);
  assert.equal(failed.currentTranslation.comments.length, 1);
  assert.deepEqual(failed.warnings, [
    'Version history could not be loaded. History is temporarily unavailable.',
    'Comments for translation 3 could not be loaded. Request timed out.',
  ]);
  const disabled = await getString(client, { path, history: false, comments: false });
  assert.deepEqual(disabled.warnings, []);
  assert.equal(disabled.currentTranslation.commentCount, 2);
  assert.equal(calls, 2);
});

test('rejects a page without string detail markup', () => {
  assert.throws(
    () => parseDetail('<h1>Translations</h1>', path),
    /did not return a translation string detail page/,
  );
});

test('Untranslated can flag an applied translation after a source correction', () => {
  const path = '/zh-hans/ios/untranslated/Settings.Privacy.ReadTimePremiumActive';
  const marker = '<span class="tr-value-untranslated"></span>';
  const page = `
    <div class="tr-key-full-block" data-lang="zh-hans" data-langpack="ios"
         data-section="settings" data-key="Settings.Privacy.ReadTimePremiumActive">
      <div class="key-default diff-wrap">
        <div class="key-default-value">${marker}<span class="p-value"><span class="value">Sub<ins>s</ins>cribed to Telegram Premium</span></span></div>
        <div class="key-default-info"><span class="diff-btn"></span></div>
      </div>
      <div class="key-suggestions">
        <div class="key-suggestion-wrap key-suggestion-applied" data-suggestion-id="1">
          <div class="key-suggestion-value"><span class="p-value"><span class="value">订阅 Telegram 高级版</span></span></div>
        </div>
      </div>
    </div>`;
  const detail = parseDetail(page, path);
  assert.equal(detail.status, 'translated');
  assert.equal(detail.source.untranslated, true);
  assert.equal(detail.source.text, 'Subscribed to Telegram Premium');
  assert.equal(detail.currentTranslation.text, '订阅 Telegram 高级版');
  assert.equal(detail.reviewStatus, 'source_changed');
  assert.equal(parseDetail(page.replace(marker, ''), path).reviewStatus, 'applied');
  assert.equal(parseDetail(page.replace('<ins>s</ins>', 's'), path).reviewStatus, 'flagged');
  assert.equal(parseDetail(page.replace('key-suggestion-applied', ''), path).reviewStatus, 'missing');
  assert.equal(parseDetail(page.replace('data-lang="zh-hans"', 'data-lang="en"'), path).reviewStatus, 'source');
});
