export interface Change {
  before: string;
  after: string;
}

export class EditError extends Error {
  constructor(
    readonly code: 'change_not_found' | 'change_ambiguous' | 'empty_change',
    readonly index: number,
  ) {
    super(code);
  }
}

function occurrences(text: string, part: string): number {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n++;
  return n;
}

/** Applies changes in order; each `before` must appear exactly once in the text at that point. */
export function applyChanges(text: string, changes: Change[]): string {
  let out = text;
  changes.forEach((c, i) => {
    if (!c.before) throw new EditError('empty_change', i);
    const n = occurrences(out, c.before);
    if (n === 0) throw new EditError('change_not_found', i);
    if (n > 1) throw new EditError('change_ambiguous', i);
    out = out.replace(c.before, () => c.after);
  });
  return out;
}
