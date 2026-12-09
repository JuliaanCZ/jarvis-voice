/** Todo lo que sale hacia Alexa se escapa: lo dictado puede traer cualquier carácter. */

/** Alexa admite hasta 8 000 caracteres de SSML; se deja margen para las etiquetas. */
export const MAX_SPEECH_CHARS = 6_000;

// Caracteres de control salvo tabulación y salto de línea: el XML no los admite.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

export function escapeSsml(text: string): string {
  return text.replace(CONTROL, '').replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

/** Recorta por caracteres reales (no parte un par sustituto) antes de escapar. */
function clip(text: string): string {
  const chars = [...text];
  return chars.length <= MAX_SPEECH_CHARS
    ? text
    : `${chars.slice(0, MAX_SPEECH_CHARS - 1).join('')}…`;
}

export const speak = (text: string): string => `<speak>${escapeSsml(clip(text))}</speak>`;
