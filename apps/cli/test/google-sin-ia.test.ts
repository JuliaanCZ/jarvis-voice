/** Google Calendar sigue funcionando con la IA deshabilitada (PR-6): son vías independientes. */
import { rmSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { directories, startGateway } from './google-helpers.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const opened: Parameters<typeof startGateway>[0] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(opened.splice(0).map((storage) => storage.store.close()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('Google Calendar con la IA deshabilitada', () => {
  it('guarda el evento en Google aunque ninguna IA esté habilitada', async () => {
    const c = await startGateway(opened, { fakeAi: false });
    await c.readyToSave();
    expect(await c.say('sí, guárdalo')).toContain('Guardada');
    expect(c.events()).toHaveLength(1);
    expect(await c.actions()).toMatchObject([{ status: 'hecha' }]);
  });

  it('un pedido de IA sin ninguna habilitada no toca el calendario ni crea trabajos', async () => {
    const c = await startGateway(opened, { fakeAi: false });
    await c.say('organizar la mudanza');
    expect(await c.say('listo, procesa')).toContain('Ninguna IA está habilitada');
    expect(await c.say('con claude')).toContain('Ninguna IA está habilitada');
    expect(c.events()).toHaveLength(0);
    expect(await c.actions()).toEqual([]);
    await c.gateway.settled();
    expect(await c.say('¿cómo va mi pedido?')).toContain('No tienes ningún pedido de IA');
  });

  it('con la IA simulada habilitada el calendario sigue guardando igual', async () => {
    const c = await startGateway(opened);
    await c.readyToSave();
    expect(await c.say('sí, guárdalo')).toContain('Guardada');
    expect(c.events()).toHaveLength(1);
  });
});
