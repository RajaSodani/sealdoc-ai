export interface Page {
  page: number | null;
  markdown: string;
}

/** Splits extracted Markdown at its `<!-- page: N -->` markers. */
export function splitPages(markdown: string): Page[] {
  const parts = markdown.split(/<!-- page: (\d+) -->/);
  const pages: Page[] = [];
  if (parts[0]?.trim()) pages.push({ page: null, markdown: parts[0] });
  for (let i = 1; i < parts.length; i += 2) {
    pages.push({ page: Number(parts[i]), markdown: parts[i + 1] ?? '' });
  }
  return pages;
}

/** Removes page markers from text shown to people (chat sources, redlines). */
export function stripMarkers(text: string): string {
  return text.replace(/<!-- page: \d+ -->\n*/g, '');
}
