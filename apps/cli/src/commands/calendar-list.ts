import {
  ConfigReadError,
  EXAMPLE_INSTALLATION_ID,
  formatResult,
  loadConfigFile,
} from '@jarvis/config';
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
  /**
   * La configuración de una instalación propia (la del gateway): de ahí salen el identificador de
   * instalación, con el que se cifra el calendario, y el nombre del calendario. Sin ella se usa la
   * demostración del simulador.
   */
  file?: string | undefined;
}

/** Códigos de salida: 0 bien, 1 clave, configuración o archivo no utilizable, 2 configuración ilegible. Solo lee. */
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
  let installationId = EXAMPLE_INSTALLATION_ID;
  let calendarName = SIMULATOR_CALENDAR;
  try {
    if (command.file !== undefined) {
      const { config, result } = loadConfigFile(command.file);
      if (!config) {
        output.err(formatResult(result));
        return 1;
      }
      installationId = config.installation.id;
      calendarName = config.calendar.name;
    }
    const { cipher } = deriveKeys(await persistentKey().getKey(), installationId);
    const calendar = loadCalendar(calendarFile(command.db), cipher, installationId);
    output.out(formatCalendar(calendarName, await calendar.list(calendarName)).join('\n'));
    return 0;
  } catch (error) {
    if (error instanceof ConfigReadError) {
      output.err(error.message);
      return 2;
    }
    if (error instanceof KeyUnavailableError || error instanceof DecryptionError) {
      output.err(error.message);
    } else {
      output.err('no se pudo leer el calendario simulado');
    }
    return 1;
  }
}
