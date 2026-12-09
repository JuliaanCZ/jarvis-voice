import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTHENTICITY_WINDOW_MS, officialVerifiers, RequestVerifier } from '../src/index.js';
import { fakeSignature, signedHeaders } from './fakes.js';
import { FOREIGN_SKILL_ID, launch, SKILL_ID } from './envelopes.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const verifier = () => new RequestVerifier({ signature: fakeSignature, skillId: SKILL_ID });
const post = async (body: unknown, headers?: Record<string, string>) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return verifier().verify(text, headers ?? signedHeaders(text));
};

describe('firma (SEC-ID-01)', () => {
  it('acepta una solicitud firmada, reciente y de la skill', async () => {
    const result = await post(launch({ at: NOW }));
    expect(result.ok).toBe(true);
  });

  it.each([
    ['sin cabeceras', {}],
    ['firma de otro cuerpo', { 'signature-256': 'AAAA' }],
  ])('rechaza una solicitud %s', async (_, headers) => {
    expect(await post(launch({ at: NOW }), headers)).toEqual({ ok: false, reason: 'firma' });
  });

  it('la firma se comprueba sobre el cuerpo original: un byte distinto la invalida', async () => {
    const original = JSON.stringify(launch({ at: NOW }));
    const headers = signedHeaders(original);
    expect((await verifier().verify(original, headers)).ok).toBe(true);
    // El mismo JSON con otra sangría es otro cuerpo, aunque diga lo mismo.
    const reformatted = JSON.stringify(JSON.parse(original), null, 1);
    expect(await verifier().verify(reformatted, headers)).toEqual({ ok: false, reason: 'firma' });
    expect(await verifier().verify(`${original} `, headers)).toEqual({
      ok: false,
      reason: 'firma',
    });
  });

  it('con firma válida pero cuerpo ilegible o de otro tipo, rechaza por su forma', async () => {
    expect(await post('{no es json')).toEqual({ ok: false, reason: 'forma' });
    const other = {
      ...launch({ at: NOW }),
      request: { ...launch().request, type: 'AlexaSkillEvent.SkillEnabled' },
    };
    expect(await post(other)).toEqual({ ok: false, reason: 'forma' });
  });
});

describe('verificadores oficiales de ask-sdk-express-adapter', () => {
  const { signature, timestamp } = officialVerifiers();
  const body = JSON.stringify(launch({ at: NOW }));

  it.each([
    ['sin Signature-256', { signaturecertchainurl: 'https://s3.amazonaws.com/echo.api/c.pem' }],
    ['sin SignatureCertChainUrl', { 'signature-256': 'AAAA' }],
    [
      'con un host de certificados ajeno',
      { 'signature-256': 'AAAA', signaturecertchainurl: 'https://mal.example/echo.api/c.pem' },
    ],
    [
      'con http en vez de https',
      { 'signature-256': 'AAAA', signaturecertchainurl: 'http://s3.amazonaws.com/echo.api/c.pem' },
    ],
    [
      'con una ruta fuera de /echo.api/',
      { 'signature-256': 'AAAA', signaturecertchainurl: 'https://s3.amazonaws.com/otra/c.pem' },
    ],
    [
      'con un puerto que no es el 443',
      {
        'signature-256': 'AAAA',
        signaturecertchainurl: 'https://s3.amazonaws.com:8443/echo.api/c.pem',
      },
    ],
  ])('la firma se rechaza %s sin salir a la red', async (_, headers) => {
    await expect(signature.verify(body, headers)).rejects.toThrow();
  });

  it('el verificador de tiempo usa la ventana de 150 s', async () => {
    expect(AUTHENTICITY_WINDOW_MS).toBe(150_000);
    await expect(timestamp.verify(body)).resolves.toBeUndefined();
    vi.setSystemTime(NOW + 150_000);
    await expect(timestamp.verify(body)).resolves.toBeUndefined();
    vi.setSystemTime(NOW + 150_001);
    await expect(timestamp.verify(body)).rejects.toThrow();
  });
});

describe('ventana de autenticidad de 150 s (SEC-ID-02)', () => {
  it.each([
    [0, true],
    [6_000, true],
    [7_000, true],
    [150_000, true],
    [150_001, false],
    [151_000, false],
    [3_600_000, false],
  ])('una solicitud de hace %i ms: %s', async (age, accepted) => {
    const result = await post(launch({ at: NOW - age }));
    expect(result).toEqual(
      accepted ? { ok: true, envelope: expect.anything() } : { ok: false, reason: 'tiempo' },
    );
  });

  it.each([
    [150_000, true],
    [150_001, false],
    [600_000, false],
  ])('una solicitud fechada %i ms en el futuro: %s', async (ahead, accepted) => {
    const result = await post(launch({ at: NOW + ahead }));
    expect(result.ok).toBe(accepted);
    if (!accepted) expect(result).toEqual({ ok: false, reason: 'tiempo' });
  });

  it('una marca de tiempo mal formada es un error de forma', async () => {
    const body = launch({ at: NOW }) as { request: Record<string, unknown> };
    body.request['timestamp'] = 'hoy';
    expect(await post(body)).toEqual({ ok: false, reason: 'forma' });
  });
});

describe('ID de la skill (SEC-ID-04)', () => {
  it('rechaza una solicitud auténtica de otra skill', async () => {
    expect(await post(launch({ at: NOW, skillId: FOREIGN_SKILL_ID }))).toEqual({
      ok: false,
      reason: 'skill_ajena',
    });
  });

  it('también si solo difiere el ID del contexto o el de la sesión', async () => {
    const body = launch({ at: NOW }) as {
      session: { application: { applicationId: string } };
      context: { System: { application: { applicationId: string } } };
    };
    body.session.application.applicationId = FOREIGN_SKILL_ID;
    expect(await post(body)).toEqual({ ok: false, reason: 'skill_ajena' });
    body.session.application.applicationId = SKILL_ID;
    body.context.System.application.applicationId = FOREIGN_SKILL_ID;
    expect(await post(body)).toEqual({ ok: false, reason: 'skill_ajena' });
  });
});
