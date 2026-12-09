import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { renderModel, serializeModel } from '@jarvis/alexa';
import { ConfigReadError, formatResult, loadConfigFile } from '@jarvis/config';

import type { Output } from './config-validate.js';

export interface SkillRenderCommand {
  file: string;
  /** Si falta, el modelo se escribe en la salida estándar. */
  out?: string | undefined;
}

/** Códigos de salida: 0 bien, 1 configuración inválida, 2 archivo ilegible o no escribible. */
export function skillRender(command: SkillRenderCommand, output: Output): number {
  try {
    // El modelo solo depende del nombre de invocación: un aviso de calibración no lo impide.
    const { result, config } = loadConfigFile(command.file);
    if (!config) {
      output.err(formatResult(result));
      return 1;
    }
    const text = serializeModel(renderModel({ invocationName: config.alexa.invocationName }));
    if (command.out === undefined) {
      output.out(text.trimEnd());
      return 0;
    }
    mkdirSync(dirname(command.out), { recursive: true });
    writeFileSync(command.out, text);
    output.out(`modelo es-US escrito en ${command.out}`);
    return 0;
  } catch (error) {
    if (error instanceof ConfigReadError) {
      output.err(error.message);
    } else {
      output.err('no se pudo escribir el modelo');
    }
    return 2;
  }
}
