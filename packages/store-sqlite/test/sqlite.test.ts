import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { purge } from '@jarvis/core';
import { DecryptionError, KeyUnavailableError, MemoryKeyProvider } from '@jarvis/security';
import { afterAll, describe, expect, it } from 'vitest';

import { describePurgeContract } from '../../core/test/purge-contract.js';
import { describeStoreContract, sampleDraft } from '../../core/test/store-contract.js';
import { openSqliteStore } from '../src/index.js';

const installationId = 'jv-demodemodemodemodemodemode';
const root = mkdtempSync(join(tmpdir(), 'jarvis sqlite '));
const newDirectory = () => mkdtempSync(join(root, 'caso-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function newKey() {
  const keyProvider = new MemoryKeyProvider();
  await keyProvider.init();
  return keyProvider;
}

const open = async () =>
  openSqliteStore({
    file: join(newDirectory(), 'jarvis.db'),
    installationId,
    keyProvider: await newKey(),
  });

describeStoreContract('sqlite', open);
describePurgeContract('sqlite', open);

/** Todo lo que SQLite haya escrito en la carpeta, incluidos diarios o WAL. */
const filesIn = (directory: string) =>
  Buffer.concat(readdirSync(directory).map((name) => readFileSync(join(directory, name))));

const canary = 'CANARIO-zanahoria-7731';
const contains = (haystack: Buffer, needle: string) =>
  haystack.includes(Buffer.from(needle, 'utf8')) ||
  haystack.includes(Buffer.from(needle, 'utf16le'));

async function storeWithCanary() {
  const directory = newDirectory();
  const file = join(directory, 'jarvis.db');
  const keyProvider = await newKey();
  const store = await openSqliteStore({ file, installationId, keyProvider });
  const draft = sampleDraft('b-1');
  draft.fragments[0]!.text = `${canary} y algo más`;
  await store.transaction((tx) => {
    tx.ensurePrincipal('hash-1', 'p-1', 1);
    tx.saveDraft(draft);
  });
  return { directory, file, keyProvider, store, draft };
}

describe('sqlite: persistencia y cifrado', () => {
  it('recupera el borrador al reabrir', async () => {
    const { file, keyProvider, store, draft } = await storeWithCanary();
    await store.close();
    const reopened = await openSqliteStore({ file, installationId, keyProvider });
    expect(await reopened.transaction((tx) => tx.getDraft('b-1'))).toEqual(draft);
    await reopened.close();
  });

  it('SEC-LOG-01: el texto dictado no aparece en los archivos', async () => {
    const { directory, store } = await storeWithCanary();
    expect(contains(filesIn(directory), canary)).toBe(false);
    await store.close();
    const written = filesIn(directory);
    expect(contains(written, canary)).toBe(false);
    // Control positivo: la búsqueda sí encuentra lo que se guarda en claro.
    expect(contains(written, installationId)).toBe(true);
  });

  it('la purga sobrescribe también el texto cifrado', async () => {
    const { directory, file, store } = await storeWithCanary();
    const db = new DatabaseSync(file, { readOnly: true });
    const blob = Buffer.from(db.prepare('SELECT text FROM fragments').get()!['text'] as Uint8Array);
    db.close();
    expect(filesIn(directory).includes(blob)).toBe(true);
    await store.transaction((tx) => purge(tx, 1000 + 72 * 3_600_000));
    await store.close();
    expect(filesIn(directory).includes(blob)).toBe(false);
  });

  it('sin clave maestra rechaza la operación y no crea el archivo', async () => {
    const file = join(newDirectory(), 'jarvis.db');
    const keyProvider = new MemoryKeyProvider();
    await expect(openSqliteStore({ file, installationId, keyProvider })).rejects.toThrow(
      KeyUnavailableError,
    );
    expect(existsSync(file)).toBe(false);
  });

  it('con otra clave rechaza la apertura sin tocar los datos', async () => {
    const { file, keyProvider, store, draft } = await storeWithCanary();
    await store.close();
    await expect(
      openSqliteStore({ file, installationId, keyProvider: await newKey() }),
    ).rejects.toThrow(DecryptionError);
    const again = await openSqliteStore({ file, installationId, keyProvider });
    expect(await again.transaction((tx) => tx.getDraft('b-1'))).toEqual(draft);
    await again.close();
  });

  it('SEC-TEN-01: otra instalación no ve nada', async () => {
    const { file, keyProvider, store } = await storeWithCanary();
    await store.close();
    const other = await openSqliteStore({ file, installationId: 'jv-otra', keyProvider });
    expect(await other.transaction((tx) => tx.listDrafts())).toEqual([]);
    expect(await other.transaction((tx) => tx.getDraft('b-1'))).toBeUndefined();
    await other.close();
  });

  it('un texto cifrado movido a otro fragmento no se descifra', async () => {
    const { file, store } = await storeWithCanary();
    const db = new DatabaseSync(file);
    db.exec('UPDATE fragments SET seq = 2');
    db.close();
    await expect(store.transaction((tx) => tx.getDraft('b-1'))).rejects.toThrow(DecryptionError);
    await store.close();
  });

  it('rechaza un esquema de una versión desconocida', async () => {
    const { file, keyProvider, store } = await storeWithCanary();
    await store.close();
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 99');
    db.close();
    await expect(openSqliteStore({ file, installationId, keyProvider })).rejects.toThrow(
      'versión de esquema desconocida',
    );
  });

  it('una transacción usada después de terminar no escribe', async () => {
    const { store } = await storeWithCanary();
    let late: (() => void) | undefined;
    await store.transaction((tx) => {
      late = () => tx.insertEpoch({ id: 'e', startedAt: 1, reason: 'red' });
    });
    expect(() => late!()).toThrow('ya terminó');
    expect(await store.transaction((tx) => tx.currentEpoch())).toBeUndefined();
    await store.close();
  });
});
