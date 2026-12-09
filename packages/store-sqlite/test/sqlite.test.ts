import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { purge, StoreConflictError } from '@jarvis/core';
import { DecryptionError, KeyUnavailableError, MemoryKeyProvider } from '@jarvis/security';
import { afterAll, describe, expect, it } from 'vitest';

import { describePurgeContract } from '../../core/test/purge-contract.js';
import {
  describeStoreContract,
  sampleAction,
  sampleApproval,
  sampleCapture,
  sampleDraft,
  sampleIdentity,
  sampleWindow,
  samplePayload,
  sampleProposal,
} from '../../core/test/store-contract.js';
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

describe('sqlite: captura guiada, propuestas y migración', () => {
  it('SEC-LOG-01: el título dictado y la carga de la propuesta no aparecen en los archivos', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const store = await openSqliteStore({ file, installationId, keyProvider: await newKey() });
    const capture = sampleCapture('c-1');
    capture.items[0]!.title = `${canary} título`;
    capture.items[0]!.dateExpression = `${canary} fecha`;
    const proposal = sampleProposal('r-1');
    proposal.payload = samplePayload(`${canary} propuesta`);
    await store.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.saveCapture(capture);
      tx.insertProposal(proposal);
    });
    expect(await store.transaction((tx) => tx.getCapture('c-1')?.items[0]?.title)).toContain(
      canary,
    );
    await store.close();
    expect(contains(filesIn(directory), canary)).toBe(false);
  });

  it('la purga sobrescribe también la carga cifrada de una propuesta', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const store = await openSqliteStore({ file, installationId, keyProvider });
    await store.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.insertProposal(sampleProposal('r-1'));
    });
    await store.transaction((tx) => tx.updateProposal({ ...sampleProposal('r-1'), payload: null }));
    await store.close();
    const db = new DatabaseSync(file);
    const row = db.prepare('SELECT payload FROM proposals').get();
    db.close();
    expect(row?.['payload']).toBeNull();
  });

  it('una carga movida a otra propuesta no se descifra', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const store = await openSqliteStore({ file, installationId, keyProvider });
    await store.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.insertProposal(sampleProposal('r-1'));
      tx.insertProposal(sampleProposal('r-2'));
    });
    const db = new DatabaseSync(file);
    db.exec(
      "UPDATE proposals SET payload = (SELECT payload FROM proposals WHERE id = 'r-1') WHERE id = 'r-2'",
    );
    db.close();
    await expect(store.transaction((tx) => tx.getProposal('r-2'))).rejects.toThrow(DecryptionError);
    await store.close();
  });

  it('una base del PR-2 se abre, conserva sus borradores y estrena las tablas nuevas', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    // La base tal como la dejaba el PR-2: solo la migración 0001.
    const old = await openSqliteStore({ file, installationId, keyProvider, maxSchemaVersion: 1 });
    const draft = sampleDraft('b-1');
    draft.fragments[0]!.text = `${canary} del PR-2`;
    await old.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.saveDraft(draft);
      tx.insertEpoch({ id: 'e-1', startedAt: 1, reason: 'arranque' });
      tx.audit({ at: 5, event: 'borrador_abierto', draftId: 'b-1', jobId: null, code: null });
    });
    await old.close();
    const before = new DatabaseSync(file);
    expect(before.prepare('PRAGMA user_version').get()?.['user_version']).toBe(1);
    expect(
      before.prepare("SELECT name FROM sqlite_master WHERE name = 'captures'").get(),
    ).toBeUndefined();
    before.close();

    const store = await openSqliteStore({ file, installationId, keyProvider });
    expect(await store.transaction((tx) => tx.getDraft('b-1'))).toEqual(draft);
    expect(await store.transaction((tx) => tx.currentEpoch()?.id)).toBe('e-1');
    expect(await store.transaction((tx) => tx.listAudit())).toEqual([
      { at: 5, event: 'borrador_abierto', draftId: 'b-1', jobId: null, code: null },
    ]);
    await store.transaction((tx) => {
      tx.saveCapture(sampleCapture('c-1'));
      tx.insertProposal(sampleProposal('r-1'));
      tx.insertApproval(sampleApproval('v-1', 'r-1'));
    });
    await store.close();

    const after = new DatabaseSync(file);
    expect(after.prepare('PRAGMA user_version').get()?.['user_version']).toBe(5);
    after.close();
    // Y se puede volver a abrir sin repetir la migración.
    const again = await openSqliteStore({ file, installationId, keyProvider });
    expect(await again.transaction((tx) => tx.getApproval('v-1')?.proposalId)).toBe('r-1');
    expect(await again.transaction((tx) => tx.getDraft('b-1'))).toEqual(draft);
    await again.close();
  });

  it('una base de la versión 2 conserva capturas, propuestas y aprobaciones y estrena las acciones', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const old = await openSqliteStore({ file, installationId, keyProvider, maxSchemaVersion: 2 });
    const capture = sampleCapture('c-1');
    capture.items[0]!.title = `${canary} de la versión 2`;
    await old.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.saveCapture(capture);
      tx.insertProposal(sampleProposal('r-1'));
      tx.insertApproval(sampleApproval('v-1', 'r-1'));
    });
    await old.close();
    const before = new DatabaseSync(file);
    expect(before.prepare('PRAGMA user_version').get()?.['user_version']).toBe(2);
    expect(
      before.prepare("SELECT name FROM sqlite_master WHERE name = 'actions'").get(),
    ).toBeUndefined();
    before.close();

    const store = await openSqliteStore({ file, installationId, keyProvider });
    expect(await store.transaction((tx) => tx.getCapture('c-1'))).toEqual(capture);
    expect(await store.transaction((tx) => tx.getProposal('r-1'))).toEqual(sampleProposal('r-1'));
    expect(await store.transaction((tx) => tx.getApproval('v-1')?.proposalId)).toBe('r-1');
    await store.transaction((tx) => tx.insertAction(sampleAction('x-1', 'r-1')));
    expect(await store.transaction((tx) => tx.getAction('x-1')?.status)).toBe('pendiente');
    await store.close();
    const after = new DatabaseSync(file);
    expect(after.prepare('PRAGMA user_version').get()?.['user_version']).toBe(5);
    after.close();
  });

  it('una base de la versión 3 conserva sus acciones y estrena la lista de identidades', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const old = await openSqliteStore({ file, installationId, keyProvider, maxSchemaVersion: 3 });
    await old.transaction((tx) => {
      tx.ensurePrincipal('hash-1', 'p-1', 1);
      tx.insertProposal(sampleProposal('r-1'));
      tx.insertAction(sampleAction('x-1', 'r-1'));
    });
    await old.close();
    const before = new DatabaseSync(file);
    expect(before.prepare('PRAGMA user_version').get()?.['user_version']).toBe(3);
    expect(
      before.prepare("SELECT name FROM sqlite_master WHERE name = 'identities'").get(),
    ).toBeUndefined();
    before.close();

    const store = await openSqliteStore({ file, installationId, keyProvider });
    expect(await store.transaction((tx) => tx.getAction('x-1')?.status)).toBe('pendiente');
    await store.transaction((tx) => tx.insertIdentity(sampleIdentity('i-1', 'huella')));
    expect(await store.transaction((tx) => tx.getIdentity('huella')?.id)).toBe('i-1');
    await store.close();
  });

  it('la lista de identidades está aislada por instalación', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const a = await openSqliteStore({ file, installationId, keyProvider });
    await a.transaction((tx) => tx.insertIdentity(sampleIdentity('i-1', 'huella')));
    await a.close();
    const b = await openSqliteStore({
      file,
      installationId: 'jv-otrainstalacionotrainstal',
      keyProvider,
    });
    expect(await b.transaction((tx) => tx.getIdentity('huella'))).toBeUndefined();
    expect(await b.transaction((tx) => tx.listIdentities())).toEqual([]);
    await b.close();
  });

  it('una base de la versión 4 conserva sus identidades y estrena las ventanas de emparejamiento', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const old = await openSqliteStore({ file, installationId, keyProvider, maxSchemaVersion: 4 });
    await old.transaction((tx) => tx.insertIdentity(sampleIdentity('i-1', 'huella')));
    await old.close();
    const before = new DatabaseSync(file);
    expect(before.prepare('PRAGMA user_version').get()?.['user_version']).toBe(4);
    expect(
      before.prepare("SELECT name FROM sqlite_master WHERE name = 'pairing_windows'").get(),
    ).toBeUndefined();
    before.close();

    const store = await openSqliteStore({ file, installationId, keyProvider });
    expect(await store.transaction((tx) => tx.getIdentity('huella')?.id)).toBe('i-1');
    expect(await store.transaction((tx) => tx.getPairingWindow())).toBeUndefined();
    await store.close();
  });

  it('la ventana de emparejamiento sobrevive a un reinicio y se actualiza', async () => {
    const directory = newDirectory();
    const file = join(directory, 'jarvis.db');
    const keyProvider = await newKey();
    const first = await openSqliteStore({ file, installationId, keyProvider });
    const older = sampleWindow('w-1');
    const newer = sampleWindow('w-2');
    await first.transaction((tx) => {
      tx.insertPairingWindow(older);
      tx.insertPairingWindow(newer);
      tx.updatePairingWindow({ ...newer, failedAttempts: 2, closedAt: 9000 });
    });
    await first.close();
    const second = await openSqliteStore({ file, installationId, keyProvider });
    expect(await second.transaction((tx) => tx.getPairingWindow())).toEqual({
      ...newer,
      failedAttempts: 2,
      closedAt: 9000,
    });
    await expect(
      second.transaction((tx) => tx.updatePairingWindow(sampleWindow('w-9'))),
    ).rejects.toThrow(StoreConflictError);
    await second.close();
  });
});
