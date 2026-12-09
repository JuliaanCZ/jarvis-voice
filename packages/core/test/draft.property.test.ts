import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  activeFragments,
  appendFragment,
  correctLast,
  deleteLast,
  discard,
  DraftTransitionError,
  markSent,
  newDraft,
  READBACK_LIMIT,
  readFragments,
  reopen,
  type Draft,
} from '../src/draft/draft.js';

const text = fc.string({ minLength: 1, maxLength: 300 }).filter((s) => s.trim() !== '');
const operation = fc.oneof(
  fc.record({ op: fc.constant('add' as const), text }),
  fc.record({ op: fc.constant('correct' as const), text }),
  fc.record({ op: fc.constantFrom('delete', 'send', 'reopen', 'discard') }),
);

type Operation = typeof operation extends fc.Arbitrary<infer T> ? T : never;

function apply(draft: Draft, step: Operation): Draft {
  const fragment = { text: 'text' in step ? step.text : '', requestHash: 'r' };
  switch (step.op) {
    case 'add':
      return appendFragment(draft, fragment, 1);
    case 'correct':
      return correctLast(draft, fragment, 1) ?? draft;
    case 'delete':
      return deleteLast(draft, 1) ?? draft;
    case 'send':
      return markSent(draft, 1);
    case 'reopen':
      return reopen(draft, 1);
    default:
      return discard(draft, 1);
  }
}

describe('propiedades del borrador', () => {
  it('en cualquier secuencia se mantienen los invariantes', () => {
    fc.assert(
      fc.property(fc.array(operation, { maxLength: 40 }), (steps) => {
        let draft = newDraft({ id: 'b', owner: 'p', provider: null, now: 0 });
        for (const step of steps) {
          const before = JSON.stringify(draft);
          let next: Draft;
          try {
            next = apply(draft, step);
          } catch (error) {
            // Una operación rechazada no deja cambios a medias.
            expect(error).toBeInstanceOf(DraftTransitionError);
            expect(JSON.stringify(draft)).toBe(before);
            continue;
          }
          expect(JSON.stringify(draft)).toBe(before);

          const changed = JSON.stringify(next.fragments) !== JSON.stringify(draft.fragments);
          expect(next.version).toBe(draft.version + (changed ? 1 : 0));
          if (draft.status === 'descartado') expect(next).toEqual(draft);
          if (next.status === 'enviado') expect(activeFragments(next).length).toBeGreaterThan(0);

          const seqs = next.fragments.map((f) => f.seq);
          expect(seqs).toEqual(seqs.map((_, i) => i + 1));
          expect([...readFragments(next)].length).toBeLessThanOrEqual(READBACK_LIMIT);
          draft = next;
        }
      }),
    );
  });

  it('la lectura contiene exactamente los fragmentos vigentes', () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 10 }), (words) => {
        let draft = newDraft({ id: 'b', owner: 'p', provider: null, now: 0 });
        for (const word of words) {
          draft = appendFragment(draft, { text: word, requestHash: 'r' }, 1);
        }
        draft = deleteLast(draft, 2) ?? draft;
        const kept = words.slice(0, -1);
        expect(readFragments(draft)).toBe(kept.map((w, i) => `${i + 1}. ${w}`).join(' '));
      }),
    );
  });
});
