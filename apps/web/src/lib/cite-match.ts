/**
 * Finds where a cited passage sits in a document, and which of its lines support the
 * sentence that cites it. Everything runs in the browser on text already on screen.
 */

const STOP = new Set(
  'the and for are was were with that this from have has had not but you your they their its into per can may any all each which what when who how than then there these those been will would should could about over under also only such more most other some our out'.split(
    ' ',
  ),
);

/** Lowercase letters and digits only, single-spaced, so Markdown and table pipes do not matter. */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function keywords(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(' ')
      .filter((w) => (w.length >= 3 || /\d/.test(w)) && !STOP.has(w)),
  );
}

/** How well a line supports a claim: shared keywords, with numbers counting double. */
function support(line: string, claim: Set<string>): number {
  let score = 0;
  for (const w of keywords(line)) if (claim.has(w)) score += /\d/.test(w) ? 2 : 1;
  return score;
}

/**
 * Of `blocks` (a document's paragraphs, list items and table rows, in order), the ones
 * to highlight for a citation: those inside the passage that best support the claim, or
 * every block of the passage when the claim matches none of them well.
 */
export function blocksToHighlight(blocks: string[], passage: string, claim: string): number[] {
  const whole = normalize(passage);
  const inside = blocks
    .map((text, i) => ({ i, norm: normalize(text), text }))
    .filter(
      (b) =>
        b.norm.length >= 3 &&
        (whole.includes(b.norm) ||
          // A passage can start or end part-way through a long paragraph.
          (b.norm.length > 40 &&
            (b.norm.includes(whole.slice(0, 40)) || b.norm.includes(whole.slice(-40))))),
    );
  if (inside.length === 0) return [];
  const best = bestOf(
    inside.map((b) => ({ key: b.i, text: b.text })),
    claim,
  );
  return best ?? inside.map((b) => b.i);
}

/** Indexes of the lines of a passage that best support a claim, or null if none clearly do. */
export function linesSupporting(lines: string[], claim: string): number[] | null {
  return bestOf(
    lines.map((text, i) => ({ key: i, text })),
    claim,
  );
}

function bestOf(items: { key: number; text: string }[], claim: string): number[] | null {
  const words = keywords(claim);
  if (words.size === 0) return null;
  const scored = items.map((it) => ({ key: it.key, score: support(it.text, words) }));
  const top = Math.max(0, ...scored.map((s) => s.score));
  if (top < 2) return null;
  return scored
    .filter((s) => s.score >= Math.max(2, top * 0.7))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((s) => s.key)
    .sort((a, b) => a - b);
}

/** A passage as readable lines: table rows as cells, no heading marks or table rules. */
export function passageLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^\|?[\s:|-]+\|?$/.test(line))
    .map((line) =>
      line.startsWith('|')
        ? line
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((c) => c.trim())
            .join('  ·  ')
        : line.replace(/^#{1,6}\s+/, '').replace(/\*\*|__/g, ''),
    );
}
