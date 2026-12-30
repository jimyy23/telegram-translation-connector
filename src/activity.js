import { load } from 'cheerio';
import { siteURL } from './client.js';

export async function recentActivity(client, { language, app, kind, cursor }) {
  const path = '/' + language + (app ? '/' + app : '') + '/recent/' + kind;
  let html;
  if (cursor) {
    const [target, offset, offset_data] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (target !== path || !/^\d+$/.test(offset) || typeof offset_data !== 'string')
      throw Error('Invalid activity cursor');
    html = (await client.post(path, { offset, offset_data, more: 1 })).more_html;
  } else {
    html = await client.get(path);
  }
  if (!html) throw Error('Activity page unavailable');
  const $ = load(html);
  if (!cursor && !$('.load-more-container').length) throw Error('Activity feed unavailable');
  $('br').replaceWith('\n');
  const items = $('.tr-suggestion-row-wrap,.tr-suggestion-comment-wrap')
    .toArray()
    .map((el) => {
      const row = $(el);
      const cols = row.find('.tr-value-row.tr-value .tr-value-col');
      const link =
        row.find('.comment-text a').first().attr('href') ||
        cols.last().find('a').attr('href') ||
        row.find('.tr-value-default a').attr('href');
      const url = link ? siteURL(link) : null;
      const value = (node) =>
        node
          .find('.value')
          .toArray()
          .map((el) => $(el).text());
      return {
        key: row.find('.tr-value-key').text().trim(),
        app: url?.pathname.split('/')[2] ?? app,
        path: url?.pathname,
        url: link ? new URL(link, url).href : null,
        suggestionId: row.attr('data-suggestion-id') ?? link?.match(/#translation(\d+)/)?.[1] ?? null,
        author: row.find('.translation-author,.comment-author').last().text().trim() || null,
        date: row.find('.translation-date,.comment-date').last().text().trim() || null,
        ...(kind === 'comments'
          ? {
              commentId: row.attr('data-comment-id'),
              comment: row.find('.comment-text').text().trim(),
              translation: value(row.find('.tr-value')),
              deleted: !!row.find('.tr-value-deleted').length,
            }
          : {
              source: value(row.find('.tr-value-default')),
              comparisonLabel: row.find('.tr-author .tr-value-col').first().text().trim(),
              comparison: value(cols.first()),
              translation: value(cols.last()),
            }),
      };
    });
  const more = $('.tr-load-more').last();
  const nextCursor = more.length
    ? Buffer.from(
        JSON.stringify([path, more.attr('data-offset'), more.attr('data-offset-data') || '']),
      ).toString('base64url')
    : null;
  return { language, app, kind, items, nextCursor };
}
