import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { renderModel, serializeModel } from '@jarvis/alexa';
import { afterAll, describe, expect, it } from 'vitest';

import { skillRender } from '../src/commands/skill-render.js';

const directory = mkdtempSync(join(tmpdir(), 'jarvis skill '));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const capture = () => {
  const lines: string[] = [];
  return {
    lines,
    output: { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) },
  };
};

const DEMO = 'config/demo.config.yaml';
const expected = serializeModel(renderModel({ invocationName: 'asistente jarvis' }));

describe('jarvis skill render', () => {
  it('escribe el modelo es-US del nombre de invocación de la configuración', () => {
    const { lines, output } = capture();
    expect(skillRender({ file: DEMO }, output)).toBe(0);
    expect(lines.join('\n')).toBe(expected.trimEnd());
  });

  it('con --out escribe el archivo, crea las carpetas y es reproducible', () => {
    const first = join(directory, 'uno', 'es-US.json');
    const second = join(directory, 'dos', 'es-US.json');
    const { lines, output } = capture();
    expect(skillRender({ file: DEMO, out: first }, output)).toBe(0);
    expect(skillRender({ file: DEMO, out: second }, output)).toBe(0);
    expect(lines[0]).toContain('modelo es-US escrito en');
    expect(readFileSync(first, 'utf8')).toBe(expected);
    expect(readFileSync(second)).toEqual(readFileSync(first));
  });

  it('usa el nombre de invocación de la configuración', () => {
    const file = join(directory, 'otra.yaml');
    writeFileSync(
      file,
      readFileSync(DEMO, 'utf8').replace(
        'invocationName: asistente jarvis',
        'invocationName: mi asistente',
      ),
    );
    const { lines, output } = capture();
    expect(skillRender({ file }, output)).toBe(0);
    expect(JSON.parse(lines.join('\n')).interactionModel.languageModel.invocationName).toBe(
      'mi asistente',
    );
  });

  it('una configuración inválida sale con 1 y no escribe nada', () => {
    const file = join(directory, 'mala.yaml');
    writeFileSync(file, 'installation: {}\n');
    const out = join(directory, 'no-debe-existir.json');
    const { lines, output } = capture();
    expect(skillRender({ file, out }, output)).toBe(1);
    expect(lines.join('\n')).toContain('configuración inválida');
    expect(() => readFileSync(out)).toThrow();
  });

  it('un archivo inexistente o un destino imposible salen con 2', () => {
    const { output } = capture();
    expect(skillRender({ file: join(directory, 'no-existe.yaml') }, output)).toBe(2);
    const blocker = join(directory, 'archivo');
    writeFileSync(blocker, 'x');
    expect(skillRender({ file: DEMO, out: join(blocker, 'es-US.json') }, output)).toBe(2);
  });
});
