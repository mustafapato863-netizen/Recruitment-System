import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateInterviewDto,
  GenerateSelfScheduleDto,
  SubmitScorecardDto,
  UpdateInterviewDto,
  UpdateInterviewResponseDto,
} from '../interviews.dto';

describe('interview workflow DTOs', () => {
  it('allows incomplete drafts and accepts complete scorecard submission fields', async () => {
    const draft = await validate(plainToInstance(SubmitScorecardDto, {
      overallRating: 0,
      recommendation: 'Hire',
      status: 'Draft',
      evaluationTemplate: 'SGH_V2',
      hrRecommendation: null,
      technicalRecommendation: null,
      finalDecision: null,
    }));
    expect(draft).toHaveLength(0);

    const submitted = await validate(plainToInstance(SubmitScorecardDto, {
      overallRating: 4,
      recommendation: 'Hire',
      notes: 'Clear evidence of role competency and strong communication.',
    }));
    expect(submitted).toHaveLength(0);

    const manualInterviewer = await validate(plainToInstance(CreateInterviewDto, {
      applicationId: '00000000-0000-4000-8000-000000000001',
      interviewType: 'Technical',
      scheduledStart: '2026-09-10T10:00:00.000Z',
      scheduledEnd: '2026-09-10T10:45:00.000Z',
      interviewerName: 'Dr. Lina Hassan',
      attendeeUserIds: [],
    }));
    expect(manualInterviewer).toHaveLength(0);
  });

  it('accepts only supported interviewer responses', async () => {
    const valid = await validate(plainToInstance(UpdateInterviewResponseDto, {
      response: 'Reschedule Requested',
      note: 'Available tomorrow afternoon.',
    }));
    expect(valid).toHaveLength(0);

    const invalid = await validate(plainToInstance(UpdateInterviewResponseDto, {
      response: 'Maybe',
    }));
    expect(invalid.some((error) => error.property === 'response')).toBe(true);
  });

  it('leaves meeting-link rules to the service (B5 room URL allowlist), DTO only bounds the string', async () => {
    const valid = await validate(plainToInstance(CreateInterviewDto, {
      applicationId: '00000000-0000-4000-8000-000000000001',
      interviewType: 'Technical',
      scheduledStart: '2026-09-10T10:00:00.000Z',
      scheduledEnd: '2026-09-10T10:45:00.000Z',
      attendeeUserIds: ['00000000-0000-4000-8000-000000000002'],
      locationUrl: 'https://meet.example.com/interview',
    }));
    expect(valid).toHaveLength(0);

    const invalid = await validate(plainToInstance(UpdateInterviewDto, {
      locationUrl: 'meet.example.com/interview',
    }));
    // B5: https + allowlisted host is enforced by validateInterviewRoom (interview-rules.spec.ts).
    expect(invalid.some((error) => error.property === 'locationUrl')).toBe(false);

    const selfScheduleWithoutInterviewer = await validate(plainToInstance(GenerateSelfScheduleDto, {
      applicationId: '00000000-0000-4000-8000-000000000001',
      title: 'Technical interview',
      interviewType: 'Technical',
      attendeeUserIds: [],
    }));
    expect(selfScheduleWithoutInterviewer.some((error) => error.property === 'attendeeUserIds')).toBe(true);
  });
});
