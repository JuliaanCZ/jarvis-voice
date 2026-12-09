-- Esquema inicial. Las horas son milisegundos Unix. Todas las tablas llevan installation_id.
-- Solo fragments.text guarda contenido dictado, y va cifrado.

CREATE TABLE store_meta (
  installation_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value BLOB NOT NULL,
  PRIMARY KEY (installation_id, key)
);

CREATE TABLE principals (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  user_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  UNIQUE (installation_id, user_hash)
);

CREATE TABLE drafts (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'libre' CHECK (kind IN ('libre', 'guiado', 'respuestas')),
  status TEXT NOT NULL CHECK (status IN ('abierto', 'enviado', 'descartado', 'vencido')),
  version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  provider TEXT,
  profile TEXT,
  last_prompt TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  FOREIGN KEY (installation_id, principal_id) REFERENCES principals (installation_id, id)
);

CREATE UNIQUE INDEX drafts_one_open ON drafts (installation_id, principal_id)
  WHERE status = 'abierto';

CREATE TABLE fragments (
  installation_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  text BLOB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('activo', 'borrado', 'reemplazado')),
  request_hash TEXT NOT NULL,
  PRIMARY KEY (installation_id, draft_id, seq),
  FOREIGN KEY (installation_id, draft_id) REFERENCES drafts (installation_id, id) ON DELETE CASCADE
);

CREATE TABLE jobs (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type = 'noop'),
  provider TEXT NOT NULL,
  profile TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'en_cola', 'ejecutando', 'hecho', 'necesita_datos', 'cupo_agotado', 'fallido',
    'interrumpido', 'caducado', 'requiere_confirmacion', 'cancelado'
  )),
  idempotency_key TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  epoch TEXT NOT NULL,
  authorized_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  UNIQUE (installation_id, idempotency_key),
  FOREIGN KEY (installation_id, draft_id) REFERENCES drafts (installation_id, id)
);

CREATE TABLE authorizations (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind = 'ia'),
  epoch TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  authorized_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  PRIMARY KEY (installation_id, id),
  FOREIGN KEY (installation_id, job_id) REFERENCES jobs (installation_id, id)
);

CREATE TABLE runtime_epochs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('arranque', 'suspension', 'red'))
);

CREATE TABLE seen_requests (
  installation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, request_hash)
);

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  installation_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  draft_id TEXT,
  job_id TEXT,
  code TEXT
);
