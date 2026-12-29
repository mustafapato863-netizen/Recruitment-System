const BIDI_AND_FORMAT_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const MAX_FILENAME_CHARS = 180;

/**
 * Strips C0/C1 control characters and lone UTF-16 surrogates so
 * HTTP header encoding and Buffer UTF-8 encoding never emit invalid bytes.
 */
function stripControlsAndLoneSurrogates(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

function truncatePreservingExtension(name: string, maxChars = MAX_FILENAME_CHARS): string {
  if (name.length <= maxChars) return name;
  const lastDot = name.lastIndexOf('.');
  if (lastDot > 0 && lastDot < name.length - 1) {
    const ext = name.slice(lastDot);
    if (ext.length <= 16 && ext.length < maxChars) {
      const stem = name.slice(0, maxChars - ext.length).replace(/[. _-]+$/g, '');
      return `${stem || 'download'}${ext}`;
    }
  }
  return name.slice(0, maxChars);
}

/**
 * Normalizes a filename for UTF-8 display (stripping lone surrogates,
 * C0/C1 controls, bidi overrides, quotes, slashes, and semicolons).
 */
function cleanUnicodeFilename(raw: string | null | undefined): string {
  const cleaned = stripControlsAndLoneSurrogates(String(raw ?? ''))
    .replace(BIDI_AND_FORMAT_RE, '')
    .replace(/["\\/;]/g, '_')
    .trim();
  return truncatePreservingExtension(cleaned);
}

/**
 * Encodes a UTF-8 string according to RFC 5987 attr-char rules.
 * Output contains strictly ASCII characters safe for HTTP headers.
 */
function encodeRfc5987(value: string): string {
  const bytes = Buffer.from(value, 'utf8');
  let out = '';
  for (const byte of bytes) {
    const ch = String.fromCharCode(byte);
    if (
      (byte >= 0x41 && byte <= 0x5a) || // A-Z
      (byte >= 0x61 && byte <= 0x7a) || // a-z
      (byte >= 0x30 && byte <= 0x39) || // 0-9
      "!#$&+-.^_`|~".includes(ch)
    ) {
      out += ch;
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/**
 * Returns an ASCII-only fallback filename safe inside a quoted HTTP
 * Content-Disposition `filename="..."` parameter.
 */
export function safeDownloadFilename(raw: string | null | undefined, fallback = 'download'): string {
  const unicode = cleanUnicodeFilename(raw);
  const asciiFallback = unicode
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/_+/g, '_')
    .trim();
  const safeFallback = cleanUnicodeFilename(fallback)
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/_+/g, '_')
    .trim() || 'download';

  const hasExtension = (s: string) => {
    const dot = s.lastIndexOf('.');
    return dot > 0 && dot < s.length - 1;
  };
  const stemOnly = (s: string) => (hasExtension(s) ? s.slice(0, s.lastIndexOf('.')) : s);
  const meaningful = (s: string) => /[A-Za-z0-9]/.test(stemOnly(s));

  if (meaningful(asciiFallback)) {
    return truncatePreservingExtension(asciiFallback);
  }
  if (hasExtension(asciiFallback)) {
    const ext = asciiFallback.slice(asciiFallback.lastIndexOf('.'));
    const baseStem = stemOnly(safeFallback) || 'download';
    return truncatePreservingExtension(`${baseStem}${ext}`);
  }
  return truncatePreservingExtension(safeFallback);
}

/**
 * Builds an RFC 6266 / RFC 5987 safe `Content-Disposition: attachment` header value.
 * Preserves clean ASCII filenames verbatim and emits both an ASCII `filename`
 * fallback and UTF-8 `filename*` parameter for non-ASCII names (e.g. Arabic, emoji).
 */
export function safeContentDisposition(raw: string | null | undefined, fallback = 'download'): string {
  const unicode = cleanUnicodeFilename(raw);
  const ascii = safeDownloadFilename(unicode, fallback);
  const needsUtf8Param = unicode.length > 0 && /[^\x20-\x7E]/.test(unicode);
  if (!needsUtf8Param) {
    return `attachment; filename="${ascii}"`;
  }
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(unicode)}`;
}
