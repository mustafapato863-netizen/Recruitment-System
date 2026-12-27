import { describe, expect, it } from 'vitest';
import { computeEndTimeLabel, localDateTimeToIso } from './deviceTime';

describe('device-local interview wall times', () => {
  it.each([
    ['Africa/Cairo', '2027-01-15', '10:00', '2027-01-15T08:00:00.000Z'],
    ['Asia/Dubai', '2027-01-15', '10:00', '2027-01-15T06:00:00.000Z'],
    ['Asia/Kolkata', '2027-01-15', '10:00', '2027-01-15T04:30:00.000Z'],
    ['Africa/Cairo', '2027-04-29', '23:30', '2027-04-29T21:30:00.000Z'],
    ['Africa/Cairo', '2027-04-30', '01:30', '2027-04-29T22:30:00.000Z'],
    ['Africa/Cairo', '2027-10-28', '22:30', '2027-10-28T19:30:00.000Z'],
    ['Europe/Berlin', '2027-03-28', '01:30', '2027-03-28T00:30:00.000Z'],
    ['Europe/Berlin', '2027-03-28', '03:30', '2027-03-28T01:30:00.000Z'],
    ['America/New_York', '2027-03-14', '01:30', '2027-03-14T06:30:00.000Z'],
    ['America/New_York', '2027-03-14', '03:30', '2027-03-14T07:30:00.000Z'],
  ])('round-trips %s %s %s', (zone, date, time, iso) => {
    expect(localDateTimeToIso(date, time, zone)).toBe(iso);
  });

  it.each([
    ['Africa/Cairo', '2027-04-30', '00:30'],
    ['Europe/Berlin', '2027-03-28', '02:30'],
    ['America/New_York', '2027-03-14', '02:30'],
  ])('rejects a skipped wall time in %s', (zone, date, time) => {
    expect(() => localDateTimeToIso(date, time, zone)).toThrow(/does not exist/);
  });

  it.each([
    ['Africa/Cairo', '2027-10-28', '23:30'],
    ['Europe/Berlin', '2027-10-31', '02:30'],
    ['America/New_York', '2027-11-07', '01:30'],
  ])('rejects a repeated wall time in %s', (zone, date, time) => {
    expect(() => localDateTimeToIso(date, time, zone)).toThrow(/occurs twice/);
  });

  it('previews the actual end across both DST shifts and midnight', () => {
    expect(computeEndTimeLabel('2027-03-28', '01:30', 60, 'Europe/Berlin')).toBe('03:30');
    expect(computeEndTimeLabel('2027-10-31', '01:30', 120, 'Europe/Berlin')).toBe('02:30');
    expect(computeEndTimeLabel('2027-01-15', '23:30', 60, 'Asia/Dubai')).toBe('00:30');
    expect(computeEndTimeLabel('2027-03-28', '02:30', 30, 'Europe/Berlin')).toBeNull();
    expect(computeEndTimeLabel('', '10:00', 60, 'Asia/Dubai')).toBeNull();
  });
});
