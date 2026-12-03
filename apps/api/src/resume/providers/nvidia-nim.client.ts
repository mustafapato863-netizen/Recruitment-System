import type { ConfigService } from '@nestjs/config';

export const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const DEFAULT_NVIDIA_MODEL = 'meta/llama-3.3-70b-instruct';
export const DEFAULT_NVIDIA_TIMEOUT_MS = 25_000;

export function readNvidiaEnv(configService: ConfigService | undefined, key: string): string | undefined {
  const fromConfig = configService?.get<string>(key);
  const val = fromConfig ?? process.env[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function resolveNvidiaTimeoutMs(configService: ConfigService | undefined): number {
  const raw = readNvidiaEnv(configService, 'NVIDIA_RESUME_TIMEOUT_MS');
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 1000 ? parsed : DEFAULT_NVIDIA_TIMEOUT_MS;
}

export function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function cleanStrList(val: unknown, maxItems = 60): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of val) {
    const str = cleanStr(item);
    if (!str) continue;
    const key = str.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(str);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function parseNvidiaJsonObject<T>(content: string): T {
  const stripped = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1)) as T;
    }
    throw new Error('NVIDIA NIM response was not valid JSON.');
  }
}

export type NvidiaChatResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; retryable: boolean };

export async function callNvidiaChatJson<T>(options: {
  configService?: ConfigService | undefined;
  systemPrompt: string;
  userPrompt: string;
  modelEnvKey?: string | undefined;
  maxTokens?: number | undefined;
}): Promise<NvidiaChatResult<T>> {
  const apiKey = readNvidiaEnv(options.configService, 'NVIDIA_API_KEY');
  if (!apiKey) {
    return { ok: false, code: 'PROVIDER_NOT_CONFIGURED', message: 'NVIDIA_API_KEY is not configured.', retryable: false };
  }

  const baseUrl = (readNvidiaEnv(options.configService, 'NVIDIA_BASE_URL') || DEFAULT_NVIDIA_BASE_URL).replace(/\/+$/, '');
  const model =
    (options.modelEnvKey ? readNvidiaEnv(options.configService, options.modelEnvKey) : undefined)
    || readNvidiaEnv(options.configService, 'NVIDIA_RESUME_MODEL')
    || DEFAULT_NVIDIA_MODEL;

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: options.maxTokens ?? 2048,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(resolveNvidiaTimeoutMs(options.configService)),
    });

    if (!response.ok) {
      return {
        ok: false,
        code: response.status === 429 ? 'RATE_LIMITED' : 'EXTERNAL_API_ERROR',
        message: `NVIDIA NIM API failed with status ${response.status}`,
        retryable: response.status === 429 || response.status >= 500,
      };
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (!content || !content.trim()) {
      return { ok: false, code: 'EMPTY_RESPONSE', message: 'NVIDIA NIM API returned an empty response.', retryable: true };
    }

    return { ok: true, data: parseNvidiaJsonObject<T>(content) };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ok: false,
      code: isTimeout ? 'TIMEOUT' : 'INTERNAL_ERROR',
      message: msg || 'NVIDIA NIM request failed.',
      retryable: true,
    };
  }
}
