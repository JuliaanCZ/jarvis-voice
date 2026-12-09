/** Huellas con clave: el núcleo nunca guarda ni compara identificadores externos en claro. */
export type FingerprintDomain =
  | 'usuario'
  | 'sesion'
  | 'solicitud'
  | 'contenido'
  /** Carga canónica de una propuesta (`payload_hash`). */
  | 'propuesta'
  /** Clave de duplicado semántico (`jv_dedupe`). */
  | 'duplicado'
  /** Identificador de evento derivado de una propuesta. */
  | 'evento'
  /** La lista de propuestas que se leyó. */
  | 'lectura'
  /** El `personId` que Alexa entrega cuando reconoce la voz. */
  | 'persona'
  /** El código de cuatro dígitos de una ventana de emparejamiento. */
  | 'emparejamiento';

export type Fingerprint = (domain: FingerprintDomain, value: string) => string;
