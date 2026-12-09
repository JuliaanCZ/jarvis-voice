import { rmSync } from 'node:fs';

import { attemptPairing, type PairingDeps } from '@jarvis/core';
import { afterEach, describe, expect, it } from 'vitest';

import { pairOpen, pairRevoke, pairStatus, type PairRuntime } from '../src/commands/pair.js';
import { installation, keyProvider, withStorage } from './gateway-helpers.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const capture = () => {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
  };
};

async function setup() {
  const home = installation();
  directories.push(home.directory);
  const provider = await keyProvider();
  let now = Date.parse('2026-12-14T15:00:00Z');
  const target = { file: home.file, db: home.db };
  const runtime = (extra: Partial<PairRuntime> = {}): PairRuntime => ({
    keyProvider: () => provider,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    random: () => 4821,
    ...extra,
  });
  /** Un Echo que usa el código desde otro proceso (otra conexión a la misma base). */
  const echo = (userId: string, code: string, personId?: string) =>
    withStorage(home.file, home.db, provider, async ({ store, fingerprint }) => {
      const deps: PairingDeps = {
        store,
        fingerprint,
        clock: { now: () => now },
        newId: (k) => `${k}-x`,
      };
      return attemptPairing(deps, { userId, personId, code });
    });
  return { home, provider, target, runtime, echo };
}

describe('jarvis pair', () => {
  it('muestra el código, espera y confirma el emparejamiento', async () => {
    const { target, runtime, echo } = await setup();
    const { lines, output } = capture();
    let polls = 0;
    const code = await pairOpen(
      target,
      output,
      runtime({
        sleep: async () => {
          polls += 1;
          if (polls === 3) await echo('usuario-a', '4821', 'persona-a');
        },
      }),
    );
    expect(code).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('Código: 4821');
    expect(text).toContain('5 minutos, un solo uso, cinco intentos');
    expect(text).toMatch(/Emparejado: identidad identidad-\S+ \(Alexa entregó personId: sí\)/);
  });

  it('vence tras 5 minutos de esperas', async () => {
    const { target, provider } = await setup();
    const { lines, output } = capture();
    let now = Date.parse('2026-12-14T15:00:00Z');
    const code = await pairOpen(target, output, {
      keyProvider: () => provider,
      now: () => now,
      sleep: async (ms) => {
        now += ms * 60;
      },
      random: () => 1,
    });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('La ventana venció sin emparejar');
  });

  it('se cierra sin emparejar al recibir Ctrl+C', async () => {
    const { target, runtime, echo } = await setup();
    const { lines, output } = capture();
    const stop = new AbortController();
    const code = await pairOpen(
      target,
      output,
      runtime({
        signal: stop.signal,
        sleep: async () => stop.abort(),
      }),
    );
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('Ventana cerrada sin emparejar.');
    // La ventana cerrada ya no empareja a nadie.
    expect((await echo('usuario-a', '4821')).ok).toBe(false);
  });

  it('cinco códigos incorrectos cierran la ventana y la orden lo cuenta', async () => {
    const { target, runtime, echo } = await setup();
    const { lines, output } = capture();
    let polls = 0;
    const code = await pairOpen(
      target,
      output,
      runtime({
        sleep: async () => {
          polls += 1;
          if (polls === 1) for (let i = 0; i < 5; i += 1) await echo('intruso', '0000');
        },
      }),
    );
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('La ventana se cerró sin emparejar');
  });

  it('rechaza la configuración de demostración y un archivo inexistente', async () => {
    const { runtime } = await setup();
    const { lines, output } = capture();
    expect(await pairOpen({ file: 'config/demo.config.yaml', db: 'x.db' }, output, runtime())).toBe(
      1,
    );
    expect(lines.join('\n')).toContain('mode: demo no admite emparejar');
    expect(await pairOpen({ file: 'no-existe.yaml', db: 'x.db' }, output, runtime())).toBe(2);
  });
});

describe('jarvis pair status y revoke', () => {
  it('lista las identidades sin huellas, revoca una y avisa si ya no existe', async () => {
    const { target, runtime, echo } = await setup();
    const { lines, output } = capture();
    expect(await pairStatus(target, output, runtime())).toBe(0);
    expect(lines.join('\n')).toContain('Ventana de emparejamiento: ninguna');
    expect(lines.join('\n')).toContain('Sin identidades emparejadas.');

    await pairOpen(
      target,
      capture().output,
      runtime({
        sleep: async () => {
          await echo('usuario-a', '4821');
        },
      }),
    );
    lines.length = 0;
    await pairStatus(target, output, runtime());
    const listing = lines.join('\n');
    expect(listing).toMatch(
      /identidad-\S+ {2}activa {2}alta 2026-12-14T15:00:00\.000Z {2}personId: no visto/,
    );
    expect(listing).not.toContain('usuario-a');
    const id = /identidad-\S+/.exec(listing)?.[0] ?? '';

    lines.length = 0;
    expect(await pairRevoke({ ...target, id }, output, runtime())).toBe(0);
    expect(lines.join('\n')).toContain('revocada: ya no abre nada');
    expect(await pairRevoke({ ...target, id }, output, runtime())).toBe(1);
    expect(await pairRevoke({ ...target, id: 'otra' }, output, runtime())).toBe(1);
    lines.length = 0;
    await pairStatus(target, output, runtime());
    expect(lines.join('\n')).toContain('revocada');
  });
});
