import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import { KeyUnavailableError } from '@jarvis/security';

import { calendarList } from './commands/calendar-list.js';
import { configValidate, type Output } from './commands/config-validate.js';
import { runDoctor, type DoctorEnvironment, type MasterKeyStatus } from './commands/doctor.js';
import { keysInit } from './commands/keys-init.js';
import { calibrateReport, calibrateStart } from './commands/calibrate.js';
import { gatewayCommand, productionDeps } from './commands/gateway.js';
import {
  googleDoctorCheck,
  googleLogin,
  googleRevoke,
  googleStatus,
  productionGoogleCli,
} from './commands/google.js';
import { pairOpen, productionPair, pairRevoke, pairStatus } from './commands/pair.js';
import { statusCommand } from './commands/status.js';
import { skillRender } from './commands/skill-render.js';
import { simulateCommand } from './commands/simulate-command.js';
import { systemKeyProvider } from './system-key.js';

const USAGE = `uso:
  jarvis config validate [--file <ruta>] [--strict] [--json]
  jarvis doctor [--file <ruta>] [--db <ruta>]
  jarvis simulate [--script <archivo>] [--db <ruta>]
  jarvis calendar list [--db <ruta>] [--file <ruta>]
  jarvis skill render [--file <ruta>] [--out <archivo>]
  jarvis gateway --db <ruta> [--file <ruta>]
  jarvis calibrate start --db <ruta> [--file <ruta>]
  jarvis calibrate report [--file <ruta>]
  jarvis status --db <ruta> [--file <ruta>]
  jarvis pair --db <ruta> [--file <ruta>]
  jarvis pair status --db <ruta> [--file <ruta>]
  jarvis pair revoke --id <identidad> --db <ruta> [--file <ruta>]
  jarvis google login --db <ruta> [--file <ruta>] [--crear-nuevo | --asociar <ID>]
  jarvis google status --db <ruta> [--file <ruta>] [--verificar]
  jarvis google revoke --db <ruta> [--file <ruta>]
  jarvis keys init --backend memory|dpapi`;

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

/** Solo lee: nunca crea la clave. */
async function masterKeyStatus(): Promise<MasterKeyStatus> {
  if (process.platform !== 'win32') return { level: 'ok', detail: 'solo aplica en Windows' };
  try {
    await systemKeyProvider().getKey();
    return { level: 'ok', detail: 'presente en el Administrador de credenciales de Windows' };
  } catch (error) {
    if (!(error instanceof KeyUnavailableError)) throw error;
    return { level: 'aviso', detail: error.message };
  }
}

/** Opciones que admite cada comando; cualquier otra es un error de uso. */
const COMMANDS: Record<string, readonly string[]> = {
  'config validate': ['file', 'strict', 'json'],
  doctor: ['file', 'db'],
  simulate: ['script', 'db'],
  'calendar list': ['db', 'file'],
  'keys init': ['backend'],
  'skill render': ['file', 'out'],
  gateway: ['file', 'db'],
  'calibrate start': ['file', 'db'],
  'calibrate report': ['file'],
  status: ['file', 'db'],
  pair: ['file', 'db'],
  'pair status': ['file', 'db'],
  'pair revoke': ['file', 'db', 'id'],
  'google login': ['file', 'db', 'crear-nuevo', 'asociar'],
  'google status': ['file', 'db', 'verificar'],
  'google revoke': ['file', 'db'],
};

async function main(argv: string[], output: Output): Promise<number> {
  const usage = () => {
    output.err(`argumentos incorrectos\n${USAGE}`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        file: { type: 'string' },
        strict: { type: 'boolean' },
        json: { type: 'boolean' },
        script: { type: 'string' },
        db: { type: 'string' },
        backend: { type: 'string' },
        out: { type: 'string' },
        id: { type: 'string' },
        'crear-nuevo': { type: 'boolean' },
        asociar: { type: 'string' },
        verificar: { type: 'boolean' },
      },
    });
  } catch {
    return usage();
  }

  const { values, positionals } = parsed;
  const command = positionals.join(' ');
  const allowed = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!allowed || Object.keys(values).some((option) => !allowed.includes(option))) return usage();

  switch (command) {
    case 'config validate':
      return configValidate(
        {
          file: values.file ?? 'jarvis.config.yaml',
          strict: values.strict ?? false,
          json: values.json ?? false,
        },
        output,
      );
    case 'doctor': {
      const google = await googleDoctorCheck(
        { file: values.file ?? 'jarvis.config.yaml', db: values.db },
        Date.now(),
      );
      const environment = {
        ...systemEnvironment,
        masterKey: await masterKeyStatus(),
        ...(google ? { google } : {}),
      };
      const report = runDoctor(environment, values.file);
      output.out(report.lines.join('\n'));
      return report.exitCode;
    }
    case 'simulate':
      return simulateCommand({ script: values.script, db: values.db }, output);
    case 'skill render':
      return skillRender({ file: values.file ?? 'jarvis.config.yaml', out: values.out }, output);
    case 'gateway':
      if (!values.db) return usage();
      return gatewayCommand({ file: values.file ?? 'jarvis.config.yaml', db: values.db }, output);
    case 'status':
      if (!values.db) return usage();
      return statusCommand({ file: values.file ?? 'jarvis.config.yaml', db: values.db }, output);
    case 'calibrate report':
      return calibrateReport(values.file ?? 'jarvis.config.yaml', output);
    case 'calibrate start': {
      if (!values.db) return usage();
      const lines = createInterface({ input: process.stdin });
      return calibrateStart({ file: values.file ?? 'jarvis.config.yaml', db: values.db }, output, {
        ...productionDeps,
        lines,
      });
    }
    case 'pair':
    case 'pair status':
    case 'pair revoke': {
      if (!values.db) return usage();
      const target = { file: values.file ?? 'jarvis.config.yaml', db: values.db };
      if (command === 'pair status') return pairStatus(target, output);
      if (command === 'pair revoke') {
        return values.id ? pairRevoke({ ...target, id: values.id }, output) : usage();
      }
      const stop = new AbortController();
      process.once('SIGINT', () => stop.abort());
      return pairOpen(target, output, { ...productionPair, signal: stop.signal });
    }
    case 'google login':
    case 'google status':
    case 'google revoke': {
      if (!values.db) return usage();
      const target = { file: values.file ?? 'jarvis.config.yaml', db: values.db };
      if (command === 'google revoke') return googleRevoke(target, output);
      if (command === 'google status') {
        return googleStatus(target, { verify: values.verificar ?? false }, output);
      }
      if (values['crear-nuevo'] && values.asociar !== undefined) return usage();
      const resolution = values['crear-nuevo']
        ? ({ kind: 'crear_nuevo' } as const)
        : values.asociar !== undefined
          ? ({ kind: 'asociar', calendarId: values.asociar } as const)
          : undefined;
      const stop = new AbortController();
      process.once('SIGINT', () => stop.abort());
      return googleLogin(target, resolution, output, {
        ...productionGoogleCli,
        signal: stop.signal,
      });
    }
    case 'calendar list':
      return calendarList({ db: values.db, file: values.file }, output);
    default:
      if (values.backend !== 'memory' && values.backend !== 'dpapi') return usage();
      return keysInit(values.backend, output);
  }
}

process.exitCode = await main(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
});
