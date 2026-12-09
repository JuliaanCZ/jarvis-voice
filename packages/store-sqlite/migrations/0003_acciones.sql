-- PR-3: cola de acciones (outbox). No toca tablas anteriores: una base de la versión 2 se abre
-- conservando capturas, propuestas y aprobaciones. Las horas son milisegundos Unix.

-- No hay texto dictado aquí: solo estados, intentos y el identificador idempotente del evento (un
-- HMAC de la propuesta). `approval_id` no tiene clave foránea: las aprobaciones se purgan a los
-- 30 días y la acción sigue.
CREATE TABLE actions (
  installation_id TEXT NOT NULL,
  id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('calendar.create')),
  proposal_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pendiente', 'en_vuelo', 'incierta', 'hecha',
    'requiere_aprobacion', 'cancelada_por_usuario', 'fallida'
  )),
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  epoch TEXT,
  error_code TEXT,
  retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, id),
  UNIQUE (installation_id, proposal_id),
  UNIQUE (installation_id, event_id),
  FOREIGN KEY (installation_id, principal_id) REFERENCES principals (installation_id, id),
  FOREIGN KEY (installation_id, proposal_id) REFERENCES proposals (installation_id, id)
);
