export interface DiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** Words and the spaces after them, so joining the pieces gives back the text exactly. */
function tokens(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [];
}

/** Words and runs of spaces as separate pieces, so a line break never counts as changed. */
function fineTokens(text: string): string[] {
  return text.match(/\S+|\s+/g) ?? [];
}

/**
 * Word-level difference between two passages, for redline cards. Longest common
 * subsequence; passages are short (one proposed change), so quadratic cost is fine.
 */
export function diffWords(before: string, after: string, fine = false): DiffPart[] {
  const split = fine ? fineTokens : tokens;
  const a = split(before);
  const b = split(after);
  if (a.length * b.length > 4_000_000) {
    return [
      { kind: 'removed', text: before },
      { kind: 'added', text: after },
    ];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = dp[i] as number[];
      row[j] =
        a[i] === b[j]
          ? (dp[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(dp[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = out.at(-1);
    if (last?.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i] ?? '');
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      push('removed', a[i++] ?? '');
    } else {
      push('added', b[j++] ?? '');
    }
  }
  while (i < a.length) push('removed', a[i++] ?? '');
  while (j < b.length) push('added', b[j++] ?? '');
  return out;
}

export interface DocumentDiff {
  parts: DiffPart[];
  addedWords: number;
  removedWords: number;
}

const words = (text: string) => text.match(/\S+/g)?.length ?? 0;

/** Keeps `n` characters at one end of unchanged text, cut at a space, with an ellipsis. */
function clip(text: string, n: number, keep: 'start' | 'end'): string {
  if (text.length <= n) return text;
  if (keep === 'end') {
    const tail = text.slice(-n);
    return `…${tail.slice(Math.max(0, tail.search(/\s/)))}`;
  }
  const head = text.slice(0, n);
  const cut = head.search(/\s\S*$/);
  return `${cut > 0 ? head.slice(0, cut + 1) : head}…`;
}

/**
 * What changed between two versions of a whole document, for the review step before a
 * hand edit is saved. Text both share at the start and end is skipped cheaply, so a small
 * edit in a large document compares only the changed stretch word by word; long
 * unchanged runs are shortened to `context` characters around each change.
 */
export function diffDocument(before: string, after: string, context = 160): DocumentDiff {
  let p = 0;
  const max = Math.min(before.length, after.length);
  while (p < max && before[p] === after[p]) p++;
  while (p > 0 && !/\s/.test(before[p - 1] ?? '')) p--;
  let s = 0;
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  while (s > 0 && !/\s/.test(before[before.length - s - 1] ?? '')) s--;

  const middle = diffWords(
    before.slice(p, before.length - s),
    after.slice(p, after.length - s),
    true,
  );
  const parts: DiffPart[] = [];
  const prefix = before.slice(0, p);
  const suffix = before.slice(before.length - s);
  if (prefix) parts.push({ kind: 'same', text: clip(prefix, context, 'end') });
  for (const part of middle) {
    if (part.kind === 'same' && part.text.length > context * 2 + 40) {
      parts.push({
        kind: 'same',
        text: `${clip(part.text, context, 'start')}\n\n${clip(part.text, context, 'end')}`,
      });
    } else parts.push(part);
  }
  if (suffix) parts.push({ kind: 'same', text: clip(suffix, context, 'start') });
  return {
    parts,
    addedWords: middle.filter((x) => x.kind === 'added').reduce((n, x) => n + words(x.text), 0),
    removedWords: middle.filter((x) => x.kind === 'removed').reduce((n, x) => n + words(x.text), 0),
  };
}
