import { describe, expect, it } from 'vitest';
import { stageMatchesFilter } from '../matching';

describe('stage filter on a configured pipeline', () => {
  it('keeps a file that sits on a configured interview round when Interview is selected', () => {
    expect(stageMatchesFilter('Technical Interview', 'Interview')).toBe(true);
    expect(stageMatchesFilter('HR Interview', 'Interview')).toBe(true);
    expect(stageMatchesFilter('Interview', 'Interview')).toBe(true);
  });

  it('still hides other stages', () => {
    expect(stageMatchesFilter('Offer', 'Interview')).toBe(false);
    expect(stageMatchesFilter('Screening', 'Interview')).toBe(false);
    expect(stageMatchesFilter('Applied', 'Screening')).toBe(false);
  });

  it('matches the exact stage a filter names', () => {
    expect(stageMatchesFilter('Offer', 'Offer')).toBe(true);
    expect(stageMatchesFilter('Technical Interview', 'Technical Interview')).toBe(true);
  });

  it('keeps every row when no stage is selected', () => {
    expect(stageMatchesFilter('Technical Interview', '')).toBe(true);
  });
});
