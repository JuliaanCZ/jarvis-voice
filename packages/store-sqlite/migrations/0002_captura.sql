-- PR-3: captura guiada de eventos, propuestas y aprobaciones. No toca ninguna tabla de 0001: una
-- base del PR-2 se abre conservando sus borradores. Las horas son milisegundos Unix.

-- Lo dictado (títulos y expresiones de fecha) vive solo en `state`, cifrado.
CREATE TABLE captures (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('abierta', 'cerrada', 'descartada', 'vencida')),
  version INTEGER NOT NULL,
  state BLOB NOT NULL,
  last_prompt TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  FOREIGN KEY (installation_id, principal_id) REFERENCES principals (installation_id, id)
);

CREATE UNIQUE INDEX captures_one_open ON captures (installation_id, principal_id)
  WHERE status = 'abierta';

-- `payload` es la carga canónica cifrada; la purga la deja en NULL y conserva el hash.
CREATE TABLE proposals (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'calendar.create', 'calendar.update', 'calendar.delete', 'github.save'
  )),
  payload BLOB,
  payload_hash TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  destination TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  FOREIGN KEY (installation_id, principal_id) REFERENCES principals (installation_id, id)
);

CREATE INDEX proposals_dedupe ON proposals (installation_id, principal_id, dedupe_key);

CREATE TABLE approvals (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  destination TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('voz', 'telefono')),
  epoch TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  authorized_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  PRIMARY KEY (installation_id, id),
  FOREIGN KEY (installation_id, proposal_id) REFERENCES proposals (installation_id, id)
);

-- La auditoría de propuestas guarda solo su identificador aleatorio.
ALTER TABLE audit_log ADD COLUMN proposal_id TEXT;
