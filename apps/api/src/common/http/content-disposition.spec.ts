import { describe, expect, it } from 'vitest';
import { safeDownloadFilename } from './content-disposition';

describe('safeDownloadFilename', () => {
  it('strips CR/LF, quotes, slashes, semicolons, and control chars', () => {
    expect(safeDownloadFilename('cv"\r\nX-Injected: 1;a/b\\c.pdf')).toBe('cv_X-Injected: 1_a_b_c.pdf');
    expect(safeDownloadFilename('report\u0000\u001f.pdf')).toBe('report.pdf');
  });

  it('preserves clean filenames and falls back when empty', () => {
    expect(safeDownloadFilename('Jane_Doe_CV.pdf')).toBe('Jane_Doe_CV.pdf');
    expect(safeDownloadFilename('   \r\n  ', 'candidate-cv.pdf')).toBe('candidate-cv.pdf');
  });
});
