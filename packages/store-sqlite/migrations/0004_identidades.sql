-- PR-4: lista permitida de identidades de Alexa. No toca tablas anteriores. Solo huellas con clave:
-- el `userId` y el `personId` de Alexa nunca se guardan en claro. Las horas son milisegundos Unix.
CREATE TABLE identities (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  user_hash TEXT NOT NULL,
  person_hash TEXT,
  person_seen INTEGER NOT NULL CHECK (person_seen IN (0, 1)),
  paired_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (installation_id, id),
  UNIQUE (installation_id, user_hash)
);
