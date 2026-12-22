// Automatic job-alert email import over IMAP (read-only).
//
// Naukri, Wellfound, Instahyre etc. can't be scraped, but they email their matches. This signs in to the user's
// mailbox with an app password, asks the server for messages from known job boards ONLY, and hands them to the
// .eml importer. The mailbox is opened with EXAMINE and read with BODY.PEEK, so nothing is modified or marked read.

import tls from 'node:tls';
import { getSetting, setSetting } from './db.js';
import { parseJobAlertEmail } from './importer.js';

export const EMAIL_SOURCE_ID = 'email-import';
export const ALERT_SENDERS = [
  'naukri.com', 'linkedin.com', 'wellfound.com', 'instahyre.com', 'internshala.com',
  'foundit.in', 'indeed.com', 'cutshort.io', 'hirist.tech', 'glassdoor.com',
];
const MAX_MESSAGES = 40;
const FIRST_RUN_DAYS = 14;

/** IMAP quoted string. Control characters could smuggle in a second command, so they're refused. */
function quote(value) {
  const s = String(value);
  if (/[\x00-\x1f\x7f]/.test(s)) throw new Error('Invalid character in mailbox settings');
  return `"${s.replace(/(["\\])/g, '\\$1')}"`;
}

/** Just enough IMAP4rev1 for LOGIN / EXAMINE / UID SEARCH / UID FETCH. */
export class ImapClient {
  constructor({ host, port = 993, timeoutMs = 20000, connectImpl }) {
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.untagged = [];
    this.pending = null;
    this.tagNo = 0;
    this.error = null;
    this.socket = (connectImpl || ((o) => tls.connect({ ...o, servername: o.host })))({ host, port });
    this.greeting = new Promise((resolve, reject) => {
      this.pending = { tag: '*', resolve, reject };
    });
    this.greeting.catch(() => {});
    this.socket.setTimeout(timeoutMs, () => this.fail(new Error('Mail server timed out')));
    this.socket.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.drain();
    });
    this.socket.on('error', (err) => this.fail(new Error(`Could not reach the mail server: ${err.message}`)));
    this.socket.on('close', () => this.fail(new Error('Mail server closed the connection')));
  }

  fail(err) {
    this.error ??= err;
    const p = this.pending;
    this.pending = null;
    p?.reject(this.error);
    this.socket.destroy();
  }

  // A response is a line, except that "{n}" at a line's end means n raw bytes follow and the line then continues
  drain() {
    for (;;) {
      if (this.literalLeft != null) {
        if (this.buf.length < this.literalLeft) return;
        this.parts.push(this.buf.subarray(0, this.literalLeft));
        this.buf = this.buf.subarray(this.literalLeft);
        this.literalLeft = null;
      }
      const eol = this.buf.indexOf('\r\n');
      if (eol < 0) return;
      const line = this.buf.subarray(0, eol).toString('utf8');
      this.buf = this.buf.subarray(eol + 2);
      this.parts.push(line);
      const lit = /\{(\d+)\}$/.exec(line);
      if (lit) {
        this.literalLeft = Number(lit[1]);
        continue;
      }
      const parts = this.parts;
      this.parts = [];
      this.onResponse(parts);
    }
  }

  onResponse(parts) {
    const head = String(parts[0]);
    const p = this.pending;
    if (p && head.startsWith(`${p.tag} `)) {
      this.pending = null;
      const untagged = this.untagged;
      this.untagged = [];
      const status = head.slice(p.tag.length + 1);
      if (/^(OK|PREAUTH)\b/i.test(status)) p.resolve(untagged);
      else p.reject(new Error(status.replace(/^(NO|BAD|BYE)\s*(\[[^\]]*\]\s*)?/i, '').slice(0, 160) || 'Mail server refused the request'));
      return;
    }
    if (head.startsWith('* ')) this.untagged.push(parts);
  }

  async command(text) {
    await this.greeting;
    if (this.error) throw this.error;
    const tag = `J${++this.tagNo}`;
    return new Promise((resolve, reject) => {
      this.pending = { tag, resolve, reject };
      this.socket.write(`${tag} ${text}\r\n`);
    });
  }

  login(user, pass) {
    return this.command(`LOGIN ${quote(user)} ${quote(pass)}`);
  }

  async examine(folder) {
    const res = await this.command(`EXAMINE ${quote(folder)}`);
    const text = res.map((p) => p[0]).join('\n');
    return { uidValidity: /UIDVALIDITY (\d+)/i.exec(text)?.[1] || '' };
  }

  async searchUids(criteria) {
    const res = await this.command(`UID SEARCH ${criteria}`);
    return res
      .filter((p) => /^\* SEARCH\b/i.test(p[0]))
      .flatMap((p) => (p[0].match(/\d+/g) || []).map(Number))
      .sort((a, b) => a - b);
  }

  async fetchMessage(uid) {
    const res = await this.command(`UID FETCH ${Number(uid)} (BODY.PEEK[])`);
    const body = res.flat().find((x) => Buffer.isBuffer(x));
    return body ? body.toString('utf8') : '';
  }

  close() {
    try {
      this.socket.end('J0 LOGOUT\r\n');
    } catch {}
    this.socket.destroy();
  }
}

export function getEmailSyncConfig(db) {
  try {
    const cfg = JSON.parse(getSetting(db, 'email_sync', '') || 'null');
    return cfg?.user && cfg?.password ? cfg : null;
  } catch {
    return null;
  }
}

/** Safe to send to the browser: never includes the password. */
export function getEmailSyncStatus(db) {
  const cfg = getEmailSyncConfig(db);
  const src = db.prepare('SELECT last_scraped_at, last_status, last_error, jobs_found_last FROM sources WHERE id = ?').get(EMAIL_SOURCE_ID);
  return {
    configured: Boolean(cfg),
    user: cfg?.user || '',
    host: cfg?.host || 'imap.gmail.com',
    folder: cfg?.folder || 'INBOX',
    senders: ALERT_SENDERS,
    lastRunAt: cfg ? src?.last_scraped_at || null : null,
    lastError: cfg && src?.last_status === 'error' ? src.last_error : '',
    lastFound: cfg ? src?.jobs_found_last ?? 0 : 0,
  };
}

/** Checks the sign-in works before anything is stored. The password is always required, so a changed host never receives a saved one. */
export async function saveEmailSyncConfig(db, input = {}, options = {}) {
  const cfg = {
    user: String(input.user || '').trim(),
    // Google shows app passwords as "abcd efgh ijkl mnop"
    password: String(input.password || '').replace(/\s+/g, ''),
    host: String(input.host || 'imap.gmail.com').trim().toLowerCase(),
    folder: String(input.folder || 'INBOX').trim(),
  };
  if (!cfg.user || !cfg.password) throw new Error('Email address and app password are required');
  if (!/^[a-z0-9.-]+$/.test(cfg.host)) throw new Error('Invalid mail server name');
  const client = new ImapClient({ host: cfg.host, connectImpl: options.connectImpl });
  try {
    await client.login(cfg.user, cfg.password);
    await client.examine(cfg.folder);
  } finally {
    client.close();
  }
  setSetting(db, 'email_sync', JSON.stringify(cfg));
  setSetting(db, 'email_sync_state', '');
  db.prepare(`
    INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
    VALUES (?, 'Job-alert emails', 'email_import', 2, '{}', 1, 60)
    ON CONFLICT(id) DO UPDATE SET enabled = 1, name = excluded.name
  `).run(EMAIL_SOURCE_ID);
  return getEmailSyncStatus(db);
}

export function clearEmailSyncConfig(db) {
  db.prepare("DELETE FROM settings WHERE key IN ('email_sync', 'email_sync_state')").run();
  return getEmailSyncStatus(db);
}

const imapDate = (ms) => {
  const d = new Date(ms);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()}-${mon}-${d.getUTCFullYear()}`;
};

/** Scraper adapter: new alert emails since the last run → normalized jobs. */
export async function scrapeEmailAlerts(source, options = {}) {
  const db = source?.db || options.db;
  const cfg = db && getEmailSyncConfig(db);
  if (!cfg) return []; // manual .eml imports only
  let state = {};
  try {
    state = JSON.parse(getSetting(db, 'email_sync_state', '') || '{}');
  } catch {}

  const client = new ImapClient({ host: cfg.host, connectImpl: options.connectImpl });
  try {
    await client.login(cfg.user, cfg.password);
    const { uidValidity } = await client.examine(cfg.folder);
    const lastUid = state.uidValidity === uidValidity ? Number(state.lastUid || 0) : 0;
    // IMAP's OR takes exactly two keys, so ten senders nest
    const from = ALERT_SENDERS.map((s) => `FROM ${quote(s)}`).reduceRight((acc, key) => `OR ${key} ${acc}`);
    const uids = (await client.searchUids(`${lastUid ? `UID ${lastUid + 1}:* ` : ''}SINCE ${imapDate(Date.now() - FIRST_RUN_DAYS * 864e5)} ${from}`))
      .filter((u) => u > lastUid); // "n:*" always matches the newest message, even below n
    // Oldest first, so a backlog larger than one run is finished by the next ones
    const batch = uids.slice(0, MAX_MESSAGES);
    const jobs = new Map();
    for (const uid of batch) {
      const raw = await client.fetchMessage(uid);
      for (const job of parseJobAlertEmail(raw, { sourceId: source.id || EMAIL_SOURCE_ID })) jobs.set(job.id, job);
    }
    if (batch.length) setSetting(db, 'email_sync_state', JSON.stringify({ uidValidity, lastUid: batch.at(-1) }));
    return [...jobs.values()];
  } finally {
    client.close();
  }
}
