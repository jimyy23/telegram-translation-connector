// Optional live read-only check against Docker or an Orca-backed stdio process.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'translations-smoke', version: '1' });
const url = new URL('http://127.0.0.1:' + (process.env.PORT || 3000) + '/mcp');
const headers = { Authorization: 'Bearer ' + process.env.MCP_TOKEN };
const orca = process.env.ORCA_PAGE;
const transport = orca
  ? new StdioClientTransport({
      command: process.execPath,
      args: ['src/server.js', '--stdio'],
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => /^(ORCA_|PATH$|HOME$|XDG_)/.test(key)),
      ),
    })
  : new StreamableHTTPClientTransport(url, { requestInit: { headers } });
await client.connect(transport);
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, result.content[0].text.slice(0, 200));
  return result.structuredContent;
}
try {
  const { tools } = await client.listTools();
  const status = await call('session_status');
  console.log(tools.length, 'tools', status);
  const language = 'zh-hans',
    app = 'android';
  if (status.authenticated) {
    const pending = await call('list_untranslated', { language, limit: 1 });
    assert.ok(pending.strings.every((s) => s.status === 'untranslated'));
  }
  const search = await call('search_strings', {
    language,
    app,
    query: 'ResetMyAccountWarningReset',
    where: 'key',
    limit: 5,
  });
  const match = search.strings.find((s) => s.key === 'ResetMyAccountWarningReset');
  assert.ok(match);
  const detail = await call('get_string', { path: match.url });
  console.log(
    detail.key,
    detail.source.text,
    detail.currentTranslation?.text,
    detail.history.length,
    'versions',
    detail.warnings,
  );
  assert.ok(detail.historyLoaded);
  const preview = await call('suggest_translation', { path: match.url, text: '重置账号', confirm: false });
  assert.equal(preview.status, 'preview');
  if (!orca) {
    const result = await fetch(new URL('/api/export_pack', url), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ language, app }),
    });
    assert.ok(result.ok);
    const pack = await result.json();
    assert.equal(pack.strings.length, pack.total);
    assert.ok(pack.strings.some((s) => s.key === detail.key));
    console.log(pack.total, 'exported strings');
  }
} finally {
  await client.close();
}
