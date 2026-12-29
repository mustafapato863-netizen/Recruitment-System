import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { safeContentDisposition, safeDownloadFilename } from './content-disposition';

describe('safeDownloadFilename & safeContentDisposition', () => {
  it('strips CR/LF, quotes, slashes, semicolons, controls, and bidi overrides', () => {
    expect(safeDownloadFilename('cv"\r\nX-Injected: 1;a/b\\c.pdf')).toBe('cv_X-Injected: 1_a_b_c.pdf');
    expect(safeDownloadFilename('report\u0000\u001f\u007f\u0085.pdf')).toBe('report.pdf');
    expect(safeDownloadFilename('cv\u202Efdp.pdf')).toBe('cvfdp.pdf');
  });

  it('preserves clean ASCII filenames and produces valid simple headers', () => {
    expect(safeDownloadFilename('Jane_Doe_CV.pdf')).toBe('Jane_Doe_CV.pdf');
    const header = safeContentDisposition('Jane_Doe_CV.pdf');
    expect(header).toBe('attachment; filename="Jane_Doe_CV.pdf"');
    expect(() => http.validateHeaderValue('Content-Disposition', header)).not.toThrow();
  });

  it('handles Arabic, emoji, and lone surrogates with valid RFC 6266/5987 headers', () => {
    for (const raw of ['السيرة.pdf', 'cv-📄.pdf', 'bad\uD800name.pdf', '  \u202Eالسيرة\u2066.pdf  ']) {
      const header = safeContentDisposition(raw);
      expect(() => http.validateHeaderValue('Content-Disposition', header)).not.toThrow();
      expect(header).toMatch(/^attachment; filename="[A-Za-z0-9._ -]+"(; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]+)?$/);
      expect(header).toContain('.pdf');
    }
    const arabicHeader = safeContentDisposition('السيرة.pdf');
    expect(arabicHeader).toContain('filename="download.pdf"');
    expect(arabicHeader).toContain("filename*=UTF-8''");
    const decoded = decodeURIComponent(arabicHeader.split("filename*=UTF-8''")[1]!);
    expect(decoded).toBe('السيرة.pdf');
  });

  it('truncates very long filenames while preserving the extension', () => {
    const longName = `${'a'.repeat(300)}.pdf`;
    const ascii = safeDownloadFilename(longName);
    expect(ascii.length).toBeLessThanOrEqual(180);
    expect(ascii.endsWith('.pdf')).toBe(true);
    const header = safeContentDisposition(longName);
    expect(() => http.validateHeaderValue('Content-Disposition', header)).not.toThrow();
  });

  it('falls back cleanly when input is empty or only control characters', () => {
    expect(safeDownloadFilename('   \r\n  ', 'candidate-cv.pdf')).toBe('candidate-cv.pdf');
    expect(safeContentDisposition('\u0000\u202E', 'candidate-cv.pdf')).toBe('attachment; filename="candidate-cv.pdf"');
  });
});
