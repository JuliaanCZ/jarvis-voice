/**
 * `jarvis status`: cuenta lo que hay en la base, sin mostrar contenido. Sirve para comprobar en la
 * prueba con el Echo que una orden repetida no creó un segundo trabajo ni un segundo evento.
 */
import { resolve } from 'node:path';

import { ConfigReadError, formatResult, loadConfigFile } from '@jarvis/config';
import type { KeyProvider } from '@jarvis/security';

import { systemKeyProvider } from '../system-key.js';
import { calendarFile } from './calendar-file.js';
import type { Output } from './config-validate.js';
import { openStorage, reportOpenError } from './gateway.js';

export interface StatusCommand {
  file: string;
  db: string;
}

const tally = (values: string[]): string => {
  if (values.length === 0) return '0';
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return `${values.length} (${[...counts].map(([name, n]) => `${name}: ${n}`).join(', ')})`;
};

/** Códigos de salida: 0 bien, 1 configuración o almacenamiento no utilizable, 2 archivo ilegible. */
export async function statusCommand(
  command: StatusCommand,
  output: Output,
  persistentKey: () => KeyProvider = systemKeyProvider,
): Promise<number> {
  let loaded;
  try {
    loaded = loadConfigFile(command.file);
  } catch (error) {
    if (error instanceof ConfigReadError) {
      output.err(error.message);
      return 2;
    }
    throw error;
  }
  if (!loaded.config) {
    output.err(formatResult(loaded.result));
    return 1;
  }
  const { config } = loaded;
  let storage;
  try {
    storage = await openStorage(config, resolve(command.db), persistentKey());
  } catch (error) {
    return reportOpenError(error, output);
  }
  try {
    const state = await storage.store.transaction((tx) => ({
      identities: tx.listIdentities(),
      drafts: tx.listDrafts(),
      jobs: tx.listJobs(),
      proposals: tx.listProposals(),
      actions: tx.listActions(),
    }));
    const active = state.identities.filter((i) => i.revokedAt === null).length;
    output.out(`identidades activas: ${active} de ${state.identities.length}`);
    output.out(`borradores: ${tally(state.drafts.map((d) => d.status))}`);
    output.out(`trabajos: ${tally(state.jobs.map((j) => j.status))}`);
    output.out(`propuestas de calendario: ${state.proposals.length}`);
    output.out(`acciones del calendario: ${tally(state.actions.map((a) => a.status))}`);
    if (config.calendar.backend === 'google') {
      output.out(
        'calendario: Google (usa «jarvis google status --db <ruta>» y «jarvis calendar list --db <ruta> --file <ruta>»)',
      );
      return 0;
    }
    const events = storage.calendar.fake
      .all()
      .filter((e) => e.calendarId === config.calendar.name && e.status === 'confirmed').length;
    output.out(
      `eventos en el calendario simulado «${config.calendar.name}»: ${events} (${calendarFile(command.db)})`,
    );
    return 0;
  } finally {
    await storage.store.close();
  }
}
