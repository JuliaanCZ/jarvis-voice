/**
 * El calendario simulado de la demostración, guardado junto a la base (`<base>.calendario`) y
 * cifrado con la misma clave (AES-GCM, ligado a la instalación). Así dos procesos que usan el
 * mismo `--db` ven los mismos eventos. Sin `--db` el calendario vive solo en la memoria del
 * proceso y empieza vacío. No hay bloqueo: se espera un solo escritor a la vez.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { FakeCalendar } from '@jarvis/calendar-fake';
import type { FieldCipher } from '@jarvis/security';

export const calendarFile = (db: string): string => `${db}.calendario`;

const context = (installationId: string) => ({
  installationId,
  table: 'calendario',
  column: 'estado',
  id: 'fake',
});

/** Un archivo ausente es un calendario vacío; uno alterado o de otra clave lanza `DecryptionError`. */
export function loadCalendar(
  file: string,
  cipher: FieldCipher,
  installationId: string,
): FakeCalendar {
  if (!existsSync(file)) return new FakeCalendar();
  const text = cipher.decrypt(readFileSync(file), context(installationId));
  return FakeCalendar.restore(JSON.parse(text));
}

/** Escribe un archivo nuevo y lo renombra: un corte nunca deja el calendario a medias. */
export function saveCalendar(
  file: string,
  cipher: FieldCipher,
  installationId: string,
  calendar: FakeCalendar,
): void {
  const temporary = `${file}.nuevo`;
  writeFileSync(
    temporary,
    cipher.encrypt(JSON.stringify(calendar.snapshot()), context(installationId)),
  );
  renameSync(temporary, file);
}
