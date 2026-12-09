import { EXAMPLE_INSTALLATION_ID } from '@jarvis/config';
import { formatCalendar } from '@jarvis/core';
import {
  DecryptionError,
  deriveKeys,
  KeyUnavailableError,
  type KeyProvider,
} from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import { calendarFile, loadCalendar } from './calendar-file.js';
import type { Output } from './config-validate.js';
import { SIMULATOR_CALENDAR } from './simulate.js';

export interface CalendarListCommand {
  db?: string | undefined;
}

/** Códigos de salida: 0 bien, 1 clave o archivo no utilizable. Solo lee. */
export async function calendarList(
  command: CalendarListCommand,
  output: Output,
  persistentKey: () => KeyProvider = systemKeyProvider,
): Promise<number> {
  if (!command.db) {
    output.out(formatCalendar(SIMULATOR_CALENDAR, []).join('\n'));
    output.out(
      'Sin --db el calendario simulado vive solo en la memoria de un proceso y empieza vacío: ' +
        'no comparte los eventos de otra ejecución. Usa --db <ruta> en simulate y aquí.',
    );
    return 0;
  }
  try {
    const { cipher } = deriveKeys(await persistentKey().getKey(), EXAMPLE_INSTALLATION_ID);
    const calendar = loadCalendar(calendarFile(command.db), cipher, EXAMPLE_INSTALLATION_ID);
    output.out(
      formatCalendar(SIMULATOR_CALENDAR, await calendar.list(SIMULATOR_CALENDAR)).join('\n'),
    );
    return 0;
  } catch (error) {
    if (error instanceof KeyUnavailableError || error instanceof DecryptionError) {
      output.err(error.message);
    } else {
      output.err('no se pudo leer el calendario simulado');
    }
    return 1;
  }
}
