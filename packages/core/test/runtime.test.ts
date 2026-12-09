import { describe, expect, it } from 'vitest';

import type { Job, JobStatus } from '../src/draft/job.js';
import {
  acceptsResult,
  AI_AUTHORIZATION_TTL_MS,
  onNewEpoch,
  onTimeout,
  puedeEjecutar,
  type Authorization,
} from '../src/runtime/authorization.js';
import { ManualClock, systemClock } from '../src/runtime/clock.js';
import { NetworkMonitor, SuspensionDetector } from '../src/runtime/epoch.js';

const authorization: Authorization = {
  id: 'a-1',
  jobId: 't-1',
  kind: 'ia',
  epoch: 'e1',
  contentHash: 'h',
  sessionHash: 's',
  authorizedAt: 10_000,
  expiresAt: 10_000 + AI_AUTHORIZATION_TTL_MS,
  consumedAt: null,
};
const context = { epoch: 'e1', now: 10_000 };
const job = (status: JobStatus, extra: Partial<Job> = {}) =>
  ({
    status,
    epoch: 'e1',
    authorizedAt: 0,
    leaseToken: null,
    leaseUntil: null,
    ...extra,
  }) as Job;

describe('puedeEjecutar', () => {
  it('permite en la misma época hasta el vencimiento', () => {
    expect(puedeEjecutar(authorization, context)).toEqual({ ok: true });
    expect(puedeEjecutar(authorization, { ...context, now: authorization.expiresAt }).ok).toBe(
      true,
    );
  });

  it.each([
    ['sin_autorizacion', undefined, context],
    ['consumida', { ...authorization, consumedAt: 11_000 }, context],
    ['otra_epoca', authorization, { ...context, epoch: 'e2' }],
    ['vencida', authorization, { ...context, now: authorization.expiresAt + 1 }],
    ['vencida', authorization, { ...context, now: 1_000 }],
  ])('SEC-RET-04: niega con %s', (reason, auth, ctx) => {
    expect(puedeEjecutar(auth, ctx)).toEqual({ ok: false, reason });
  });
});

describe('cambios de época y vencimientos', () => {
  it('SEC-RET-05: en cola de otra época pasa a requiere_confirmacion', () => {
    expect(onNewEpoch(job('en_cola'), 'e2', 5)).toMatchObject({
      status: 'requiere_confirmacion',
      errorCode: 'cambio_de_epoca',
    });
    expect(onNewEpoch(job('en_cola'), 'e1', 5)).toBeNull();
  });

  it('lo que estaba ejecutando queda interrumpido', () => {
    const running = job('ejecutando', { leaseToken: 'l', leaseUntil: 100 });
    expect(onNewEpoch(running, 'e2', 5)).toMatchObject({
      status: 'interrumpido',
      leaseToken: null,
    });
    expect(onNewEpoch(job('hecho'), 'e2', 5)).toBeNull();
  });

  it('SEC-RET-05: más de 15 min en cola exige confirmación', () => {
    expect(onTimeout(job('en_cola'), AI_AUTHORIZATION_TTL_MS)).toBeNull();
    expect(onTimeout(job('en_cola'), AI_AUTHORIZATION_TTL_MS + 1)?.status).toBe(
      'requiere_confirmacion',
    );
  });

  it('SEC-RET-03 y 06: un lease vencido interrumpe y su resultado se descarta', () => {
    const running = job('ejecutando', { leaseToken: 'l', leaseUntil: 100 });
    expect(acceptsResult(running, 'l')).toBe(true);
    expect(acceptsResult(running, 'otro')).toBe(false);
    expect(onTimeout(running, 100)).toBeNull();
    const expired = onTimeout(running, 101)!;
    expect(expired.status).toBe('interrumpido');
    expect(acceptsResult(expired, 'l')).toBe(false);
  });
});

describe('detectores', () => {
  it('un salto de 31 s es una suspensión; hasta 30 s no', () => {
    const detector = new SuspensionDetector(0);
    expect(detector.observe(5_000)).toBe(false);
    expect(detector.observe(35_000)).toBe(false);
    expect(detector.observe(66_000)).toBe(true);
    expect(detector.observe(71_000)).toBe(false);
  });

  it('dos fallos de red consecutivos en 60 s son una desconexión', () => {
    const network = new NetworkMonitor();
    expect(network.fail(0)).toBe(false);
    expect(network.fail(60_000)).toBe(true);
    expect(network.fail(61_000)).toBe(false);
    expect(network.fail(130_000)).toBe(false);
    network.succeed();
    expect(network.fail(131_000)).toBe(false);
    expect(network.fail(132_000)).toBe(true);
  });

  it('el reloj manual solo avanza al pedirlo', () => {
    const clock = new ManualClock(5);
    clock.advance(10);
    expect(clock.now()).toBe(15);
    expect(systemClock.now()).toBeGreaterThan(0);
  });
});
