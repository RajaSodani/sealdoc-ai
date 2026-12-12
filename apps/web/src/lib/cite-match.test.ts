import { describe, expect, it } from 'vitest';
import { blocksToHighlight, linesSupporting, normalize, passageLines } from './cite-match';

const DOC = [
  'Travel and expenses policy',
  'Flights',
  'Employees may book economy class for flights under 6 hours.',
  'Hotels',
  'Hotel stays are capped at 180 pounds per night in London and 140 elsewhere.',
  'Meals are reimbursed up to 45 pounds per day.',
  'Leave policy',
  'Staff get 25 days of annual leave.',
];

const PASSAGE = [
  '# Travel and expenses policy',
  '## Flights',
  'Employees may book economy class for flights under 6 hours.',
  '## Hotels',
  'Hotel stays are capped at 180 pounds per night in London and 140 elsewhere.',
  'Meals are reimbursed up to 45 pounds per day.',
].join('\n\n');

describe('citation matching', () => {
  it('ignores Markdown and table pipes', () => {
    expect(normalize('| **Alpha** | 10 |')).toBe('alpha 10');
  });

  it('highlights the lines of the passage that support the claim', () => {
    expect(blocksToHighlight(DOC, PASSAGE, 'Hotel caps are £180 per night in London.')).toEqual([
      4,
    ]);
  });

  it('highlights the whole passage when the claim matches no line clearly', () => {
    expect(blocksToHighlight(DOC, PASSAGE, 'Summary of the policy')).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('never highlights text outside the passage', () => {
    expect(blocksToHighlight(DOC, PASSAGE, 'Staff get 25 days of annual leave')).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(blocksToHighlight(DOC, 'nothing like it', 'anything')).toEqual([]);
  });

  it('finds a long paragraph the passage only starts in', () => {
    const long = `${'The landlord keeps the property in good repair. '.repeat(4)}Rent is due monthly.`;
    const passage = long.slice(60);
    expect(blocksToHighlight(['Intro', long], passage, 'anything')).toEqual([1]);
  });

  it('turns a passage into readable lines', () => {
    expect(passageLines('## Sheet1\n\n| name | amount |\n| --- | --- |\n| alpha | 10 |')).toEqual([
      'Sheet1',
      'name  ·  amount',
      'alpha  ·  10',
    ]);
    expect(linesSupporting(['name  ·  amount', 'alpha  ·  10'], 'Alpha costs 10')).toEqual([1]);
  });
});
