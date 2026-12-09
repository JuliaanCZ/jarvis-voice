import { ConfigReadError, formatResult, validateConfigFile } from '@jarvis/config';

export interface Output {
  out(text: string): void;
  err(text: string): void;
}

export interface ValidateCommand {
  file: string;
  strict: boolean;
  json: boolean;
}

/** Códigos de salida: 0 válida, 1 inválida, 2 archivo ilegible. */
export function configValidate(command: ValidateCommand, output: Output): number {
  try {
    const result = validateConfigFile(command.file, { strict: command.strict });
    output.out(command.json ? JSON.stringify(result) : formatResult(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof ConfigReadError)) throw error;
    output.err(error.message);
    return 2;
  }
}
