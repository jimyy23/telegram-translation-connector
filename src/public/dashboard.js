const $ = (id) => document.getElementById(id);
let admin = '',
  noticeTimer,
  loginId,
  loginTimer,
  offset = 0,
  nextOffset = null,
  editPair;
const limit = 10;
function notice(text, error = false) {
  clearTimeout(noticeTimer);
  $('message').hidden = false;
  $('message').className = error ? 'failed' : '';
  $('message').textContent = text;
  noticeTimer = setTimeout(() => ($('message').hidden = true), 6000);
}
function report(err) {
  notice(err.message, true);
}
function on(id, fn) {
  const form = $(id).tagName === 'FORM';
  $(id).addEventListener(form ? 'submit' : 'click', async (e) => {
    e.preventDefault();
    const button = form ? e.submitter : $(id);
    if (button) button.disabled = true;
    try {
      await fn();
    } catch (err) {
      report(err);
    } finally {
      if (button) button.disabled = false;
    }
  });
}
async function request(path, args = {}) {
  const res = await fetch('/admin/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(result.error || 'Dashboard request failed.');
  return result;
}
function cell(row, value) {
  const c = row.insertCell();
  c.textContent = value;
  return c;
}
function button(text, fn) {
  const b = document.createElement('button');
  b.textContent = text;
  b.onclick = async () => {
    try {
      await fn();
    } catch (err) {
      report(err);
    }
  };
  return b;
}
async function events() {
  const { events } = await request('events');
  $('noEvents').hidden = events.length > 0;
  $('events').replaceChildren();
  for (const e of events) {
    const r = $('events').insertRow();
    cell(r, new Date(e.time).toLocaleString());
    cell(r, e.channel);
    cell(r, e.action);
    cell(r, e.outcome).className = e.outcome;
  }
}
on('reloadEvents', events);
on('unlock', async () => {
  admin = $('secret').value.trim();
  try {
    await events();
  } catch (err) {
    admin = '';
    throw err;
  }
  $('message').hidden = true;
  $('secret').value = '';
  $('unlock').hidden = true;
  $('dashboard').hidden = $('lock').hidden = false;
  setInterval(() => {
    if (!document.hidden) events().catch(report);
  }, 30000);
  await Promise.all([status(), loadTerms()]);
});
on('lock', async () => {
  try {
    if (loginId) await request('login/cancel', { id: loginId });
  } finally {
    location.reload();
  }
});

$('endpoint').value = location.origin + '/mcp';
$('config').textContent = JSON.stringify(
  {
    mcpServers: {
      'telegram-translations': { url: $('endpoint').value, headers: { Authorization: 'Bearer YOUR_TOKEN' } },
    },
  },
  null,
  2,
);
async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    notice('Copied to clipboard.');
  } catch {
    prompt('Copy this value and close the dialog.', value);
  }
}
on('copyUrl', () => copy($('endpoint').value));
on('copyToken', async () => copy((await request('token')).token));

async function status() {
  try {
    const s = await request('status');
    $('status').textContent = s.authenticated ? 'Connected' : 'Disconnected';
    $('status').className = s.authenticated ? 'success' : '';
    $('writes').textContent = s.writesEnabled
      ? 'Telegram submissions require confirmation.'
      : 'Telegram is read-only. You can still edit the local glossary.';
    $('login').hidden = s.authenticated;
    $('disconnect').hidden = !s.authenticated;
  } catch (err) {
    $('status').textContent = 'Unavailable';
    $('status').className = '';
    $('login').hidden = false;
    $('disconnect').hidden = false;
    throw err;
  } finally {
    $('login').disabled = false;
  }
}
on('refresh', status);
function hideQR() {
  loginId = null;
  clearTimeout(loginTimer);
  $('approval').hidden = $('qr').hidden = true;
  $('qr').removeAttribute('src');
  $('login').hidden = false;
  $('refresh').hidden = false;
}
async function showQR(id) {
  try {
    const result = await request(id ? 'login/poll' : 'login/start', { id });
    if (id && id !== loginId) return;
    if (result.authenticated) {
      hideQR();
      notice('Telegram connected.');
      await Promise.all([status(), events()]);
      return;
    }
    loginId = result.id;
    $('cancel').hidden = false;
    $('qr').hidden = !result.image;
    if (result.image) $('qr').src = 'data:image/png;base64,' + result.image;
    $('instruction').textContent = result.image
      ? 'Scan with your phone camera and approve Telegram Translations in Telegram. This code is private.'
      : 'Waiting for Telegram confirmation…';
    loginTimer = setTimeout(() => showQR(result.id), 2500);
  } catch (err) {
    if (!id || loginId === id) {
      hideQR();
      report(err);
    }
  }
}
on('login', async () => {
  $('login').hidden = $('refresh').hidden = $('cancel').hidden = true;
  $('approval').hidden = false;
  $('instruction').textContent = 'Opening Telegram…';
  await showQR();
});
on('cancel', async () => {
  const id = loginId;
  hideQR();
  await request('login/cancel', { id });
  await events();
});
on('disconnect', async () => {
  if (!confirm('Remove the saved Telegram session from this instance? Your glossary will stay here.')) return;
  await request('login/disconnect');
  await Promise.all([status(), events()]);
});

const pair = () => ({ sourceLanguage: $('from').value.trim(), targetLanguage: $('to').value.trim() });
const glossary = (tool, args) => request('glossary/glossary_' + tool, args);
let generation = 0;
async function loadTerms(start = 0) {
  const current = ++generation;
  const query = $('query').value.trim();
  const selected = pair();
  const [page, groups] = await Promise.all([
    glossary(query ? 'search' : 'list', { ...selected, offset: start, limit, ...(query ? { query } : {}) }),
    glossary('pairs', { limit: 100 }),
  ]);
  if (current !== generation) return;
  offset = start;
  nextOffset = page.nextOffset;
  $('pairs').replaceChildren();
  for (const p of groups.pairs) {
    $('pairs').append(
      button(p.sourceLanguage + ' → ' + p.targetLanguage + ' (' + p.count + ')', () => {
        $('from').value = p.sourceLanguage;
        $('to').value = p.targetLanguage;
        $('query').value = '';
        $('editor').hidden = true;
        return loadTerms();
      }),
    );
  }
  $('entries').replaceChildren();
  $('empty').hidden = page.entries.length > 0;
  $('empty').textContent = query ? 'No matching terms.' : 'No terms saved for this pair.';
  for (const entry of page.entries) {
    const row = $('entries').insertRow();
    cell(row, entry.source);
    cell(row, entry.target);
    cell(row, entry.notes);
    cell(row, '').append(
      button('Edit', () => edit(entry)),
      button('Delete', async () => {
        if (
          !confirm(
            'Delete “' + entry.source + '” from ' + entry.sourceLanguage + ' → ' + entry.targetLanguage + '?',
          )
        )
          return;
        await glossary('delete', { ...selected, source: entry.source, confirm: true });
        $('editor').hidden = true;
        await loadTerms(page.entries.length === 1 ? Math.max(0, offset - limit) : offset);
        await events();
      }),
    );
  }
  $('pager').hidden = !offset && nextOffset === null;
  $('page').textContent = 'Page ' + (offset / limit + 1);
  $('next').disabled = nextOffset === null;
  $('previous').disabled = offset === 0;
}
function edit(entry) {
  if (!$('filters').reportValidity()) return;
  editPair = pair();
  $('editTitle').textContent =
    (entry ? 'Edit' : 'Add') + ' term · ' + editPair.sourceLanguage + ' → ' + editPair.targetLanguage;
  $('editor').hidden = false;
  $('source').readOnly = !!entry;
  for (const key of ['source', 'target', 'notes']) $(key).value = entry?.[key] || '';
  $(entry ? 'target' : 'source').focus();
}
on('add', () => edit());
on('dismiss', () => ($('editor').hidden = true));
on('filters', () => loadTerms());
for (const id of ['from', 'to', 'query'])
  $(id).oninput = () => {
    generation++;
    $('entries').replaceChildren();
    $('empty').hidden = $('pager').hidden = $('editor').hidden = true;
  };
$('previous').onclick = () => loadTerms(Math.max(0, offset - limit)).catch(report);
$('next').onclick = () => loadTerms(nextOffset).catch(report);
on('editor', async () => {
  const source = $('source').value.trim(),
    target = $('target').value.trim();
  if (!$('source').readOnly) {
    const existing = await glossary('get', { ...editPair, source });
    if (existing.entry && !confirm('Replace the existing translation and notes for “' + source + '”?'))
      return;
  }
  await glossary('upsert', { ...editPair, source, target, notes: $('notes').value });
  $('editor').hidden = true;
  $('query').value = '';
  notice('Term saved.');
  await loadTerms();
  await events();
});
