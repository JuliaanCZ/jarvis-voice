/**
 * El estado de la integración con Google de una instalación, en un archivo cifrado junto a la base
 * (`<base>.google`) con la clave local existente (AES-GCM, ligado a la instalación y al archivo).
 * Guarda el token de actualización, el calendario vinculado y el diario de la creación del
 * calendario. Nunca contiene texto dictado, el archivo de cliente ni códigos de autorización.
 *
 * La escritura es un archivo nuevo que se renombra: un corte nunca deja el estado a medias. Un
 * bloqueo con `wx` impide que dos `jarvis google login` creen cada uno su calendario.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

import type { FieldCipher } from '@jarvis/security';

export const googleFile = (db: string): string => `${db}.google`;

export type AuthLoss = 'autorizacion_requerida' | 'cliente_invalido' | 'ambito' | 'rechazo_401';

export interface Access {
  /** `requiere_autorizacion`: Google exigió autorizar de nuevo; la integración está detenida. */
  status: 'activo' | 'requiere_autorizacion';
  refreshToken: string;
  /** El cliente OAuth con el que se concedió; un cliente distinto no puede usar este token. */
  clientId: string;
  grantedAt: number;
  /** Solo si Google informó cuándo caduca el token de actualización. */
  refreshExpiresAt: number | null;
  lost: AuthLoss | null;
}

export interface LinkedCalendar {
  id: string;
  name: string;
  /** El marcador que Jarvis escribió en la descripción al crearlo. */
  marker: string;
  linkedAt: number;
}

/** Una creación que se inició y no se sabe cómo terminó. */
export interface CreationJournal {
  marker: string;
  startedAt: number;
  /** `en_curso`: el proceso se cortó antes de saber el resultado. `incierta`: se perdió la respuesta. */
  outcome: 'en_curso' | 'incierta';
}

export interface GoogleState {
  version: 1;
  access: Access | null;
  /** Token que se deshabilitó en local y que Google todavía no confirmó haber revocado. */
  pendingRevocation: string | null;
  revokedAt: number | null;
  calendar: LinkedCalendar | null;
  /** `inaccesible`: Google ya no deja ver el calendario vinculado (otra cuenta, otro cliente o borrado). */
  calendarProblem: 'inaccesible' | null;
  creation: CreationJournal | null;
}

export const emptyState = (): GoogleState => ({
  version: 1,
  access: null,
  pendingRevocation: null,
  revokedAt: null,
  calendar: null,
  calendarProblem: null,
  creation: null,
});

export class GoogleStateError extends Error {
  constructor() {
    super('el estado de Google no tiene la forma esperada');
    this.name = 'GoogleStateError';
  }
}

export class GoogleBusyError extends Error {
  constructor(readonly lockFile: string) {
    super(
      'otro «jarvis google login» está en curso o quedó un bloqueo abandonado; no se cambió nada. ' +
        `Si no hay ninguno en marcha, ciérralos todos y borra ${lockFile} a mano`,
    );
    this.name = 'GoogleBusyError';
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Solo acepta la forma exacta: un archivo alterado o de otra versión no se interpreta. */
export function parseState(raw: unknown): GoogleState {
  if (!object(raw) || raw['version'] !== 1) throw new GoogleStateError();
  const { access, calendar, creation, pendingRevocation, revokedAt, calendarProblem } = raw;
  const validAccess =
    access === null ||
    (object(access) &&
      (access['status'] === 'activo' || access['status'] === 'requiere_autorizacion') &&
      text(access['refreshToken']) &&
      text(access['clientId']) &&
      number(access['grantedAt']) &&
      (access['refreshExpiresAt'] === null || number(access['refreshExpiresAt'])) &&
      (access['lost'] === null || text(access['lost'])));
  const validCalendar =
    calendar === null ||
    (object(calendar) &&
      text(calendar['id']) &&
      text(calendar['name']) &&
      text(calendar['marker']) &&
      number(calendar['linkedAt']));
  const validCreation =
    creation === null ||
    (object(creation) &&
      text(creation['marker']) &&
      number(creation['startedAt']) &&
      (creation['outcome'] === 'en_curso' || creation['outcome'] === 'incierta'));
  if (
    !validAccess ||
    !validCalendar ||
    !validCreation ||
    !(calendarProblem === null || calendarProblem === 'inaccesible') ||
    !(pendingRevocation === null || text(pendingRevocation)) ||
    !(revokedAt === null || number(revokedAt))
  ) {
    throw new GoogleStateError();
  }
  return raw as unknown as GoogleState;
}

export class GoogleStateStore {
  constructor(
    readonly file: string,
    private readonly cipher: FieldCipher,
    private readonly installationId: string,
  ) {}

  #context() {
    return { installationId: this.installationId, table: 'google', column: 'estado', id: 'acceso' };
  }

  /** Un archivo ausente es un estado vacío; uno alterado o de otra clave lanza `DecryptionError`. */
  read(): GoogleState {
    if (!existsSync(this.file)) return emptyState();
    const plain = this.cipher.decrypt(readFileSync(this.file), this.#context());
    return parseState(JSON.parse(plain));
  }

  write(state: GoogleState): void {
    const temporary = `${this.file}.nuevo`;
    writeFileSync(temporary, this.cipher.encrypt(JSON.stringify(state), this.#context()), {
      mode: 0o600,
    });
    renameSync(temporary, this.file);
  }

  /** Lee, cambia y guarda sin esperas entre medias. */
  update(change: (state: GoogleState) => GoogleState): GoogleState {
    const next = change(this.read());
    this.write(next);
    return next;
  }

  /**
   * Exclusión entre procesos: falla enseguida si ya hay otro `login`. No hay recuperación
   * automática de un bloqueo abandonado (retirarlo sin que dos procesos coincidan no es seguro):
   * lo retira la persona a mano.
   */
  async withLock<T>(work: () => Promise<T>): Promise<T> {
    const lockFile = `${this.file}.lock`;
    const mine = `${process.pid}:${randomBytes(8).toString('hex')}`;
    try {
      writeFileSync(lockFile, mine, { flag: 'wx', mode: 0o600 });
    } catch {
      throw new GoogleBusyError(lockFile);
    }
    try {
      return await work();
    } finally {
      try {
        if (readFileSync(lockFile, 'utf8') === mine) unlinkSync(lockFile);
      } catch {
        // Ya no está.
      }
    }
  }
}

/** Para el estado resumido que ven `status`, `doctor` y el gateway. */
export type GoogleStatusKind =
  | 'sin_acceso'
  | 'revocado'
  | 'requiere_autorizacion'
  | 'creacion_incierta'
  | 'sin_calendario'
  | 'calendario_inaccesible'
  | 'activo';

/** Cuánto dura un token de actualización de un proyecto en modo Testing (H-11). */
export const TESTING_EXPIRY_MS = 7 * 24 * 60 * 60_000;
/** Con cuánta antelación avisa `doctor` de que el acceso está por caducar. */
export const EXPIRY_WARNING_MS = 24 * 60 * 60_000;

export interface GoogleStatus {
  kind: GoogleStatusKind;
  calendar: { id: string; name: string } | null;
  /** `revoke` deshabilitó el acceso en local, pero Google no confirmó la revocación. */
  revocationPending: boolean;
  /** Cuándo caduca el acceso, si se sabe (modo Testing o aviso de Google). */
  expiresAt: number | null;
  lost: AuthLoss | null;
}

export function summarize(state: GoogleState, audience: 'personal' | 'testing'): GoogleStatus {
  const access = state.access;
  const expiresAt =
    access === null
      ? null
      : (access.refreshExpiresAt ??
        (audience === 'testing' ? access.grantedAt + TESTING_EXPIRY_MS : null));
  const calendar = state.calendar ? { id: state.calendar.id, name: state.calendar.name } : null;
  const base = {
    calendar,
    revocationPending: state.pendingRevocation !== null,
    expiresAt,
    lost: access?.lost ?? null,
  };
  const kind = ((): GoogleStatusKind => {
    if (access === null) return state.revokedAt !== null ? 'revocado' : 'sin_acceso';
    if (access.status === 'requiere_autorizacion') return 'requiere_autorizacion';
    if (state.creation !== null) return 'creacion_incierta';
    if (calendar === null) return 'sin_calendario';
    return state.calendarProblem === null ? 'activo' : 'calendario_inaccesible';
  })();
  return { kind, ...base };
}

/** Deja anotado que Google exige autorizar de nuevo; el acceso no vuelve a usarse hasta entonces. */
export function markAuthLost(store: GoogleStateStore, why: AuthLoss): void {
  store.update((state) =>
    state.access === null
      ? state
      : { ...state, access: { ...state.access, status: 'requiere_autorizacion', lost: why } },
  );
}
