import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROOM_HOSTS, hostAllowed, resolveActiveInterviewType, roomHostsFromEnv, validateInterviewRoom } from '../interview-rules';

const code = (fn: () => unknown) => {
  try { fn(); return 'ok'; } catch (e) { return (e as { getResponse: () => { code: string } }).getResponse().code; }
};

describe('B5 room URL validation', () => {
  it('accepts https links on the default meeting hosts', () => {
    for (const url of ['https://teams.microsoft.com/l/meetup-join/x', 'https://us02web.zoom.us/j/123', 'https://zoom.us/j/1', 'https://meet.google.com/abc-defg-hij', 'https://acme.webex.com/meet/x']) {
      expect(validateInterviewRoom({ locationUrl: url })).toEqual({ locationUrl: url, roomName: null });
    }
  });
  it('rejects http, unknown hosts, look-alikes, credentials and garbage', () => {
    expect(code(() => validateInterviewRoom({ locationUrl: 'http://meet.google.com/abc' }))).toBe('ROOM_URL_NOT_HTTPS');
    expect(code(() => validateInterviewRoom({ locationUrl: 'https://evil.example.com/x' }))).toBe('ROOM_URL_HOST_NOT_ALLOWED');
    expect(code(() => validateInterviewRoom({ locationUrl: 'https://zoom.us.evil.com/j/1' }))).toBe('ROOM_URL_HOST_NOT_ALLOWED');
    expect(code(() => validateInterviewRoom({ locationUrl: 'https://notzoom.us/j/1' }))).toBe('ROOM_URL_HOST_NOT_ALLOWED');
    expect(code(() => validateInterviewRoom({ locationUrl: 'https://user:pw@zoom.us/j/1' }))).toBe('ROOM_URL_HOST_NOT_ALLOWED');
    expect(code(() => validateInterviewRoom({ locationUrl: 'javascript:alert(1)' }))).toBe('ROOM_URL_NOT_HTTPS');
    expect(code(() => validateInterviewRoom({ locationUrl: 'not a url' }))).toBe('ROOM_URL_INVALID');
  });
  it('allows omitting both room URL and physical room (Ticket 12) and trims physical room when provided', () => {
    expect(validateInterviewRoom({ roomName: ' HR 2.14 ' })).toEqual({ locationUrl: null, roomName: 'HR 2.14' });
    expect(validateInterviewRoom({})).toEqual({ locationUrl: null, roomName: null });
    expect(validateInterviewRoom({ locationUrl: '  ', roomName: '' })).toEqual({ locationUrl: null, roomName: null });
  });
  it('allowlist comes from INTERVIEW_ROOM_HOSTS with a sensible default', () => {
    expect(roomHostsFromEnv({})).toEqual(DEFAULT_ROOM_HOSTS);
    const hosts = roomHostsFromEnv({ INTERVIEW_ROOM_HOSTS: 'meet.sgh.ae, *.corp.example' });
    expect(hosts).toEqual(['meet.sgh.ae', '*.corp.example']);
    expect(hostAllowed('a.corp.example', hosts)).toBe(true);
    expect(hostAllowed('corp.example', hosts)).toBe(false);
    expect(code(() => validateInterviewRoom({ locationUrl: 'https://zoom.us/j/1' }, hosts))).toBe('ROOM_URL_HOST_NOT_ALLOWED');
  });
});

describe('Master Data interview-types resolution', () => {
  it('accepts active custom Master Data interview types and canonicalizes by name or code', async () => {
    const prisma = {
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([
          { name: 'Technical', code: 'TECHNICAL' },
          { name: 'Clinical Panel', code: 'CLIN_PANEL' },
        ]),
      },
    };

    await expect(resolveActiveInterviewType(prisma, 'org-1', 'clinical panel')).resolves.toBe('Clinical Panel');
    await expect(resolveActiveInterviewType(prisma, 'org-1', 'CLIN_PANEL')).resolves.toBe('Clinical Panel');
    await expect(resolveActiveInterviewType(prisma, 'org-1', 'Screening')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('preserves an unchanged historical interview type when editing an existing interview', async () => {
    const prisma = {
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([{ name: 'Technical', code: 'TECHNICAL' }]),
      },
    };

    await expect(
      resolveActiveInterviewType(prisma, 'org-1', 'Legacy Panel', { allowUnchanged: 'Legacy Panel' }),
    ).resolves.toBe('Legacy Panel');
    expect(prisma.masterDataValue.findMany).not.toHaveBeenCalled();
  });

  it('falls back cleanly when the organization has not seeded interview-types yet', async () => {
    const prisma = {
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    await expect(resolveActiveInterviewType(prisma, 'org-1', ' Assessment ')).resolves.toBe('Assessment');
  });
});
