import { load } from 'cheerio';

const ORIGIN = 'https://translations.telegram.org';

function address(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function label(element) {
  return element.text().trim() || null;
}

function content(element) {
  const copy = element.clone();
  copy.find('del, script, style').remove();
  copy.find('br').replaceWith('\n');
  copy.find('img[alt]').each((_, image) => {
    const alt = image.attribs.alt;
    image.type = 'text';
    image.data = alt;
  });
  return copy.text();
}

function integer(value) {
  if (!/^\d+$/.test(value ?? '')) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function link(element, base) {
  return { label: label(element), url: address(element.attr('href'), base) };
}

function links($, root, base) {
  return root
    .find('a[href]')
    .toArray()
    .map((element) => link($(element), base));
}

function values($, root, count) {
  const forms = root
    .find('.p-value')
    .toArray()
    .flatMap((element) => {
      const form = $(element);
      const value = form.find('.value').first();
      if (!value.length) return [];
      return [
        {
          pluralCategory: form.attr('data-label') ?? null,
          pluralIndex: integer(value.attr('data-p')),
          text: value.attr('data-value') ?? content(value),
          tokens: value
            .find('mark.token')
            .toArray()
            .map((token) => $(token).text()),
        },
      ];
    });
  const fallback = root.find('.value').first();
  const primary = forms.find((form) => form.pluralCategory === 'other') ?? forms[0];
  const countText = label(count);
  const [actual, reference] = countText?.split('/') ?? [];
  return {
    text: primary?.text ?? (fallback.length ? (fallback.attr('data-value') ?? content(fallback)) : null),
    forms,
    characterCount: integer(actual),
    referenceCharacterCount: integer(reference),
  };
}

function attribution(author, date, base, authorId) {
  return {
    author: label(author),
    authorId: authorId ?? author.attr('data-author') ?? null,
    authorUrl: address(author.attr('href') ?? author.find('a').first().attr('href'), base),
    date: label(date),
    dateTime: date.attr('datetime') ?? date.find('time').attr('datetime') ?? null,
  };
}

function reference(base, fragment) {
  const url = new URL(base);
  url.hash = fragment;
  return url.href;
}

function parseComments($, root, base, suggestionId) {
  return root
    .find('.key-suggestion-comment-wrap')
    .toArray()
    .map((element) => {
      const row = $(element);
      const head = row.children('.comment-head');
      const body = row.children('.comment-text');
      const reply = row.find('.comment-reply').first();
      const id = integer(row.attr('data-comment-id'));
      return {
        id,
        url: id !== null && suggestionId !== null ? reference(base, `comment${suggestionId}_${id}`) : null,
        ...attribution(
          head.find('.comment-author').first(),
          head.find('.comment-date').first(),
          base,
          row.attr('data-author'),
        ),
        text: content(body),
        links: links($, body, base),
        deleted: row.hasClass('comment-deleted'),
        replyTo: reply.length
          ? {
              id: integer(reply.attr('data-comment-id') ?? row.attr('data-reply-id')),
              author: label(reply.find('.comment-author').first()),
              text: content(reply.find('.comment-text').first()),
            }
          : null,
      };
    });
}

function parseSuggestion($, row, base) {
  const id = integer(row.attr('data-suggestion-id'));
  const counters = row.find('.key-suggestion-counters').first();
  const commentsRoot = row.find('.key-suggestion-comments').first();
  const comments = parseComments($, commentsRoot, base, id);
  const commentCount = integer(label(counters.find('.key-suggestion-comment'))) ?? comments.length;
  const info = row.find('.key-suggestion-info').first();
  return {
    id,
    url: id === null ? null : reference(base, `translation${id}`),
    ...values($, row.find('.key-suggestion-value').first(), row.find('.key-chars-count').first()),
    ...attribution(
      info.find('.translation-author').first(),
      info.find('.translation-date').first(),
      base,
      row.attr('data-author'),
    ),
    applied: row.hasClass('key-suggestion-applied'),
    custom: row.hasClass('key-suggestion-custom'),
    deleted: row.hasClass('key-suggestion-deleted'),
    statuses: row
      .find('.key-status-labels .key-status')
      .toArray()
      .map((status) => label($(status)))
      .filter(Boolean),
    likes: integer(label(counters.find('.key-suggestion-like'))) ?? 0,
    dislikes: integer(label(counters.find('.key-suggestion-dislike'))) ?? 0,
    viewerVote: counters.hasClass('liked') ? 'like' : counters.hasClass('disliked') ? 'dislike' : null,
    commentCount,
    comments,
    commentsComplete: !commentsRoot.find('.comments-show-all').length && comments.length >= commentCount,
  };
}

function parseHistory($, root, base) {
  return root
    .find('.tr-key-history-row')
    .toArray()
    .flatMap((element) => {
      const row = $(element);
      const value = row.find('.key-history-value').first();
      if (!value.length) return [];
      return [
        {
          ...values($, value, row.find('.key-chars-count').first()),
          ...attribution(
            row.find('.translation-author').first(),
            row.find('.translation-date').first(),
            base,
            row.attr('data-author'),
          ),
          language: label(row.find('.key-history-lang').first()),
        },
      ];
    });
}

function parseForm($, form) {
  if (!form.length) return null;
  return {
    referenceCharacterCount: integer(form.find('.chars-count').attr('data-length')),
    fields: form
      .find('.key-add-suggestion-field[data-name]')
      .toArray()
      .map((element) => {
        const field = $(element);
        const name = field.attr('data-name');
        return {
          name,
          label: label(field.closest('.form-group').find('label')),
          pluralIndex: integer(name.match(/^lang_value(\d+)$/)?.[1]),
          value: field.attr('data-value') ?? content(field),
          tokens: field.attr('data-tokens') ?? null,
        };
      }),
  };
}

function parseScreenshots($, root, base) {
  return root
    .find('.key-screenshots-wrap .screenshot-thumb')
    .toArray()
    .map((element) => {
      const thumb = $(element);
      const image = thumb
        .attr('style')
        ?.match(/background-image:\s*url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/i);
      return {
        url: address(thumb.attr('href'), base),
        imageUrl: address(
          image?.[1] ?? image?.[2] ?? image?.[3] ?? thumb.find('img').first().attr('src'),
          base,
        ),
        highlights: thumb
          .find('.screenshot-key[data-key]')
          .toArray()
          .map((highlight) => ({
            key: $(highlight).attr('data-key'),
            coordinates: $(highlight).attr('data-coordinates')?.split(',').map(Number) ?? [],
          })),
      };
    });
}

function parseUsage($, entry, base) {
  const usage = entry.find('.key-default-usage').first();
  if (!usage.length) return null;
  return {
    label: label(usage.find('.key-usage-header')),
    date: label(usage.find('.key-usage-date')),
    locations: usage
      .find('.key-usage-line')
      .toArray()
      .map((element) => ({
        text: label($(element)),
        links: links($, $(element), base),
      })),
    releases: usage
      .find('.app-release')
      .toArray()
      .map((element) => ({
        since: $(element).attr('data-since') ?? null,
        until: $(element).attr('data-until') ?? null,
        used: $(element).hasClass('used'),
      })),
  };
}

function reviewStatus(status, untranslated, source) {
  if (status === 'source') return 'source';
  if (status === 'untranslated') return 'missing';
  if (!untranslated) return 'applied';
  // A diff alone can also appear on pages without a review marker.
  return source.find('.key-default-value ins, .key-default-value del').length
    ? 'source_changed'
    : 'flagged';
}

export function parseDetail(html, requestedUrl) {
  const $ = load(html);
  const entry = $('.tr-key-full-block[data-key]').first();
  if (!entry.length) {
    throw new Error('Telegram did not return a translation string detail page.');
  }
  const requested = new URL(requestedUrl ?? '/', ORIGIN);
  const key = entry.attr('data-key');
  const back = address(entry.find('.tr-header .tr-back').first().attr('href'), requested);
  const url = new URL(
    address(entry.find('.binding-item-current').first().attr('href'), requested) ??
      (back ? new URL(encodeURIComponent(key), back) : requested),
  );
  url.hash = '';
  const bindings = entry
    .find('.binding-items .binding-item')
    .toArray()
    .map((element) => {
      const binding = $(element);
      const current = binding.hasClass('binding-item-current');
      return {
        ...link(binding, url),
        platform: binding.attr('data-langpack') ?? (current ? entry.attr('data-langpack') : null),
        key: binding.attr('data-key') ?? (current ? key : null),
        current,
      };
    });
  const suggestions = entry
    .find('.key-suggestions .key-suggestion-wrap')
    .toArray()
    .map((element) => parseSuggestion($, $(element), url));
  const currentTranslation =
    suggestions.find((suggestion) => suggestion.applied && !suggestion.deleted) ?? null;
  const source = entry.find('.key-default').first();
  const untranslated = source.find('.tr-value-untranslated').length > 0;
  const status = entry.attr('data-lang') === 'en' ? 'source' : currentTranslation ? 'translated' : 'untranslated';
  const history = entry.find('.key-history-wrap').first();
  const description = entry.find('.key-description, .key-description-field').first();
  return {
    url: url.href,
    path: url.pathname,
    language: entry.attr('data-lang') ?? null,
    platform: entry.attr('data-langpack') ?? null,
    section: entry.attr('data-section') ?? null,
    key,
    description: description.length ? content(description).trim() : null,
    sections: links($, entry.find('.key-default-sections .sections-group'), url),
    source: {
      ...values($, source.find('.key-default-value').first(), source.find('.key-chars-count').first()),
      ...attribution(
        source.find('.translation-author').first(),
        source.find('.translation-date').first(),
        url,
      ),
      untranslated,
    },
    status,
    reviewStatus: reviewStatus(status, untranslated, source),
    currentTranslation,
    suggestions,
    suggestionForm: parseForm($, entry.find('.add-suggestion-form').first()),
    screenshots: parseScreenshots($, entry, url),
    bindings,
    usage: parseUsage($, entry, url),
    history: parseHistory($, history, url),
    historyLoaded:
      history.find('.key-history').length > 0 && !history.find('.tr-key-history-row-loading').length,
    warnings: [],
  };
}

function readMarkup(result, field) {
  if (result?.error) throw new Error(String(result.error));
  if (typeof result?.[field] !== 'string') throw new Error('Telegram returned an unexpected response.');
  return result[field];
}

export async function getString(client, { path, history = true, comments = true }) {
  const detail = parseDetail(await client.get(path), path);
  const params = {
    lang: detail.language,
    lang_pack: detail.platform,
    lang_key: detail.key,
  };
  if (history && !detail.historyLoaded) {
    try {
      const result = await client.api(path, 'getKeyHistory', params);
      const $ = load(readMarkup(result, 'history_html'));
      detail.history = parseHistory($, $.root(), detail.url);
      detail.historyLoaded = true;
    } catch (error) {
      detail.warnings.push(`Version history could not be loaded. ${error.message}`);
    }
  }
  if (comments) {
    for (const suggestion of detail.suggestions) {
      if (suggestion.commentsComplete || suggestion.id === null) continue;
      try {
        const result = await client.api(path, 'suggestionGetComments', {
          ...params,
          section: detail.section,
          suggestion_id: suggestion.id,
        });
        const $ = load(readMarkup(result, 'comments_html'));
        suggestion.comments = parseComments($, $.root(), detail.url, suggestion.id);
        suggestion.commentCount =
          integer(result.comments) ?? Math.max(suggestion.commentCount, suggestion.comments.length);
        suggestion.commentsComplete =
          !$('.comments-show-all').length && suggestion.comments.length >= suggestion.commentCount;
      } catch (error) {
        detail.warnings.push(
          `Comments for translation ${suggestion.id} could not be loaded. ${error.message}`,
        );
      }
    }
  }
  return detail;
}
