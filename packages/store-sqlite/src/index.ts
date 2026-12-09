/** Almacenamiento local con `node:sqlite`. El contenido dictado se guarda cifrado. */
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import {
  assertSynchronous,
  draftContent,
  StoreConflictError,
  type AuditEntry,
  type Authorization,
  type Draft,
  type Epoch,
  type Fragment,
  type Job,
  type Store,
  type StoreTransaction,
} from '@jarvis/core';
import { deriveKeys, type KeyProvider, type Keys } from '@jarvis/security';

const SCHEMA_VERSION = 1;
const KEY_CHECK = 'jarvis';
const SQLITE_CONSTRAINT = 19;

export interface SqliteStoreOptions {
  file: string;
  installationId: string;
  keyProvider: KeyProvider;
}

type Row = Record<string, unknown>;
const text = (value: unknown) => value as string;
const number = (value: unknown) => value as number;
const nullable = <T>(value: unknown) => value as T | null;

function migrate(db: DatabaseSync): void {
  const current = number(db.prepare('PRAGMA user_version').get()?.['user_version']);
  if (current === SCHEMA_VERSION) return;
  if (current !== 0) throw new StoreConflictError(`versión de esquema desconocida: ${current}`);
  const sql = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  inTransaction(db, () => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  // IMMEDIATE toma el bloqueo de escritura desde el principio, también frente a otros procesos.
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    const code = (error as { errcode?: number }).errcode;
    if (code !== undefined && (code & 0xff) === SQLITE_CONSTRAINT) {
      throw new StoreConflictError('restricción de la base de datos');
    }
    throw error;
  }
}

/** Con una clave distinta se rechaza la apertura, antes de leer o escribir nada. */
function checkKey(db: DatabaseSync, installationId: string, keys: Keys): void {
  const context = { installationId, table: 'store_meta', column: 'value', id: 'key_check' };
  inTransaction(db, () => {
    const row = db
      .prepare('SELECT value FROM store_meta WHERE installation_id = ? AND key = ?')
      .get(installationId, 'key_check');
    if (row) {
      keys.cipher.decrypt(row['value'] as Uint8Array, context);
      return;
    }
    db.prepare('INSERT INTO store_meta VALUES (?, ?, ?)').run(
      installationId,
      'key_check',
      keys.cipher.encrypt(KEY_CHECK, context),
    );
  });
}

function transactionOn(
  db: DatabaseSync,
  installationId: string,
  keys: Keys,
  assertLive: () => void,
): StoreTransaction {
  const statement = (sql: string) => {
    assertLive();
    return db.prepare(sql);
  };
  const run = (sql: string, ...values: SQLInputValue[]) =>
    Number(statement(sql).run(...values).changes);
  const get = (sql: string, ...values: SQLInputValue[]): Row | undefined =>
    statement(sql).get(...values);
  const all = (sql: string, ...values: SQLInputValue[]): Row[] => statement(sql).all(...values);

  const fragmentContext = (draftId: string, seq: number) => ({
    installationId,
    table: 'fragments',
    column: 'text',
    id: `${draftId}:${seq}`,
  });

  const toDraft = (row: Row): Draft => {
    const id = text(row['id']);
    const prompt = nullable<string>(row['last_prompt']);
    const provider = nullable<string>(row['provider']);
    const fragments = all(
      'SELECT * FROM fragments WHERE installation_id = ? AND draft_id = ? ORDER BY seq',
      installationId,
      id,
    ).map((f): Fragment => {
      const seq = number(f['seq']);
      return {
        seq,
        text: keys.cipher.decrypt(f['text'] as Uint8Array, fragmentContext(id, seq)),
        status: f['status'] as Fragment['status'],
        requestHash: text(f['request_hash']),
      };
    });
    return {
      id,
      owner: text(row['principal_id']),
      status: row['status'] as Draft['status'],
      version: number(row['version']),
      provider: provider === null ? null : { id: provider, profile: text(row['profile']) },
      fragments,
      prompt: prompt === null ? null : (JSON.parse(prompt) as Draft['prompt']),
      createdAt: number(row['created_at']),
      updatedAt: number(row['updated_at']),
    };
  };

  const toJob = (row: Row): Job => ({
    id: text(row['id']),
    owner: text(row['principal_id']),
    draftId: text(row['draft_id']),
    draftVersion: number(row['draft_version']),
    type: 'noop',
    provider: { id: text(row['provider']), profile: text(row['profile']) },
    status: row['status'] as Job['status'],
    idempotencyKey: text(row['idempotency_key']),
    attempt: number(row['attempt']),
    epoch: text(row['epoch']),
    authorizedAt: number(row['authorized_at']),
    leaseToken: nullable<string>(row['lease_token']),
    leaseUntil: nullable<number>(row['lease_until']),
    errorCode: nullable<string>(row['error_code']),
    createdAt: number(row['created_at']),
    updatedAt: number(row['updated_at']),
  });

  /** Mismo orden que las columnas después de installation_id e id. */
  const jobValues = (job: Job): SQLInputValue[] => [
    job.owner,
    job.draftId,
    job.draftVersion,
    job.type,
    job.provider.id,
    job.provider.profile,
    job.status,
    job.idempotencyKey,
    job.attempt,
    job.epoch,
    job.authorizedAt,
    job.leaseToken,
    job.leaseUntil,
    job.errorCode,
    job.createdAt,
    job.updatedAt,
  ];

  const toAuthorization = (row: Row): Authorization => ({
    id: text(row['id']),
    jobId: text(row['job_id']),
    kind: 'ia',
    epoch: text(row['epoch']),
    contentHash: text(row['content_hash']),
    sessionHash: text(row['session_hash']),
    authorizedAt: number(row['authorized_at']),
    expiresAt: number(row['expires_at']),
    consumedAt: nullable<number>(row['consumed_at']),
  });

  return {
    ensurePrincipal(userHash, newId, now) {
      const known = get(
        'SELECT id FROM principals WHERE installation_id = ? AND user_hash = ?',
        installationId,
        userHash,
      );
      if (known) return text(known['id']);
      run('INSERT INTO principals VALUES (?, ?, ?, ?)', installationId, newId, userHash, now);
      return newId;
    },

    getDraft(id) {
      const row = get(
        'SELECT * FROM drafts WHERE installation_id = ? AND id = ?',
        installationId,
        id,
      );
      return row && toDraft(row);
    },
    listDrafts(owner) {
      return all(
        `SELECT * FROM drafts WHERE installation_id = ? AND principal_id = coalesce(?, principal_id)
         ORDER BY updated_at DESC, created_at DESC, rowid DESC`,
        installationId,
        owner ?? null,
      ).map(toDraft);
    },
    saveDraft(draft) {
      run(
        `INSERT INTO drafts (installation_id, id, principal_id, status, version, content_hash,
           provider, profile, last_prompt, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (installation_id, id) DO UPDATE SET
           status = excluded.status, version = excluded.version,
           content_hash = excluded.content_hash, provider = excluded.provider,
           profile = excluded.profile, last_prompt = excluded.last_prompt,
           updated_at = excluded.updated_at`,
        installationId,
        draft.id,
        draft.owner,
        draft.status,
        draft.version,
        keys.fingerprint('contenido', draftContent(draft)),
        draft.provider?.id ?? null,
        draft.provider?.profile ?? null,
        draft.prompt && JSON.stringify(draft.prompt),
        draft.createdAt,
        draft.updatedAt,
      );
      run(
        'DELETE FROM fragments WHERE installation_id = ? AND draft_id = ?',
        installationId,
        draft.id,
      );
      for (const fragment of draft.fragments) {
        run(
          'INSERT INTO fragments VALUES (?, ?, ?, ?, ?, ?)',
          installationId,
          draft.id,
          fragment.seq,
          keys.cipher.encrypt(fragment.text, fragmentContext(draft.id, fragment.seq)),
          fragment.status,
          fragment.requestHash,
        );
      }
    },

    getJob(id) {
      const row = get(
        'SELECT * FROM jobs WHERE installation_id = ? AND id = ?',
        installationId,
        id,
      );
      return row && toJob(row);
    },
    listJobs(owner) {
      return all(
        `SELECT * FROM jobs WHERE installation_id = ? AND principal_id = coalesce(?, principal_id)
         ORDER BY rowid`,
        installationId,
        owner ?? null,
      ).map(toJob);
    },
    insertJob(job) {
      run(
        `INSERT INTO jobs (installation_id, id, principal_id, draft_id, draft_version, type,
           provider, profile, status, idempotency_key, attempt, epoch, authorized_at, lease_token,
           lease_until, error_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        installationId,
        job.id,
        ...jobValues(job),
      );
    },
    updateJob(job) {
      const changed = run(
        `UPDATE jobs SET principal_id = ?, draft_id = ?, draft_version = ?, type = ?, provider = ?,
           profile = ?, status = ?, idempotency_key = ?, attempt = ?, epoch = ?, authorized_at = ?,
           lease_token = ?, lease_until = ?, error_code = ?, created_at = ?, updated_at = ?
         WHERE installation_id = ? AND id = ?`,
        ...jobValues(job),
        installationId,
        job.id,
      );
      if (changed === 0) throw new StoreConflictError('trabajo inexistente');
    },

    insertAuthorization(a) {
      run(
        'INSERT INTO authorizations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        installationId,
        a.id,
        a.jobId,
        a.kind,
        a.epoch,
        a.contentHash,
        a.sessionHash,
        a.authorizedAt,
        a.expiresAt,
        a.consumedAt,
      );
    },
    updateAuthorization(a) {
      const changed = run(
        'UPDATE authorizations SET consumed_at = ? WHERE installation_id = ? AND id = ?',
        a.consumedAt,
        installationId,
        a.id,
      );
      if (changed === 0) throw new StoreConflictError('autorización inexistente');
    },
    latestAuthorization(jobId) {
      const row = get(
        `SELECT * FROM authorizations WHERE installation_id = ? AND job_id = ?
         ORDER BY rowid DESC LIMIT 1`,
        installationId,
        jobId,
      );
      return row && toAuthorization(row);
    },
    deleteAuthorizationsBefore: (time) =>
      run(
        'DELETE FROM authorizations WHERE installation_id = ? AND authorized_at < ?',
        installationId,
        time,
      ),

    insertEpoch(epoch) {
      run(
        'INSERT INTO runtime_epochs (installation_id, id, started_at, reason) VALUES (?, ?, ?, ?)',
        installationId,
        epoch.id,
        epoch.startedAt,
        epoch.reason,
      );
    },
    currentEpoch() {
      const row = get(
        'SELECT * FROM runtime_epochs WHERE installation_id = ? ORDER BY seq DESC LIMIT 1',
        installationId,
      );
      return (
        row && {
          id: text(row['id']),
          startedAt: number(row['started_at']),
          reason: row['reason'] as Epoch['reason'],
        }
      );
    },

    markSeen(requestHash, now, expiresAt) {
      return (
        run(
          `INSERT INTO seen_requests VALUES (?, ?, ?)
           ON CONFLICT (installation_id, request_hash)
           DO UPDATE SET expires_at = excluded.expires_at WHERE seen_requests.expires_at <= ?`,
          installationId,
          requestHash,
          expiresAt,
          now,
        ) === 1
      );
    },
    deleteExpiredSeen: (now) =>
      run(
        'DELETE FROM seen_requests WHERE installation_id = ? AND expires_at <= ?',
        installationId,
        now,
      ),

    audit(entry) {
      run(
        `INSERT INTO audit_log (installation_id, at, event, draft_id, job_id, code)
         VALUES (?, ?, ?, ?, ?, ?)`,
        installationId,
        entry.at,
        entry.event,
        entry.draftId,
        entry.jobId,
        entry.code,
      );
    },
    listAudit() {
      return all(
        'SELECT * FROM audit_log WHERE installation_id = ? ORDER BY seq',
        installationId,
      ).map((row): AuditEntry => ({
        at: number(row['at']),
        event: row['event'] as AuditEntry['event'],
        draftId: nullable<string>(row['draft_id']),
        jobId: nullable<string>(row['job_id']),
        code: nullable<string>(row['code']),
      }));
    },
    deleteAuditBefore: (time) =>
      run('DELETE FROM audit_log WHERE installation_id = ? AND at < ?', installationId, time),
  };
}

/** Sin clave maestra no se abre: ni siquiera se crea el archivo. */
export async function openSqliteStore(options: SqliteStoreOptions): Promise<Store> {
  const { file, installationId } = options;
  const keys = deriveKeys(await options.keyProvider.getKey(), installationId);
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;`);
    migrate(db);
    checkKey(db, installationId, keys);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    installationId,
    async transaction(work) {
      return inTransaction(db, () => {
        let live = true;
        const assertLive = () => {
          if (!live) throw new StoreConflictError('la transacción ya terminó');
        };
        try {
          const result = work(transactionOn(db, installationId, keys, assertLive));
          assertSynchronous(result);
          return result;
        } finally {
          live = false;
        }
      });
    },
    async close() {
      if (db.isOpen) db.close();
    },
  };
}
