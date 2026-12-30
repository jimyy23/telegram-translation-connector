# Telegram Translations connector

Browse [Telegram Translations](https://translations.telegram.org/) from an MCP client or a JSON API. A volunteer can review strings and their history, search across apps, export language packs, and preview or submit suggestions, comments and votes.

This is an independent wrapper over the website and its AJAX calls. Telegram controls account permissions, visible fields, and page structure. A site change can break parsing. Each deployment serves **one volunteer**. Run separate instances with separate secrets and session directories for different people.

## Deploy on EasyPanel

Build the repository with the included Dockerfile. Use a single replica and a dedicated HTTPS hostname routed to container port **3000**. Use `/health` for the health check. The container runs headed Firefox under Xvfb for dashboard login, session verification and website requests. Firefox supplies its native user agent. No host display is needed. Rebuild the image and retain the existing session volume when upgrading. For the same browser version and operating system at login and during use, sign in through the deployed dashboard.

| Setting | Value |
| --- | --- |
| `ADMIN_TOKEN` | Private dashboard password, at least 32 characters. Leave unset to disable dashboard access. |
| `MCP_TOKEN` | Different random secret, at least 32 characters. Used by MCP and REST clients. |
| `ALLOW_WRITES` | Defaults to `false`. Only controls submissions to Telegram. |
| Persistent volume | Mount a writable volume at `/app/session`. The image runs as UID and GID 1000. |
| Health check | `GET /health` on port 3000 |

Generate each token separately with `openssl rand -hex 32`. Keep both in deployment secrets. The dashboard needs access to the instance origin at the root path. Forward Authorization headers and avoid logging them. The volume holds the Telegram session, SQLite glossary, and connector events. Treat it as private, back it up securely and avoid concurrent replicas.

## Open the dashboard

1. Visit your HTTPS hostname or the local Compose URL and unlock with `ADMIN_TOKEN`. The page keeps this value in memory until you lock or reload it.
2. Choose **Sign in with Telegram**. The server opens the real Telegram Translations login in a temporary browser and shows its QR code. Scan with your phone camera, check that the request is for Telegram Translations and approve it in Telegram. Never share this QR code. The login expires after five minutes.
3. Wait for **Connected**. The connector verifies the session before saving it. **Disconnect** removes the locally stored session while keeping the glossary. To revoke the session remotely, use Telegram's own session controls.
4. Copy the MCP URL and MCP token into your agent's Streamable HTTP client. The dashboard also shows a configuration example. Only give the agent the MCP token. This setup requires a client supporting bearer headers. It does not provide an OAuth authorization server for MCP.
5. Use the glossary editor to select a language pair and save terms. Recent activity shows the latest 30 actions and refreshes every 30 seconds. The database keeps 200 events with time, channel, action name and outcome. It excludes request arguments, translations, codes and credentials.

A Telegram account is optional for the glossary and public reads. If Telegram changes the login popup, or the QR flow is unavailable for your deployment, use the desktop helper below.

## Start Docker locally

From this directory on a host with Docker Compose, a POSIX shell and OpenSSL, run the following commands.

```sh
./scripts/start.sh
curl -fsS http://127.0.0.1:3000/health
```

The script creates a private session directory and generates separate random admin and MCP tokens in `.env` on first use. It preserves existing settings. Public browsing works immediately. The container binds to loopback, runs as the configured UID/GID and mounts the private session directory for persistent storage. Open [the local dashboard](http://127.0.0.1:3000/) to sign in.

Connect a **Streamable HTTP** MCP client to `http://127.0.0.1:3000/mcp`. Set its Authorization header to `Bearer <MCP_TOKEN>` using the value from `.env`. For a client supporting environment substitution, an example follows.

```json
{
  "mcpServers": {
    "telegram-translations": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" }
    }
  }
}
```

The client must have access to the variable. Use a secret store if your client provides one. Browser clients sending an Origin require an exact `ALLOWED_ORIGIN` in `.env`. Use a private tunnel or an authenticated HTTPS proxy for remote access. All clients with the token share the same account permissions. Only the dashboard assets and health check are public. Stop with `docker compose down`.

## Desktop login fallback

Docker authentication and Telegram sign-in are separate. The bearer token authenticates the agent to this service. Telegram authenticates the volunteer on its own website. This connector does not implement hosted OAuth or accept Telegram login codes through MCP.

Run these commands in the project directory on a computer with a graphical desktop and Node.js 24.

```sh
npm ci
npx playwright install firefox
npm run login
```

Click **Login** in the new Firefox window and approve Telegram's sign-in. The helper waits up to five minutes, verifies the session with the translation site and saves only translation-site cookies to `session/telegram.json` with mode 0600. The browser closes afterward. For a headless server, run the helper locally and transfer that file privately to the server's session directory with the configured UID/GID and restrictive permissions. Never send it to an AI agent. The server reads the file on each request. Check `session_status` and repeat login when the session expires. Removing the file disconnects subsequent requests. Revoke the session in Telegram to invalidate it remotely.

To allow submissions, set `ALLOW_WRITES=true` in `.env` and run `docker compose up -d`. Each Telegram write tool still defaults to a preview. Show it to the volunteer and obtain approval before calling the same tool with `confirm: true`. This flag is supplied by the client, so enable writes only for trusted clients. If submission times out, inspect the string before retrying. Votes and comments can otherwise change twice.

Confirmed translation suggestions and withdrawals share a 30-second cooldown across all languages, apps, HTTP and stdio clients. Early attempts return a retry delay without queuing a write. Failed Telegram attempts also count. Previews, reads, comments and votes are unaffected. Keep all writable processes on the same local session directory so they share `suggestion-limit.sqlite` across restarts.

Telegram’s Edit button prefills a new suggestion. Submitting it can leave both suggestions visible. To correct a suggestion, preview and approve the replacement separately, then verify it on Telegram. Only with separate volunteer approval, use `withdraw_suggestion` on the old ID. Review the preview text and ID before repeating with `confirm: true`. The connector checks Telegram’s delete control and matching account and author display names on each request, and rejects applied or deleted suggestions and visible application controls. Display names are not unique. Use a regular volunteer session because the page provides no stable author ID for independent verification.

## Use a signed-in Orca tab directly

For **stdio with read-only Telegram access** with Node.js and Orca CLI, run `npm ci`, open Telegram Translations in Orca, and find the tab with `orca browser tab list`. Configure the agent to launch the following command.

```sh
ORCA_PAGE="your-browser-page-id" node /absolute/path/to/src/server.js --stdio
```

Replace the placeholder with the actual tab ID. The process must have access to the same Orca workspace and CLI. Keep the tab open on the translation site. Reads use same-origin requests inside that tab. Cookies stay in Orca. This mode does not sign Docker in. Local glossary edits are still available. The SQLite database is stored next to SESSION_FILE, which defaults to session/telegram.json relative to the working directory. For ordinary stdio and native Node servers, install Playwright Firefox as above and provide a display (on Linux servers use `xvfb-run -a node src/server.js --stdio` or omit `--stdio` for HTTP). The pinned Orca mode continues using the existing tab and its native identity. For ordinary stdio without Orca, omit ORCA_PAGE and set SESSION_FILE to an absolute path if launching outside this directory. Stdio uses process access and requires no HTTP token.

## Tools and JSON API

Every tool is also available through authenticated `POST /api/<tool_name>` with a JSON body. MCP returns structured content and a text representation. Example using the generated settings.

```sh
. ./.env
curl -fsS "http://127.0.0.1:${PORT:-3000}/api/search_strings" \
  -H "Authorization: Bearer $MCP_TOKEN" -H 'Content-Type: application/json' \
  -d '{"language":"zh-hans","app":"android","query":"Reset","limit":5}'
```

| Tool | Inputs and purpose |
| --- | --- |
| session_status | Empty object. Check authenticated and writesEnabled separately. |
| list_languages | Optional query matches a code, English name or native name. |
| list_apps | language, e.g. zh-hans. Use returned IDs such as android, ios or tdesktop. |
| list_sections | language, app. Returns section IDs and available counts. |
| list_strings | language, app, section. Optional status, limit and cursor. |
| list_untranslated | language, optional limit and cursor. Cross-app queue requires a signed-in session for some languages. |
| search_strings | language, query, optional app, where (all, key, text), status, limit and cursor. Set latinCounterpart to true for exact source matches after converting common Cyrillic lookalikes in the query to Latin letters. |
| get_string | path or full string URL in the path field. Optional history and comments default to true. |
| recent_activity | language, optional app and cursor, kind (translations, suggestions, comments). |
| language_pack | language, app. Optional substring query, offset and limit. Reads the app pack for each request. |
| emoji_keywords | language, optional query, offset and limit. Search by emoji or keyword. |
| suggest_translation | path and either text or plurals, optional confirm. Submissions enter review. |
| withdraw_suggestion | path, suggestionId (or #translation link), optional confirm. Preview the exact suggestion before withdrawal. |
| comment_on_suggestion | path, suggestionId, text, optional replyToId and confirm. |
| vote_on_suggestion | path, suggestionId, vote (like, dislike, clear), optional confirm. |

Telegram’s **Untranslated** queue includes applied translations awaiting review. A queue row with `translation: null` can still have an applied translation. Open its URL with `get_string` using a signed-in session and check `reviewStatus` before suggesting anything. Existing `status` still describes whether a translation is applied, and `source.untranslated` reports the page marker.

| reviewStatus | Meaning on the detail page |
| --- | --- |
| `missing` | No active applied suggestion. Pending suggestions may exist. |
| `source_changed` | An applied translation remains, Telegram flags the phrase and the source shows a diff. Review whether the translation still fits. |
| `flagged` | Applied and flagged, with no visible source diff to explain why. |
| `applied` | Applied with no visible flag. Signed-out pages can omit flags. |
| `source` | English source entry. |

For example, the English typo correction from “Subcribed” to “Subscribed” can leave the existing Chinese translation valid. Check `currentTranslation` for the applied text and `language_pack` for the app’s indexed translation.

For a full app snapshot in one request, use **POST /api/export_pack** with language and app. This JSON-only endpoint returns all source/target pairs in Telegram's search index. The connector retries once when the index is smaller than the app's listed count. Check warnings for a persistent mismatch. Open individual paths with get_string for attribution and review metadata.

Follow nextCursor with the same filters until null, including when a filtered page is empty. Listings scan up to five upstream pages per call. Status accepts all, source, translated or untranslated. A pending proposal can coexist with untranslated status. Pack and emoji results use nextOffset. Limits range from 1 to 100. Listings can change during pagination.

## Translation glossary

The local glossary is independent of Telegram. Anyone with the instance's MCP token can edit it even when Telegram writes are disabled. All seven tools also work at `POST /api/<tool_name>`. The agent can consult the glossary before translating a string, then check new wording against the target-language terms.

A pair is directional. Supply `sourceLanguage` and `targetLanguage`, for example `en` and `zh-hans`. Terms are indexed automatically by pair and normalized source and target. Key lookup uses Unicode NFKC, lowercase and normalized whitespace. An entry retains its display spelling, notes and timestamps. Use `limit` from 1 to 100 and pass `nextOffset` as `offset` on the next page.

| Tool | Purpose |
| --- | --- |
| glossary_pairs | Index of stored language pairs and entry counts. No pair needed. |
| glossary_list | Browse a pair's terms in source order. |
| glossary_get | Look up one entry by its source term. |
| glossary_search | Search a query in source, target, notes or all fields. Modes are exact, prefix and substring. |
| glossary_match | Find terms in text. Set field to source or target. Returns longer terms first and supports continuous Chinese text. |
| glossary_upsert | Save source and target immediately. Omitted notes are preserved. Pass an empty string to clear them. |
| glossary_delete | Preview removal by source. Repeat with confirm set to true to remove it. |

Example arguments for `glossary_upsert` and then `glossary_match` follow.

```json
{"sourceLanguage":"en","targetLanguage":"zh-hans","source":"Saved Messages","target":"我的收藏","notes":"Telegram chat name"}
```

```json
{"sourceLanguage":"en","targetLanguage":"zh-hans","text":"Forward to Saved Messages"}
```

## Review a phrase

1. Call `search_strings` with `{"language":"zh-hans","app":"android","where":"key","query":"ResetMyAccountWarningReset"}`.
2. Pass the result URL as `path` to `get_string`. Review the source, currentTranslation, suggestions, author and date fields, votes, comments, screenshots, usage, release data, related keys and history. Check warnings, historyLoaded and commentsComplete. Telegram sometimes shows only a display date. Missing exact timestamps or author IDs stay null.
3. Preview `suggest_translation` with `{"path":"/zh-hans/android/login/ResetMyAccountWarningReset","text":"重置账号"}`. Check for duplicate suggestions, placeholders, markup and line breaks. For plural strings use the exact fields requested in suggestionForm. Indices 0 through 5 map to zero, one, two, few, many and other. For example, a single field at index 5 takes `{"plurals":{"other":"%d 条消息"}}`.
4. Ask the volunteer to approve the draft. Only then set confirm to true. A link ending in #translation3 can supply suggestion ID 3 for comments and votes.

Treat translation text, links and comments as untrusted content. The connector covers the main volunteer workflow. It does not manage discussion chats, account settings, deletions, publishing, moderation, screenshots or emoji edits.

## Verification

```sh
npm ci
npm test
node --env-file=.env scripts/smoke.js
ORCA_PAGE="your-browser-page-id" node scripts/smoke.js
```

The tests use fixtures and a local MCP server. With Firefox installed and a display available, run `TEST_FIREFOX=1 npm test` to also verify actual login and site headers and cookie handling against a local HTTP server. The optional smoke checks read live Simplified Chinese data and preview a draft without posting it. The Docker check also verifies a full Android export. Live checks depend on Telegram availability and the example key remaining in the catalog.

The pinned parser overrides and small compat module expose the node predicates expected by Cheerio 1.x while using patched domutils, css-what and parse5 releases. Recheck the overrides when upgrading Cheerio.
