import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { configValidate, type Output } from './commands/config-validate.js';
import { runDoctor, type DoctorEnvironment } from './commands/doctor.js';

const USAGE = `uso:
  jarvis config validate [--file <ruta>] [--strict] [--json]
  jarvis doctor [--file <ruta>]`;

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const systemEnvironment: DoctorEnvironment = {
  root: ROOT,
  nodeVersion: process.versions.node,
  platform: `${process.platform}-${process.arch}`,
  version(command) {
    try {
      // Cadena fija, sin datos externos; pnpm en Windows es un .cmd y necesita shell.
      return execSync(`${command} --version`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    } catch {
      return undefined;
    }
  },
};

function main(argv: string[], output: Output): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        file: { type: 'string' },
        strict: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
  } catch {
    output.err(`argumentos incorrectos\n${USAGE}`);
    return 2;
  }

  const { values, positionals } = parsed;
  const command = positionals.join(' ');
  if (command === 'config validate') {
    return configValidate(
      { file: values.file ?? 'jarvis.config.yaml', strict: values.strict, json: values.json },
      output,
    );
  }
  if (command === 'doctor' && !values.strict && !values.json) {
    const report = runDoctor(systemEnvironment, values.file);
    output.out(report.lines.join('\n'));
    return report.exitCode;
  }
  output.err(`argumentos incorrectos\n${USAGE}`);
  return 2;
}

process.exitCode = main(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
