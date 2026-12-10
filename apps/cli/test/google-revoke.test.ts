/**
 * Revocar con el gateway en marcha: `jarvis google revoke` corre en otro proceso y deshabilita el
 * acceso en el archivo de estado. El gateway, que ya cargó el token de actualización y tiene un
 * token de acceso vigente en memoria, debe dejar de usarlos en ese mismo instante, aunque Google
 * no confirme la revocación (sin red).
 */
import { rmSync, writeFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { googleRevoke } from '../src/commands/google.js';
import { directories, sink, startGateway, login } from './google-helpers.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const opened: Parameters<typeof startGateway>[0] = [];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW }));
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(opened.splice(0).map((storage) => storage.store.close()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

type Gateway = Awaited<ReturnType<typeof startGateway>>;

/** El gateway ya guardó un evento: tiene credenciales cargadas y un token de acceso vigente. */
async function running() {
  const c = await startGateway(opened);
  await c.readyToSave();
  expect(await c.say('sí, guárdalo')).toBe('Guardada.');
  expect(c.w.google.count('events.insert')).toBe(1);
  return c;
}

/** `jarvis google revoke` en otro proceso, con Google sin responder a la revocación. */
async function revokeWithoutGoogle(c: Gateway) {
  c.w.google.fail('revoke', { kind: 'network' });
  const out = sink();
  const code = await googleRevoke(c.w.target, out.output, c.w.cli);
  return { code, text: out.text() };
}

describe('revocar con el gateway activo y Google sin responder', () => {
  it('el siguiente intento no envía nada a Google, ni escrituras ni lecturas', async () => {
    const c = await running();
    // La siguiente entrega queda lista: solo falta «sí, guárdalo».
    await c.dictate('taller de redes', 'el 23 de diciembre a las 8 de la noche');

    const revoked = await revokeWithoutGoogle(c);
    expect(revoked.code).toBe(1);
    expect(revoked.text).toContain('Acceso deshabilitado en esta computadora');
    expect(revoked.text).toContain('Google no confirmó la revocación');
    const mark = c.w.google.requests.length;

    const reply = await c.say('sí, guárdalo');
    expect(reply).toContain('no puedo guardar en tu calendario');
    expect(reply).not.toContain('Guardada');
    await c.gateway.tick();
    // Ni siquiera una lectura usa ya las credenciales.
    await expect(c.binding.list()).rejects.toThrow('autorización nueva');

    expect(c.w.google.requests.slice(mark)).toEqual([]);
    expect(c.w.google.count('events.insert')).toBe(1);
    expect(c.events()).toHaveLength(1);
    expect(c.binding.available()).toBe(false);
    expect(c.binding.unavailableReason()).toBe('revocado');
    // No quedó ninguna acción nueva por enviar: solo la que ya estaba hecha.
    expect(await c.actions()).toMatchObject([{ status: 'hecha' }]);
  });

  it('una nueva captura se rechaza desde el primer turno', async () => {
    const c = await running();
    await revokeWithoutGoogle(c);
    const mark = c.w.google.requests.length;
    expect(await c.say('agrega 1 prueba', 's-2')).toContain('no puedo guardar en tu calendario');
    expect(c.w.google.requests.slice(mark)).toEqual([]);
  });

  it('si el acceso se deshabilita mientras se renueva el token, la escritura no sale', async () => {
    const c = await running();
    await c.dictate('taller de redes', 'el 23 de diciembre a las 8 de la noche');
    // Google rechaza el token en uso (401): se renueva, y la renovación queda retenida.
    c.w.google.fail('events.insert', { kind: 'status', status: 401, reason: 'authError' });
    const held = c.w.google.hold('token');
    const turn = c.say('sí, guárdalo');
    await held.reached;

    await revokeWithoutGoogle(c);
    const mark = c.w.google.requests.length;
    held.release();
    const reply = await turn;

    expect(reply).toContain('No pude guardarlo');
    expect(reply).not.toContain('Guardada');
    // La única escritura enviada fue la rechazada con 401, antes de revocar; después no sale otra.
    expect(c.w.google.count('events.insert')).toBe(2);
    expect(c.w.google.requests.slice(mark).filter((r) => r.route === 'events.insert')).toEqual([]);
    expect(c.events()).toHaveLength(1);
    expect(await c.actions()).toMatchObject([
      { status: 'hecha' },
      { status: 'requiere_aprobacion', errorCode: 'google_requiere_autorizacion' },
    ]);
  });

  it('una aprobación que ya esperaba su turno no escribe tras revocar', async () => {
    const c = await running();
    await c.dictate('taller de redes', 'el 23 de diciembre a las 8 de la noche');
    // Escritura incierta: queda aprobada y por verificar cuando se revoca.
    c.w.google.fail('events.insert', { kind: 'hang', apply: false });
    const turn = c.say('sí, guárdalo');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await turn).toContain('todavía no está confirmado');
    expect((await c.actions()).map((a) => a.status)).toEqual(['hecha', 'incierta']);

    await revokeWithoutGoogle(c);
    const mark = c.w.google.requests.length;
    await vi.advanceTimersByTimeAsync(60_000);
    await c.gateway.tick();

    expect(c.w.google.requests.slice(mark)).toEqual([]);
    expect(c.events()).toHaveLength(1);
  });
});

describe('el archivo de estado manda', () => {
  it('con el estado ilegible no se envía nada', async () => {
    const c = await running();
    writeFileSync(`${c.w.home.db}.google`, 'esto no es el estado cifrado');
    const mark = c.w.google.requests.length;

    await c.readyToSave('s-2').catch(() => undefined);
    await c.gateway.tick();

    expect(c.w.google.requests.slice(mark)).toEqual([]);
    expect(c.binding.unavailableReason()).toBe('estado_ilegible');
  });

  it('volver a autorizar reanuda el servicio sin reiniciar el gateway', async () => {
    const c = await running();
    await revokeWithoutGoogle(c);
    expect(await c.say('agrega 1 prueba', 's-2')).toContain('no puedo guardar en tu calendario');

    expect((await login(c.w)).code).toBe(0);
    await c.dictate('taller de redes', 'el 23 de diciembre a las 8 de la noche', 's-3');
    expect(await c.say('sí, guárdalo', 's-3')).toBe('Guardada.');
    expect(c.events()).toHaveLength(2);
  });
});
