/** Todo lo que Jarvis dice. Las lecturas llegan ya recortadas. */

const MORE = '¿Hay algo más que quieras agregar?';
const account = (name: string, profile: string) => `${name}, cuenta «${profile}»`;

/** «A», «A o B», «A, B o C». */
export const joinNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} o ${names.at(-1)}`;

const enabledWord = (feminine: boolean | undefined) => (feminine ? 'habilitada' : 'habilitado');

const GUARDADO = (kind: 'entrega' | 'prueba' | 'estudio') =>
  kind === 'entrega' ? 'esa entrega' : kind === 'prueba' ? 'esa prueba' : 'ese bloque de estudio';

export const replies = {
  catchingUp: 'Jarvis se está poniendo al día; inténtalo en un momento.',
  repeatedRequest: 'Esa solicitud ya la había recibido; no hice nada más.',
  late: 'Eso tardó demasiado en llegar y no hice nada. Repítelo.',
  help:
    'Dicta lo que necesitas. Puedes decir «borra lo último», «corrige lo último», ' +
    '«¿qué entendiste?», «continúa», «cancela», «descarta el borrador», «reintenta», ' +
    '«¿cómo va mi pedido?» o «listo, procesa». Para el calendario di «agrega una entrega», «agrega una prueba» ' +
    'o «agrega un bloque de estudio».',
  bareAnswer: '«Sí», «no» y «listo» no envían ni descartan nada. Para enviar di «listo, procesa».',
  silence: '',

  noted: `Anotado. ${MORE}`,
  corrected: `Corregido. ${MORE}`,
  deleted: `Borré lo último. ${MORE}`,
  deletedAll: 'Borré lo último; el borrador quedó vacío.',
  pendingChanged: 'Cambié el pedido pendiente; habrá que confirmarlo de nuevo.',
  tooLong: 'Con eso el borrador sería demasiado largo; no lo agregué.',
  nothingToDelete: 'No queda nada que borrar.',
  sayCorrection: 'Dime cómo queda.',
  noDraft: 'No hay un borrador abierto.',
  nothingPending: 'No tienes un borrador pendiente.',
  emptyOpenDraft: 'El borrador está vacío. Dime qué quieres anotar o pide descartarlo.',
  emptyDraft: 'El borrador está vacío; no envié nada.',
  read: (reading: string) => `Esto entendí: ${reading}. ${MORE}`,
  resume: (reading: string) => `Retomemos. Tienes: ${reading}. ${MORE}`,

  cancelledKeepingDraft: 'De acuerdo. El borrador queda guardado; di «continúa» para retomarlo.',
  cancelled: 'De acuerdo.',
  askDiscard: '¿Seguro que descarto el borrador? Di «sí, descártalo».',
  discarded: 'Borrador descartado.',
  notDiscarded: 'No descarté nada. Para descartarlo, di primero «descarta el borrador».',

  askMoreFirst: `Antes de enviar: ${MORE}`,
  providerSet: (name: string, profile: string) => `Lo haré con ${account(name, profile)}. ${MORE}`,
  noneEnabled: 'Ninguna IA está habilitada. No envié nada; tu borrador queda guardado.',
  notedNoneEnabled: 'Anotado. Ninguna IA está habilitada; por ahora no podré enviarlo.',
  chooseProvider: (names: readonly string[]) =>
    names.length === 1
      ? `¿Lo hago con ${names[0]}? Dime «con ${names[0]}».`
      : `¿Con cuál lo hago: ${joinNames(names)}? Dime, por ejemplo, «con ${names[0]}».`,
  providerDisabled: (name: string, options: readonly string[], feminine?: boolean) =>
    `${name} no está ${enabledWord(feminine)}. ` +
    (options.length === 0
      ? 'Ninguna IA está habilitada; lo dejo pendiente en el borrador.'
      : `¿Lo hago con ${joinNames(options)} o lo dejo pendiente?`),
  providerAmbiguous: (mentioned: readonly string[], options: readonly string[]) =>
    `Mencionaste ${joinNames(mentioned)}. ` +
    (options.length === 0
      ? 'Ninguna IA está habilitada; lo dejo pendiente en el borrador.'
      : `¿Con cuál lo hago: ${joinNames(options)}?`),
  notedWithProvider: (name: string, profile: string) =>
    `Anotado; lo haré con ${account(name, profile)}. ${MORE}`,
  noDraftForProvider: 'Todavía no hay un borrador. Dicta primero lo que necesitas.',
  providerLocked: (name: string) =>
    `Ese pedido ya está asignado a ${name}; no lo cambio por otra IA. Si quieres otra, díctalo de nuevo.`,
  pendingReplaced: 'Cancelé el pedido que esperaba confirmación.',
  providerGone: (name: string) =>
    `Ese pedido era para ${name}, que ya no está habilitado; no envié nada.`,
  received: (name: string) => `Enviado a ${name}. Pregúntame «¿cómo va mi pedido?»`,
  noOrder: 'No tienes ningún pedido de IA.',
  orderQueued: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} está en cola; todavía no empezó.`,
  orderRunning: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} está en curso. Pregúntame de nuevo en un momento.`,
  orderDone: (name: string, time: string) => `Tu pedido a ${name} de las ${time} ya terminó.`,
  orderFailed: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} falló. Para otro intento, di «reintenta».`,
  orderQuota: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} no se hizo: ya no hay cupo disponible. ` +
    'Para otro intento, di «reintenta».',
  orderWaiting: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} espera tu confirmación. Di «continúa» para revisarlo.`,
  orderCancelled: (name: string, time: string) => `Tu pedido a ${name} de las ${time} se canceló.`,
  orderNeedsData: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} espera tus respuestas.`,
  alreadyInProgress: 'Ese pedido ya se envió; está en curso.',
  alreadyDone: 'Ese pedido ya se envió y terminó.',
  nothingToSend: 'No hay un borrador para enviar.',
  notCompleted: 'El último pedido no se completó. Para otro intento, di «reintenta».',
  confirmPending: (name: string, profile: string, reading: string) =>
    `Pedido pendiente para ${account(name, profile)}. Empieza así: ${reading}. ` +
    '¿Lo envío? Di «listo, procesa».',

  openDraftBlocksRetry:
    'Tienes un borrador abierto. Envíalo o descártalo antes de reintentar otro pedido.',
  nothingToRetry: 'No hay un pedido que reintentar.',
  retryRunning: 'Ese pedido está en curso; no hace falta reintentarlo.',
  retryDone: 'Ese pedido ya terminó; no se reintenta.',
  retryNeedsData: 'Ese pedido espera tus respuestas; no se reintenta.',
  retryCancelled: 'Ese pedido se canceló; díctalo de nuevo.',
  contentGone: 'Ya no guardo el contenido de ese pedido; díctalo de nuevo.',
  retryReady: (name: string, profile: string, attempt: number, reading: string) =>
    `Preparé el intento ${attempt} para ${account(name, profile)}: ${reading}. ${MORE}`,

  /* Captura guiada de calendario */
  captureBusy: 'Estamos con un evento de calendario. Termínalo o di «cancela».',
  captureWaiting:
    'Para guardar lo que te leí di «sí, guárdalo». Para cambiar algo di «cambia el título», ' +
    '«cambia la fecha», «cambia la hora» o «cambia la duración».',
  notUnderstood: 'No te entendí.',
  nothingToSave: 'No hay nada listo para guardar.',
  calendarUnavailable:
    'Ahora no puedo guardar en tu calendario. Revisa Jarvis en tu computadora y vuelve a intentarlo.',
  destinationChanged:
    'Eso era para otro calendario y ya no se guarda aquí. Di «cancela» y vuelve a dictarlo.',
  alreadySaved: 'Eso ya quedó guardado; no hice nada más.',
  noCapture: 'No hay un evento a medias.',
  readFirst: 'Antes de guardar tengo que leértelo.',
  readingExpired: 'Esa lectura ya venció.',
  readingChanged: 'Eso cambió después de leértelo.',
  readingElsewhere: 'Esa lectura era de otra conversación.',
  saved: (count: number) => (count === 1 ? 'Guardada.' : 'Guardadas.'),
  duplicate: (kind: 'entrega' | 'prueba' | 'estudio') =>
    `Ya tienes ${GUARDADO(kind)} guardad${kind === 'estudio' ? 'o' : 'a'}.`,
  noFieldToChange: 'No hay nada que cambiar todavía.',
  noDurationToChange: 'Una entrega no tiene duración.',
  fixedItem: 'Eso ya estaba propuesto y no se edita aquí; di «cancela» y vuelve a crearlo.',
  cancelledKeepingCapture: 'De acuerdo. El evento queda a medias; di «continúa» para retomarlo.',
  askDiscardCapture: '¿Seguro que descarto el evento? Di «sí, descártalo».',
  discardedCapture: 'Evento descartado.',
  resumeCapture: 'Retomemos.',
  nothingLeft: 'No queda nada pendiente.',

  greeting: 'Hola.',
  whatDoYouNeed: '¿Qué necesitas?',
  openDraftNotice: 'Tienes un borrador pendiente; di «continúa» para retomarlo.',
  pendingNotice: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} no se envió y necesita que lo confirmes. ` +
    'Di «continúa» para revisarlo.',
  providerStoppedNotice: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} quedó detenido: ${name} ya no está habilitado. ` +
    'No lo cambio por otra IA; si quieres otra, díctalo de nuevo.',
  providerUnclearNotice: (name: string, time: string, options: string[]) =>
    `Tu pedido a ${name} de las ${time} espera que aclares con qué IA lo envío: ${joinNames(options)}. ` +
    'No lo envío hasta que elijas.',
  pendingAfterDraft: (name: string, time: string) =>
    `También queda sin enviar tu pedido a ${name} de las ${time}.`,
  unsavedNotice: (count: number) =>
    count === 1
      ? 'Lo que aprobaste antes no llegó al calendario.'
      : `${count} cosas que aprobaste antes no llegaron al calendario.`,
  openCaptureNotice: 'Tienes un evento de calendario a medias; di «continúa» para retomarlo.',
  interruptedNotice: (name: string, time: string) =>
    `Tu pedido a ${name} de las ${time} quedó interrumpido. Para otro intento, di «reintenta».`,
};
