import { describe, expect, it } from 'vitest';

import {
  appendFragment,
  clip,
  correctLast,
  deleteLast,
  discard,
  draftContent,
  DraftTransitionError,
  markSent,
  newDraft,
  purgeContent,
  READBACK_LIMIT,
  readFragments,
  reopen,
  type Draft,
} from '../src/draft/draft.js';

const empty = () => newDraft({ id: 'b-1', owner: 'p-1', provider: null, now: 1 });
const add = (draft: Draft, text: string) => appendFragment(draft, { text, requestHash: 'r' }, 2);

describe('borrador', () => {
  it('tres fragmentos, corrección y borrado: solo se leen los vigentes', () => {
    let draft = add(add(add(empty(), 'primero'), 'segundo'), 'tercero');
    draft = correctLast(draft, { text: 'tercero corregido', requestHash: 'r' }, 3)!;
    expect(readFragments(draft)).toBe('1. primero 2. segundo 3. tercero corregido');
    draft = deleteLast(draft, 4)!;
    expect(readFragments(draft)).toBe('1. primero 2. segundo');
    expect(draftContent(draft)).toBe('primero\nsegundo');
    expect(draft.version).toBe(5);
    expect(draft.fragments.map((f) => f.status)).toEqual([
      'activo',
      'activo',
      'reemplazado',
      'borrado',
    ]);
  });

  it('borrar o corregir un borrador vacío no cambia nada', () => {
    expect(deleteLast(empty(), 2)).toBeNull();
    expect(correctLast(empty(), { text: 'x', requestHash: 'r' }, 2)).toBeNull();
  });

  it('quita caracteres de control y rechaza fragmentos vacíos', () => {
    expect(draftContent(add(empty(), '  uno\u001b[31m\n dos  '))).toBe('uno [31m dos');
    expect(() => add(empty(), '   ')).toThrow(DraftTransitionError);
  });

  it('recorta la lectura a 600 caracteres sin partir pares sustitutos', () => {
    const draft = add(add(empty(), '😀'.repeat(400)), '😀'.repeat(400));
    const read = readFragments(draft);
    expect([...read]).toHaveLength(READBACK_LIMIT);
    expect(read.endsWith('😀…')).toBe(true);
    expect(clip('corto')).toBe('corto');
  });

  it('un borrador enviado no admite cambios salvo que se reabra', () => {
    const sent = markSent(add(empty(), 'uno'), 3);
    expect(() => add(sent, 'dos')).toThrow(DraftTransitionError);
    expect(() => deleteLast(sent, 4)).toThrow(DraftTransitionError);
    expect(() => markSent(sent, 4)).toThrow(DraftTransitionError);
    expect(add(reopen(sent, 4), 'dos').version).toBe(2);
  });

  it('no envía vacío ni reabre lo que no está enviado', () => {
    expect(() => markSent(empty(), 2)).toThrow(DraftTransitionError);
    expect(() => reopen(empty(), 2)).toThrow(DraftTransitionError);
  });

  it('descartar conserva el contenido hasta la purga', () => {
    const discarded = discard(add(empty(), 'uno'), 3);
    expect(discarded.status).toBe('descartado');
    expect(draftContent(discarded)).toBe('uno');
    expect(() => discard(discarded, 4)).toThrow(DraftTransitionError);
    expect(purgeContent(discarded, 5)).toMatchObject({ status: 'vencido', fragments: [] });
    expect(purgeContent(markSent(add(empty(), 'uno'), 3), 5).status).toBe('enviado');
  });

  it('el mensaje de error no repite el contenido', () => {
    const sent = markSent(add(empty(), 'canario-secreto'), 3);
    expect(() => add(sent, 'canario-secreto')).toThrow(/^(?!.*canario).*$/);
  });
});
