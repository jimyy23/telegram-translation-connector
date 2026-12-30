import { load } from 'cheerio';

const origin = 'https://translations.telegram.org';
const pluralCategories = ['zero', 'one', 'two', 'few', 'many', 'other'];
const voteMethods = {
  like: 'likeSuggestion',
  dislike: 'dislikeSuggestion',
  clear: 'unlikeSuggestion',
};
const voteStates = { like: 'liked', dislike: 'disliked', clear: '' };

function parseTarget(path) {
  if (typeof path !== 'string' || !(path.startsWith('/') || path.startsWith('https://'))) {
    throw new Error('Provide a Telegram translation phrase URL or absolute path.');
  }
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password) {
    throw new Error('The phrase must be on translations.telegram.org.');
  }

  const segments = url.pathname.replace(/\/$/, '').split('/').slice(1);
  if (segments.length !== 4 || segments.some((segment) => !segment)) {
    throw new Error('Provide the path for an individual translation phrase.');
  }
  const parts = segments.map(decodeURIComponent);
  if (parts.some((part) => /[/\\\u0000-\u001f]/u.test(part))) {
    throw new Error('The phrase path contains an invalid segment.');
  }
  const [lang, app, , key] = parts;
  const anchor = /^#translation([1-9]\d*)$|^#comment([1-9]\d*)_[1-9]\d*$/.exec(url.hash);
  return { path: url.pathname, lang, app, key, suggestionId: anchor?.[1] ?? anchor?.[2] };
}

async function readPhrase(client, target) {
  const $ = load(await client.get(target.path));
  const block = $('.tr-key-full-block').filter((_, element) => {
    return (
      $(element).attr('data-lang') === target.lang &&
      $(element).attr('data-langpack') === target.app &&
      $(element).attr('data-key') === target.key
    );
  });
  const section = block.attr('data-section');
  if (block.length !== 1 || !section) {
    throw new Error('Telegram did not return the requested translation phrase.');
  }

  // Telegram redirects links from recent activity through /phrase/ to a section.
  const path = '/' + [target.lang, target.app, section, target.key].map(encodeURIComponent).join('/');
  const params = { lang: target.lang, lang_pack: target.app, section, lang_key: target.key };
  return { $, block, path, params };
}

function readValue($, container) {
  const entries = container
    .find('.p-value')
    .map((_, element) => {
      const group = $(element);
      const value = group.find('.value').first();
      const raw = value.attr('data-value');
      const copy = value.clone();
      copy.find('del, script, style').remove();
      copy.find('br').replaceWith('\n');
      copy.find('img[alt]').each((_, image) => {
        const alt = $(image).attr('alt');
        image.type = 'text';
        image.data = alt;
      });
      return { category: group.attr('data-label'), text: raw ?? copy.text() };
    })
    .get();
  if (entries.length === 0) return;
  if (entries.length === 1 && !entries[0].category) return entries[0].text;
  return Object.fromEntries(entries.map(({ category, text }) => [category, text]));
}

function requireText(text, label) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error(`${label} must contain text.`);
  }
}

function checkConfirmation(confirm) {
  if (typeof confirm !== 'boolean') {
    throw new Error('Use confirm: true to submit a contribution.');
  }
}

function normalizeSuggestionId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) return value;
  throw new Error('Provide a positive suggestion ID or a Telegram suggestion URL.');
}

function findSuggestion(phrase, target, suggestionId) {
  const id = normalizeSuggestionId(suggestionId ?? target.suggestionId);
  if (target.suggestionId && target.suggestionId !== id) {
    throw new Error('The suggestion ID differs from the suggestion in the phrase URL.');
  }

  const { $, block } = phrase;
  const suggestion = block.find('.key-suggestion-wrap').filter((_, element) => {
    return $(element).attr('data-suggestion-id') === id;
  });
  if (suggestion.length !== 1) {
    throw new Error(`Suggestion ${id} was not found on this phrase.`);
  }
  return { id, suggestion, value: readValue($, suggestion.find('.key-suggestion-value')) };
}

async function submit(client, phrase, method, params) {
  const result = await client.api(phrase.path, method, { ...phrase.params, ...params });
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Telegram returned an unexpected contribution response.');
  }
  if (result.error) throw new Error(`Telegram rejected the contribution: ${String(result.error)}`);
  if (result.ok === false || result.success === false) {
    throw new Error('Telegram rejected the contribution.');
  }
  return result;
}

function suggestionDraft(phrase, text, plurals) {
  const { $, block } = phrase;
  const fields = block
    .find('.add-suggestion-form .key-add-suggestion-field')
    .map((_, element) => {
      const field = $(element);
      return { name: field.attr('data-name') ?? field.attr('name'), tokens: field.attr('data-tokens') };
    })
    .get();

  if (fields.length === 0) throw new Error('Telegram does not show a suggestion form for this phrase.');
  if (fields.length === 1 && fields[0].name === 'lang_value') {
    if (plurals !== undefined) throw new Error('Provide text for this singular phrase.');
    requireText(text, 'Suggestion');
    return { params: { lang_value: text }, tokens: fields[0].tokens };
  }

  const categories = fields.map(({ name }) => {
    const index = /^lang_value([0-5])$/.exec(name)?.[1];
    return pluralCategories[index];
  });
  if (categories.includes(undefined) || new Set(categories).size !== categories.length) {
    throw new Error('Telegram returned unrecognized suggestion fields.');
  }
  if (
    text !== undefined ||
    !plurals ||
    typeof plurals !== 'object' ||
    Array.isArray(plurals) ||
    Object.keys(plurals).length !== categories.length ||
    categories.some((category) => !Object.hasOwn(plurals, category))
  ) {
    throw new Error(`Provide plural forms for this phrase: ${categories.join(', ')}.`);
  }

  const params = {};
  const tokens = {};
  for (const [index, category] of categories.entries()) {
    requireText(plurals[category], `Plural form "${category}"`);
    const field = fields[index];
    params[`lang_value[${field.name.at(-1)}]`] = plurals[category];
    if (field.tokens) tokens[category] = field.tokens;
  }
  return { params, tokens: Object.keys(tokens).length ? tokens : undefined };
}

export async function suggestTranslation(client, { path, text, plurals, confirm = false }) {
  checkConfirmation(confirm);
  const phrase = await readPhrase(client, parseTarget(path));
  const { $, block } = phrase;
  const draft = suggestionDraft(phrase, text, plurals);
  const details = {
    action: 'suggest_translation',
    path: phrase.path,
    text,
    plurals,
    source: readValue($, block.find('.key-default-value')),
    currentTranslation: readValue($, block.find('.key-suggestion-applied .key-suggestion-value').first()),
    placeholderTokens: draft.tokens,
  };
  if (!confirm) return { status: 'preview', ...details };

  const result = await submit(client, phrase, 'addSuggestion', { apply: 0, ...draft.params });
  const id =
    result.suggestion_id ??
    (result.suggestion_html &&
      load(result.suggestion_html)('.key-suggestion-wrap').attr('data-suggestion-id'));
  if (!id) throw new Error('Telegram did not confirm a suggestion ID. Check the phrase before retrying.');
  const suggestionId = normalizeSuggestionId(id);
  return {
    status: 'submitted',
    ...details,
    suggestionId,
    url: origin + phrase.path + '#translation' + suggestionId,
  };
}

export async function commentOnSuggestion(client, { path, suggestionId, replyToId, text, confirm = false }) {
  checkConfirmation(confirm);
  requireText(text, 'Comment');
  const target = parseTarget(path);
  const phrase = await readPhrase(client, target);
  const { id, suggestion, value } = findSuggestion(phrase, target, suggestionId);
  if (!suggestion.find('form.comment-form').length) {
    throw new Error('Telegram does not show a comment form for this suggestion.');
  }

  const url = origin + phrase.path + '#translation' + id;
  const reply = replyToId == null ? {} : { reply_to_id: normalizeSuggestionId(replyToId) };
  const details = {
    action: 'comment_on_suggestion',
    ...(replyToId != null && { replyToId }),
    path: phrase.path,
    suggestionId: id,
    suggestion: value,
    text,
    url,
  };
  if (!confirm) return { status: 'preview', ...details };

  const result = await submit(client, phrase, 'suggestionAddComment', { suggestion_id: id, text, ...reply });
  if (!result.comments_html && !result.comment_id && result.ok !== true && result.success !== true) {
    throw new Error('Telegram did not confirm the comment. Check the suggestion before retrying.');
  }
  return { status: 'submitted', ...details, comments: result.comments };
}

function isGuest({ $, block }) {
  const scripts = $('script')
    .map((_, element) => $(element).text())
    .get();
  return (
    scripts.some((script) => /\bajInit\s*\(/.test(script) && /"unauth"\s*:\s*true\b/.test(script)) ||
    block.closest('.tr-container').find('.header-auth .login-link').length > 0
  );
}

export async function voteOnSuggestion(client, { path, suggestionId, vote, confirm = false }) {
  checkConfirmation(confirm);
  if (typeof vote !== 'string' || !Object.hasOwn(voteMethods, vote)) {
    throw new Error('Vote must be like, dislike, or clear.');
  }
  const target = parseTarget(path);
  const phrase = await readPhrase(client, target);
  const { id, suggestion, value } = findSuggestion(phrase, target, suggestionId);
  const counters = suggestion.find('.key-suggestion-counters');
  if (!counters.find('.key-suggestion-like').length || !counters.find('.key-suggestion-dislike').length) {
    throw new Error('Telegram does not show voting controls for this suggestion.');
  }
  const guest = isGuest(phrase);
  const currentVote = guest
    ? null
    : counters.hasClass('liked')
      ? 'like'
      : counters.hasClass('disliked')
        ? 'dislike'
        : 'clear';
  const url = origin + phrase.path + '#translation' + id;
  const details = {
    action: 'vote_on_suggestion',
    path: phrase.path,
    suggestionId: id,
    suggestion: value,
    vote,
    currentVote,
    url,
  };
  if (!confirm) return { status: 'preview', ...details };
  if (guest) throw new Error('Sign in to Telegram Translations before submitting a vote.');
  if (currentVote === vote) return { status: 'unchanged', ...details };

  const result = await submit(client, phrase, voteMethods[vote], { suggestion_id: id });
  if (
    (result.state ?? '') !== voteStates[vote] ||
    !Number.isSafeInteger(result.likes) ||
    !Number.isSafeInteger(result.dislikes)
  ) {
    throw new Error('Telegram did not confirm the requested vote. Check the suggestion before retrying.');
  }
  return { status: 'submitted', ...details, likes: result.likes, dislikes: result.dislikes };
}

// Telegram's Edit control only prefills addSuggestion. Withdrawal is a
// separate, targeted action exposed by the signed-in user's delete control.
export async function withdrawSuggestion(client, { path, suggestionId, confirm = false }) {
  checkConfirmation(confirm);
  const target = parseTarget(path);
  const phrase = await readPhrase(client, target);
  const { $, block } = phrase;
  const { id, suggestion, value } = findSuggestion(phrase, target, suggestionId);
  const account = $('.header-user-item .header-auth-name');
  const info = suggestion.find('.key-suggestion-info');
  const author = info.find('.translation-author');
  if (
    isGuest(phrase) || account.length !== 1 || !account.text().trim() ||
    author.length !== 1 || author.text().trim() !== account.text().trim() ||
    info.children('a.key-suggestion-delete').length !== 1 ||
    suggestion.is('.key-suggestion-applied, .key-suggestion-deleted') ||
    block.find('.key-suggestion-apply, [name="apply"], [data-name="apply"]').length ||
    value == null
  ) {
    throw Error('Cannot verify an eligible suggestion belonging to the signed-in volunteer.');
  }
  const details = {
    action: 'withdraw_suggestion',
    path: phrase.path,
    suggestionId: id,
    author: author.text().trim(),
    suggestion: value,
    url: origin + phrase.path + '#translation' + id,
  };
  if (!confirm) return { status: 'preview', ...details };
  const result = await submit(client, phrase, 'suggestionDelete', { suggestion_id: id });
  if (result.ok !== true && result.ok !== 1)
    throw Error('Telegram did not confirm withdrawal. Check the phrase before retrying.');
  return { status: 'withdrawn', ...details };
}
