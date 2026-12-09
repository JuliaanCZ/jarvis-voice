import { describe, expect, it } from 'vitest';

import {
  attemptPairing,
  closePairing,
  MAX_PAIRING_ATTEMPTS,
  openPairing,
  PAIRING_TTL_MS,
  pairingStatus,
  revokeIdentity,
  SEEN_TTL_MS,
} from '../src/index.js';
import { harness } from './harness.js';

const USER = 'amzn1.ask.account.PRIMERA';
const OTHER = 'amzn1.ask.account.SEGUNDA';

async function setup() {
  const h = await harness();
  const deps = {
    store: h.store,
    clock: h.clock,
    fingerprint: h.deps.fingerprint,
    newId: h.deps.newId,
  };
  const identities = () => h.store.transaction((tx) => tx.listIdentities());
  return { h, deps, identities };
}

describe('abrir una ventana', () => {
  it('genera un código de cuatro dígitos con ceros a la izquierda y caduca en 5 minutos', async () => {
    const { h, deps } = await setup();
    const opened = await openPairing(deps, () => 7);
    expect(opened.code).toBe('0007');
    expect(opened.expiresAt).toBe(h.clock.now() + PAIRING_TTL_MS);
    expect(PAIRING_TTL_MS).toBe(300_000);
    const random = await openPairing(deps);
    expect(random.code).toMatch(/^\d{4}$/);
  });

  it('solo guarda la huella del código, nunca el código', async () => {
    const { h, deps } = await setup();
    const { code } = await openPairing(deps, () => 4821);
    const window = await h.store.transaction((tx) => tx.getPairingWindow());
    expect(window?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    await attemptPairing(deps, { userId: USER, code });
    const everything = JSON.stringify([
      await h.store.transaction((tx) => tx.getPairingWindow()),
      await h.audit(),
      await h.store.transaction((tx) => tx.listIdentities()),
    ]);
    expect(everything).not.toContain(code);
    expect(everything).not.toContain(USER);
  });

  it('una ventana nueva cierra la anterior: su código ya no sirve', async () => {
    const { deps, identities } = await setup();
    const first = await openPairing(deps, () => 1111);
    await openPairing(deps, () => 2222);
    expect(await attemptPairing(deps, { userId: USER, code: first.code })).toEqual({
      ok: false,
      reason: 'incorrecto',
    });
    expect(await identities()).toEqual([]);
  });
});

describe('emparejar', () => {
  it('un código correcto crea la identidad con huellas', async () => {
    const { h, deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    const outcome = await attemptPairing(deps, { userId: USER, personId: 'persona-1', code });
    expect(outcome.ok).toBe(true);
    const [identity] = await identities();
    expect(identity).toMatchObject({ personSeen: true, revokedAt: null, pairedAt: h.clock.now() });
    expect(identity?.userHash).toBe(h.deps.fingerprint('usuario', USER));
    expect(identity?.personHash).toBe(h.deps.fingerprint('persona', 'persona-1'));
  });

  it('sin personId lo registra como no visto (D-6: solo se mide)', async () => {
    const { deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    await attemptPairing(deps, { userId: USER, code });
    expect((await identities())[0]).toMatchObject({ personSeen: false, personHash: null });
  });

  it('el código es de un solo uso: la segunda persona no entra', async () => {
    const { deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    expect((await attemptPairing(deps, { userId: USER, code })).ok).toBe(true);
    expect(await attemptPairing(deps, { userId: OTHER, code })).toEqual({
      ok: false,
      reason: 'consumida',
    });
    expect(await identities()).toHaveLength(1);
  });

  it('dos intentos simultáneos con el código correcto emparejan a uno solo', async () => {
    const { deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    const results = await Promise.all([
      attemptPairing(deps, { userId: USER, code }),
      attemptPairing(deps, { userId: OTHER, code }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await identities()).toHaveLength(1);
  });

  it('sin ventana abierta nada se empareja', async () => {
    const { deps, identities } = await setup();
    expect(await attemptPairing(deps, { userId: USER, code: '1234' })).toEqual({
      ok: false,
      reason: 'sin_ventana',
    });
    expect(await identities()).toEqual([]);
  });

  it('la ventana vence a los 5 minutos exactos', async () => {
    const { h, deps, identities } = await setup();
    const early = await openPairing(deps, () => 1234);
    h.clock.advance(PAIRING_TTL_MS - 1);
    expect((await attemptPairing(deps, { userId: USER, code: early.code })).ok).toBe(true);

    const late = await openPairing(deps, () => 4321);
    h.clock.advance(PAIRING_TTL_MS);
    expect(await attemptPairing(deps, { userId: OTHER, code: late.code })).toEqual({
      ok: false,
      reason: 'vencida',
    });
    expect(await identities()).toHaveLength(1);
    expect((await pairingStatus(deps)).status).toBe('cerrada');
  });

  it('cinco códigos incorrectos cierran la ventana, aunque luego llegue el correcto', async () => {
    const { deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    const reasons = [];
    for (let i = 0; i < MAX_PAIRING_ATTEMPTS; i += 1) {
      const outcome = await attemptPairing(deps, { userId: OTHER, code: '0000' });
      reasons.push(outcome.ok ? 'ok' : outcome.reason);
    }
    expect(reasons).toEqual(['incorrecto', 'incorrecto', 'incorrecto', 'incorrecto', 'agotada']);
    expect(await attemptPairing(deps, { userId: USER, code })).toEqual({
      ok: false,
      reason: 'agotada',
    });
    expect(await identities()).toEqual([]);
  });

  it('los intentos fallidos quedan en la auditoría sin código ni identificadores', async () => {
    const { h, deps } = await setup();
    await openPairing(deps, () => 1234);
    await attemptPairing(deps, { userId: OTHER, code: '9999' });
    const entries = (await h.audit()).filter((e) => e.event === 'emparejamiento_fallido');
    expect(entries).toEqual([expect.objectContaining({ code: 'incorrecto' })]);
    expect(JSON.stringify(entries)).not.toMatch(/9999|SEGUNDA/);
  });

  it('volver a emparejar una identidad revocada la reactiva sin duplicarla', async () => {
    const { h, deps, identities } = await setup();
    const first = await openPairing(deps, () => 1111);
    await attemptPairing(deps, { userId: USER, code: first.code });
    const [original] = await identities();
    expect(await revokeIdentity(deps, original!.id)).toBe(true);
    expect((await identities())[0]?.revokedAt).not.toBeNull();

    h.clock.advance(60_000);
    const second = await openPairing(deps, () => 2222);
    await attemptPairing(deps, { userId: USER, code: second.code });
    const all = await identities();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: original!.id, revokedAt: null, pairedAt: h.clock.now() });
  });
});

describe('revocar y consultar', () => {
  it('revoca una vez; un identificador desconocido no hace nada', async () => {
    const { deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    await attemptPairing(deps, { userId: USER, code });
    const [identity] = await identities();
    expect(await revokeIdentity(deps, 'no-existe')).toBe(false);
    expect(await revokeIdentity(deps, identity!.id)).toBe(true);
    expect(await revokeIdentity(deps, identity!.id)).toBe(false);
  });

  it('informa el estado de la última ventana', async () => {
    const { h, deps } = await setup();
    expect((await pairingStatus(deps)).status).toBe('ninguna');
    const { code } = await openPairing(deps, () => 1234);
    expect(await pairingStatus(deps)).toMatchObject({ status: 'abierta', failedAttempts: 0 });
    await attemptPairing(deps, { userId: USER, code: '0000' });
    expect(await pairingStatus(deps)).toMatchObject({ status: 'abierta', failedAttempts: 1 });
    h.clock.advance(PAIRING_TTL_MS);
    expect((await pairingStatus(deps)).status).toBe('vencida');
    await openPairing(deps, () => 5555);
    await closePairing(deps);
    expect((await pairingStatus(deps)).status).toBe('cerrada');
    await openPairing(deps, () => 1234);
    await attemptPairing(deps, { userId: USER, code });
    expect((await pairingStatus(deps)).status).toBe('consumida');
  });
});

describe('un requestId repetido no tiene efectos repetidos', () => {
  const window = (h: Awaited<ReturnType<typeof setup>>['h']) =>
    h.store.transaction((tx) => tx.getPairingWindow());

  it('el mismo ID cuenta como un solo intento fallido', async () => {
    const { h, deps } = await setup();
    await openPairing(deps, () => 1234);
    const bad = { userId: OTHER, code: '0000', requestId: 'r-1' };
    expect(await attemptPairing(deps, bad)).toEqual({ ok: false, reason: 'incorrecto' });
    for (let i = 0; i < 10; i += 1) {
      expect(await attemptPairing(deps, bad)).toEqual({ ok: false, reason: 'repetida' });
    }
    expect((await window(h))?.failedAttempts).toBe(1);
    // Con IDs distintos sí se gastan intentos.
    await attemptPairing(deps, { ...bad, requestId: 'r-2' });
    expect((await window(h))?.failedAttempts).toBe(2);
  });

  it('dos copias que llegan a la vez cuentan un solo intento', async () => {
    const { h, deps } = await setup();
    await openPairing(deps, () => 1234);
    const bad = { userId: OTHER, code: '0000', requestId: 'r-1' };
    const results = await Promise.all([attemptPairing(deps, bad), attemptPairing(deps, bad)]);
    expect(results.map((r) => (r.ok ? 'ok' : r.reason)).sort()).toEqual(['incorrecto', 'repetida']);
    expect((await window(h))?.failedAttempts).toBe(1);
    const audit = (await h.audit()).filter((e) => e.event === 'emparejamiento_fallido');
    expect(audit).toHaveLength(1);
  });

  it('cinco copias de un mismo error no agotan la ventana', async () => {
    const { h, deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    await Promise.all(
      Array.from({ length: MAX_PAIRING_ATTEMPTS }, () =>
        attemptPairing(deps, { userId: OTHER, code: '0000', requestId: 'r-1' }),
      ),
    );
    expect((await window(h))?.failedAttempts).toBe(1);
    expect((await attemptPairing(deps, { userId: USER, code, requestId: 'r-2' })).ok).toBe(true);
    expect(await identities()).toHaveLength(1);
  });

  it('la copia de un emparejamiento correcto no empareja de nuevo ni cambia la identidad', async () => {
    const { h, deps, identities } = await setup();
    const { code } = await openPairing(deps, () => 1234);
    const good = { userId: USER, code, requestId: 'r-1' };
    const results = await Promise.all([attemptPairing(deps, good), attemptPairing(deps, good)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await identities()).toHaveLength(1);
    h.clock.advance(1_000);
    expect(await attemptPairing(deps, good)).toEqual({ ok: false, reason: 'repetida' });
    expect((await identities())[0]?.pairedAt).toBeLessThan(h.clock.now());
  });

  it('el ID se olvida pasados 10 minutos', async () => {
    const { h, deps } = await setup();
    await openPairing(deps, () => 1234);
    const bad = { userId: OTHER, code: '0000', requestId: 'r-1' };
    await attemptPairing(deps, bad);
    h.clock.advance(SEEN_TTL_MS);
    await openPairing(deps, () => 1234);
    expect(await attemptPairing(deps, bad)).toEqual({ ok: false, reason: 'incorrecto' });
  });

  it('sin requestId el comportamiento es el de siempre', async () => {
    const { h, deps } = await setup();
    await openPairing(deps, () => 1234);
    await attemptPairing(deps, { userId: OTHER, code: '0000' });
    await attemptPairing(deps, { userId: OTHER, code: '0000' });
    expect((await window(h))?.failedAttempts).toBe(2);
  });
});
