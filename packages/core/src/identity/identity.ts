/** Las personas que pueden hablar con Jarvis desde un Echo: la lista permitida (plan §8.8). */

/**
 * Una identidad emparejada. Solo se guardan huellas con clave: ni el `userId` ni el `personId` de
 * Alexa aparecen en claro en ningún sitio.
 */
export interface Identity {
  id: string;
  userHash: string;
  /** La huella del `personId` con que se emparejó, si Alexa lo entregó. */
  personHash: string | null;
  /** ¿Alexa entregó `personId` en alguna solicitud de esta identidad? (D-6: solo se mide.) */
  personSeen: boolean;
  pairedAt: number;
  /** Una identidad revocada ya no abre nada; volver a emparejarla la reactiva. */
  revokedAt: number | null;
}

export const isActive = (identity: Identity | undefined): identity is Identity =>
  identity !== undefined && identity.revokedAt === null;

/** Una ventana de emparejamiento explícita: un código de un solo uso con caducidad. */
export interface PairingWindow {
  id: string;
  /** Huella con clave del código: el código en claro nunca se guarda. */
  codeHash: string;
  openedAt: number;
  expiresAt: number;
  failedAttempts: number;
  /** Cuando un código correcto la consumió. */
  consumedAt: number | null;
  /** Cuando se cerró sin emparejar: por intentos agotados, por una ventana nueva o por la persona. */
  closedAt: number | null;
}
