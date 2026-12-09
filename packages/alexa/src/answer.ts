/** De una solicitud verificada a la respuesta de Alexa, pasando por la API de turnos. */
import type { Entrada, Salida } from '@jarvis/core';

import type { AlexaEnvelope } from './envelope.js';
import { ending, listening, silent, type AlexaResponse } from './respond.js';
import { translate } from './translate.js';

export type Turno = (entrada: Entrada) => Promise<Salida>;

export const NOT_HEARD = 'No te escuché bien. Dilo otra vez.';
export const NOT_UNDERSTOOD = 'No entendí eso. Di «ayuda» para escuchar las opciones.';

/**
 * Una sesión sigue abierta salvo que el núcleo pida cerrarla: así cada frase llega sin frase
 * portadora. Al terminar la sesión (por silencio o por «cancela») el borrador no se toca: vive en
 * el almacenamiento, no en la sesión de Alexa.
 */
export async function answer(envelope: AlexaEnvelope, turno: Turno): Promise<AlexaResponse> {
  const translation = translate(envelope);
  switch (translation.kind) {
    case 'vacio':
      return listening(NOT_HEARD);
    case 'no_entendido':
      return listening(NOT_UNDERSTOOD);
    case 'fin':
      // Alexa no admite voz aquí, pero el núcleo debe enterarse para cerrar sus preguntas.
      await turno(translation.entrada);
      return silent();
    case 'turno': {
      const salida = await turno(translation.entrada);
      const closes = salida.efectos.some((efecto) => efecto.tipo === 'fin_sesion');
      return closes ? ending(salida.respuesta) : listening(salida.respuesta);
    }
  }
}
