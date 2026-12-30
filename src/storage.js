import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionPath } from './client.js';
import { initGlossary } from './glossary.js';

export function openStorage(file = join(dirname(sessionPath), 'connector.sqlite')) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS events(
      id INTEGER PRIMARY KEY, time TEXT NOT NULL, channel TEXT NOT NULL,
      action TEXT NOT NULL, outcome TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trim_events AFTER INSERT ON events BEGIN
      DELETE FROM events WHERE id<=new.id-200;
    END;
  `);
  initGlossary(db);
  const insert = db.prepare('INSERT INTO events(time,channel,action,outcome) VALUES (?,?,?,?)');
  function record(channel, action, outcome = 'success') {
    // Never turn a completed Telegram submission into a retryable logging error.
    try {
      insert.run(new Date().toISOString(), channel, action, outcome);
    } catch {
      console.error('Could not write connector event');
    }
  }
  return {
    db,
    record,
    events: () =>
      db.prepare('SELECT time,channel,action,outcome FROM events ORDER BY id DESC LIMIT 30').all(),
    async track(channel, action, fn) {
      try {
        const result = await fn();
        // Ignore the glossary reads triggered by rendering the dashboard itself.
        if (channel !== 'Dashboard' || !['glossary_list', 'glossary_pairs'].includes(action))
          record(
            channel,
            action,
            result?.status === 'preview' || result?.requiresConfirmation ? 'preview' : 'success',
          );
        return result;
      } catch (err) {
        record(channel, action, 'failed');
        throw err;
      }
    },
  };
}
