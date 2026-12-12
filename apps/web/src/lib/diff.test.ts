import { describe, expect, it } from 'vitest';
import { diffDocument, diffWords } from './diff';

describe('diffWords', () => {
  it('marks only the changed words', () => {
    expect(diffWords('The deposit is 1,200 pounds.', 'The deposit is 1,500 pounds.')).toEqual([
      { kind: 'same', text: 'The deposit is ' },
      { kind: 'removed', text: '1,200 ' },
      { kind: 'added', text: '1,500 ' },
      { kind: 'same', text: 'pounds.' },
    ]);
  });

  it('rebuilds both sides exactly', () => {
    const before = 'one two  three\nfour';
    const after = 'one 2 three\nfour five';
    const parts = diffWords(before, after);
    expect(
      parts
        .filter((p) => p.kind !== 'added')
        .map((p) => p.text)
        .join(''),
    ).toBe(before);
    expect(
      parts
        .filter((p) => p.kind !== 'removed')
        .map((p) => p.text)
        .join(''),
    ).toBe(after);
  });
});

import { splitPages } from './pages';

describe('splitPages', () => {
  it('splits at page markers', () => {
    expect(splitPages('<!-- page: 1 -->\n\nA\n\n<!-- page: 2 -->\n\nB\n')).toEqual([
      { page: 1, markdown: '\n\nA\n\n' },
      { page: 2, markdown: '\n\nB\n' },
    ]);
    expect(splitPages('# No pages')).toEqual([{ page: null, markdown: '# No pages' }]);
  });
});

describe('diffDocument', () => {
  it('compares only the changed stretch of a long document', () => {
    const intro = 'Clause one says nothing new. '.repeat(400);
    const outro = ' The end clause also stays. '.repeat(400);
    const before = `${intro}The deposit is 1,200 pounds.${outro}`;
    const after = `${intro}The deposit is 1,500 pounds.${outro}`;
    const d = diffDocument(before, after);
    expect(d.addedWords).toBe(1);
    expect(d.removedWords).toBe(1);
    expect(d.parts.filter((p) => p.kind === 'removed').map((p) => p.text.trim())).toEqual([
      '1,200',
    ]);
    expect(d.parts.filter((p) => p.kind === 'added').map((p) => p.text.trim())).toEqual(['1,500']);
    // Unchanged text around the change is shortened, not shown in full.
    const shown = d.parts.map((p) => p.text).join('');
    expect(shown.length).toBeLessThan(600);
    expect(shown.startsWith('…')).toBe(true);
    expect(shown.endsWith('…')).toBe(true);
  });

  it('finds several separate edits and counts added and removed words', () => {
    const before = 'alpha beta gamma\n\ndelta epsilon zeta\n\neta theta';
    const after = 'alpha BETA gamma\n\ndelta epsilon zeta\n\neta theta iota kappa';
    const d = diffDocument(before, after);
    expect(d.removedWords).toBe(1);
    expect(d.addedWords).toBe(3);
  });

  it('reports no change for identical text', () => {
    const d = diffDocument('same text', 'same text');
    expect(d.addedWords + d.removedWords).toBe(0);
  });
});
