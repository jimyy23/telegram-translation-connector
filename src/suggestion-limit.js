import { DatabaseSync } from 'node:sqlite';

// All HTTP and stdio clients sharing a session directory compete for one slot.
// Commit before dispatch so even a timeout or process exit consumes the slot.
export function sendSuggestion(file, send) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout=1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS suggestion_limit(
        id INTEGER PRIMARY KEY CHECK(id = 1), next_attempt INTEGER NOT NULL
      );
    `);
    const read = db.prepare('SELECT next_attempt FROM suggestion_limit WHERE id=1');
    const previous = read.get();
    const now = Date.now();
    if (previous && previous.next_attempt > now) {
      const seconds = Math.ceil((previous.next_attempt - now) / 1000);
      throw Error(`Translation suggestion rate limit reached. Retry in ${seconds} second${seconds === 1 ? '' : 's'}.`);
    }
    const save = db.prepare('INSERT OR REPLACE INTO suggestion_limit VALUES (1, ?)');
    const deadline = now + 30_000;
    save.run(deadline);
    db.exec('COMMIT');

    // Account for commit latency. Hold the lock only through synchronous
    // dispatch, never while awaiting Telegram. Keep the first commit on crash.
    db.exec('BEGIN IMMEDIATE');
    if (read.get().next_attempt !== deadline || Date.now() >= deadline)
      throw Error('Translation suggestion reservation expired. Try again.');
    try {
      return send();
    } finally {
      try {
        save.run(Math.max(deadline, Date.now() + 30_000));
        db.exec('COMMIT');
      } catch {
        // The original reservation still stands. Preserve the upstream result.
        console.error('Could not extend translation suggestion cooldown after dispatch');
      }
    }
  } finally {
    db.close();
  }
}
