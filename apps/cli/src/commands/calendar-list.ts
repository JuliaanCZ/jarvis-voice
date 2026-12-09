import { resolve } from 'node:path';

import {
  ConfigReadError,
  EXAMPLE_INSTALLATION_ID,
  formatResult,
  loadConfigFile,
} from '@jarvis/config';
import { FakeCalendar } from '@jarvis/calendar-fake';
import { CalendarError, formatCalendar } from '@jarvis/core';
import {
  DecryptionError,
  deriveKeys,
  KeyUnavailableError,
  type KeyProvider,
} from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import { openBinding, productionGoogleDeps, type GoogleDeps } from './calendar-binding.js';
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
  google: GoogleDeps = productionGoogleDeps,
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
      const { config, result, baseDir } = loadConfigFile(command.file);
      if (!config) {
        output.err(formatResult(result));
        return 1;
      }
      installationId = config.installation.id;
      calendarName = config.calendar.name;
      if (config.calendar.backend === 'google') {
        const { cipher } = deriveKeys(await persistentKey().getKey(), installationId);
        const binding = await openBinding({
          config,
          baseDir,
          db: resolve(command.db),
          cipher,
          fake: new FakeCalendar(),
          saveFake: () => undefined,
          google,
        });
        // Solo el calendario vinculado: nunca uno que se indique, ni el principal.
        if (!binding.available()) {
          output.err(
            `Google Calendar no está disponible (${binding.unavailableReason()}). ` +
              'Revisa «jarvis google status».',
          );
          return 1;
        }
        output.out(formatCalendar(binding.name, await binding.list()).join('\n'));
        return 0;
      }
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
    } else if (error instanceof CalendarError) {
      output.err('no se pudo leer el calendario de Google (sin conexión o sin respuesta)');
    } else {
      output.err('no se pudo leer el calendario simulado');
    }
    return 1;
  }
}
