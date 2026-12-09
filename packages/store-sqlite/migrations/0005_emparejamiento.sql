-- PR-4: ventanas de emparejamiento. Solo la huella con clave del código, nunca el código.
CREATE TABLE pairing_windows (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL,
  consumed_at INTEGER,
  closed_at INTEGER,
  PRIMARY KEY (installation_id, id)
);
