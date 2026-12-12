/** Escapes a value for one Markdown table cell. */
export function cell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

/** A GitHub-style Markdown table; the first row is the header. */
export function table(rows: string[][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r.map(cell), ...Array<string>(width - r.length).fill('')];
  const [head = [], ...body] = rows;
  const line = (r: string[]) => `| ${pad(r).join(' | ')} |`;
  return [
    line(head),
    `| ${Array<string>(width).fill('---').join(' | ')} |`,
    ...body.map(line),
  ].join('\n');
}

/** Text with Windows line endings and a byte-order mark normalised away. */
export function cleanText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X'))
      return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}
