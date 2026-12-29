/**
 * Sanitizes an untrusted filename for use inside a quoted HTTP
 * Content-Disposition attachment header.
 * Strips control characters (including CR/LF), quotes, slashes, and semicolons.
 */
export function safeDownloadFilename(raw: string | null | undefined, fallback = 'download'): string {
  const cleaned = String(raw ?? '')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .replace(/["\\/;]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned || fallback;
}
