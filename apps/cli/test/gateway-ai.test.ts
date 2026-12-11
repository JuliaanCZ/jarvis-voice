/**
 * El núcleo del gateway con la IA simulada (PR-6, bloque 3): la respuesta a Alexa no espera al
 * ejecutor, la cola es serial y «¿cómo va mi pedido?» informa el estado.
 */
import { rmSync } from 'node:fs';

import { FakeAiExecutor } from '@jarvis/ai-fake';
import { loadConfigFile } from '@jarvis/config';
import type { Entrada } from '@jarvis/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openBinding } from '../src/commands/calendar-binding.js';
import { createGatewayCore } from '../src/commands/gateway-core.js';
import { openStorage } from '../src/commands/gateway.js';
import { installation, testDeps } from './gateway-helpers.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const directories: string[] = [];
const stores: { close(): Promise<void> }[] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(stores.splice(0).map((store) => store.close()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function core(options: { executor?: FakeAiExecutor; fakeAi?: boolean } = {}) {
  const home = installation();
  directories.push(home.directory);
  const deps = await testDeps();
  const loaded = loadConfigFile(home.file);
  const config = loaded.config!;
  if (options.fakeAi === false) delete config.testing?.fakeAi;
  const storage = await openStorage(config, home.db, deps.provider);
  stores.push(storage.store);
  const binding = await openBinding({
    config,
    baseDir: loaded.baseDir,
    db: home.db,
    cipher: storage.cipher,
    fake: storage.calendar.fake,
    saveFake: storage.calendar.save,
    google: {
      transport: () => {
        throw new Error('sin Google');
      },
      now: Date.now,
    },
  });
  const executor = options.executor ?? new FakeAiExecutor();
  const gateway = await createGatewayCore({
    store: storage.store,
    fingerprint: storage.fingerprint,
    config,
    binding,
    now: Date.now,
    executor,
  });
  let counter = 0;
  const say = async (texto: string, usuario = 'persona-demo', sesion = 's-1') => {
    vi.setSystemTime(Date.now() + 1_000);
    const entry: Entrada = {
      tipo: 'texto',
      usuario,
      sesion,
      solicitud: `solicitud-${(counter += 1)}`,
      hora: Date.now(),
      texto,
    };
    return (await gateway.turno(entry)).respuesta;
  };
  const order = async (usuario = 'persona-demo') => {
    await say('organizar la mudanza', usuario);
    await say('con ia simulada', usuario);
    return say('listo, procesa', usuario);
  };
  return { gateway, executor, say, order, storage };
}

describe('el gateway con la IA simulada', () => {
  it('responde a Alexa sin esperar al ejecutor y informa el estado mientras corre', async () => {
    const executor = new FakeAiExecutor({ script: ['colgar'] });
    const { gateway, say, order } = await core({ executor });
    expect(await order()).toContain('Enviado a IA simulada');
    // La respuesta ya salió y el ejecutor sigue en curso.
    await vi.waitFor(() => expect(executor.blocked).toBe(1));
    expect(await say('¿cómo va mi pedido?')).toContain('está en curso');
    expect(executor.calls).toHaveLength(1);

    executor.release('hecho');
    await gateway.settled();
    expect(await say('¿cómo va mi pedido?')).toContain('ya terminó');
    expect(executor.calls).toHaveLength(1);
  });

  it('un segundo pedido de otra persona espera su turno en la cola', async () => {
    const executor = new FakeAiExecutor({ script: ['colgar', 'colgar'] });
    const { gateway, order, say } = await core({ executor });
    await order('persona-a');
    await vi.waitFor(() => expect(executor.blocked).toBe(1));
    await order('persona-b');
    await gateway.tick();
    expect(executor.calls).toHaveLength(1);
    expect(await say('¿cómo va mi pedido?', 'persona-b')).toContain('en cola');
    expect(await say('¿cómo va mi pedido?', 'persona-a')).toContain('en curso');

    executor.release();
    await vi.waitFor(() => expect(executor.calls).toHaveLength(2));
    executor.release();
    await gateway.settled();
    expect(executor.maxActive).toBe(1);
    expect(await say('¿cómo va mi pedido?', 'persona-b')).toContain('ya terminó');
  });

  it('sin testing.fakeAi no hay ninguna IA y nada llega al ejecutor', async () => {
    const executor = new FakeAiExecutor();
    const { gateway, say } = await core({ executor, fakeAi: false });
    await say('organizar la mudanza');
    expect(await say('listo, procesa')).toContain('Ninguna IA está habilitada');
    await gateway.settled();
    expect(executor.calls).toEqual([]);
  });

  it('un fallo del ejecutor no tumba el gateway y el pedido queda fallido', async () => {
    const executor = new FakeAiExecutor({ script: ['lanzar'] });
    const { gateway, say, order } = await core({ executor });
    await order();
    await gateway.settled();
    expect(await say('¿cómo va mi pedido?')).toContain('falló');
  });
});
