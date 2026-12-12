import { strFromU8 } from 'fflate';
import { decodeXml } from './markdown';
import { openOffice } from './zip';
import { pageMarker, type Extraction } from './types';

function paragraphs(xml: string): string[] {
  const out: string[] = [];
  for (const para of xml.match(/<a:p[ >][\s\S]*?<\/a:p>/g) ?? []) {
    const text = (para.match(/<a:t>([\s\S]*?)<\/a:t>/g) ?? [])
      .map((t) => decodeXml(t.replace(/^<a:t>|<\/a:t>$/g, '')))
      .join('')
      .trim();
    if (text) out.push(text);
  }
  return out;
}

function relationships(xml: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const rel of xml?.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /\bId="([^"]+)"/.exec(rel)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(rel)?.[1];
    if (id && target) map.set(id, target);
  }
  return map;
}

/** Resolves a relationship target like "../notesSlides/notesSlide1.xml" against a folder. */
function resolve(folder: string, target: string): string {
  const parts = [...folder.split('/').filter(Boolean), ...target.split('/')];
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.') out.push(p);
  }
  return out.join('/');
}

/** Each slide in presentation order, with its speaker notes. */
export function extractPptx(bytes: Uint8Array): Extraction {
  const files = openOffice(
    bytes,
    'pptx',
    (name) => (name.startsWith('ppt/') && name.endsWith('.xml')) || name.endsWith('.rels'),
  );
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : undefined);

  const presentation = text('ppt/presentation.xml') ?? '';
  const rels = relationships(text('ppt/_rels/presentation.xml.rels'));
  let slides = (presentation.match(/<p:sldId\b[^>]*>/g) ?? [])
    .map((tag) => /\br:id="([^"]+)"/.exec(tag)?.[1])
    .map((id) => (id ? rels.get(id) : undefined))
    .filter((t): t is string => Boolean(t))
    .map((t) => resolve('ppt', t));
  if (slides.length === 0) {
    slides = Object.keys(files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
  }

  const sections = slides.map((path, i) => {
    const lines = paragraphs(text(path) ?? '');
    const [title, ...rest] = lines;
    const slideRels = relationships(
      text(path.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels')),
    );
    const notesTarget = [...slideRels.values()].find((t) => t.includes('notesSlide'));
    const notes = notesTarget ? paragraphs(text(resolve('ppt/slides', notesTarget)) ?? '') : [];
    // Notes slides repeat the slide number as a paragraph; keep only real notes.
    const realNotes = notes.filter((n) => !/^\d+$/.test(n));
    let section = `${pageMarker(i + 1)}\n\n## ${title ?? `Slide ${i + 1}`}`;
    if (rest.length) section += `\n\n${rest.join('\n\n')}`;
    if (realNotes.length) section += `\n\n> Notes: ${realNotes.join(' ')}`;
    return section;
  });
  return { markdown: `${sections.join('\n\n')}\n`, pageCount: slides.length, emptyPages: [] };
}
