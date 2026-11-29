import { describe, expect, it } from 'vitest';
import { routeActor } from '../destinations';
import { allowedReturn, fileReturnTo, interviewReturnTo, returnFromLocation, withInterviewReturnTo, withReturnTo } from '../returnTarget';

const recruiter = routeActor('employee', {
  roles: [{ code: 'RECRUITER' }],
  permissions: ['CANDIDATE_VIEW', 'VACANCY_VIEW', 'APPLICATION_VIEW'],
});
const noCandidates = routeActor('employee', {
  roles: [{ code: 'RECRUITER' }],
  permissions: ['VACANCY_VIEW', 'APPLICATION_VIEW'],
});
const noVacancy = routeActor('employee', {
  roles: [{ code: 'RECRUITER' }],
  permissions: ['CANDIDATE_VIEW', 'APPLICATION_VIEW'],
});
const interviewer = routeActor('employee', {
  roles: [{ code: 'INTERVIEWER' }],
  permissions: ['VACANCY_VIEW', 'INTERVIEW_PARTICIPATE'],
});

describe('returnFromLocation', () => {
  it('keeps My Work, Candidates, Compare, Search, Notifications, and a job pipeline, including sanitized queries', () => {
    expect(returnFromLocation('/my-work', '')).toBe('/my-work');
    expect(returnFromLocation('/my-work', '?day=tomorrow&tab=joining&filter=waiting')).toBe('/my-work?day=tomorrow&tab=joining&filter=waiting');
    expect(returnFromLocation('/candidates', '?stage=Interview&search=laravel')).toBe('/candidates?stage=Interview&search=laravel');
    expect(returnFromLocation('/candidates', '?search=HRIS&job=v1&source=LinkedIn&stage=Interview&ids=c-a7,c-a4')).toBe(
      '/candidates?search=HRIS&job=v1&source=LinkedIn&stage=Interview&ids=c-a7,c-a4',
    );
    expect(returnFromLocation('/candidates/compare', '?job=v1&ids=c1,c2&search=HRIS&source=LinkedIn&stage=Interview')).toBe(
      '/candidates/compare?job=v1&ids=c1,c2&search=HRIS&source=LinkedIn&stage=Interview',
    );
    expect(returnFromLocation('/search', '?q=Ahmed')).toBe('/search?q=Ahmed');
    expect(returnFromLocation('/notifications', '?page=2')).toBe('/notifications?page=2');
    expect(returnFromLocation('/vacancies/j1', '?stage=Offer')).toBe('/vacancies/j1?stage=Offer');
    expect(returnFromLocation('/vacancies', '?view=list')).toBe('/vacancies?view=list');
    expect(returnFromLocation('/vacancies', '?status=hold&view=cards')).toBe('/vacancies?status=hold&view=cards');
    expect(returnFromLocation('/reports', '?tab=source&month=2026-09&job=v1&source=LinkedIn&junk=1')).toBe('/reports?tab=source&month=2026-09&job=v1&source=LinkedIn');
    expect(returnFromLocation('/my-result', '?month=2026-09&job=v1&measure=overdueFollowUps&junk=1')).toBe('/my-result?month=2026-09&job=v1&measure=overdueFollowUps');
    expect(returnFromLocation('/vacancies', '?view=cards')).toBe('/vacancies?view=cards');
  });

  it('returns to Team work with only supported, validated filters', () => {
    expect(returnFromLocation('/team-work', '?tab=waiting&branch=Dubai&job=HRIS%20Developer&status=overdue&page=2&junk=1'))
      .toBe('/team-work?tab=waiting&branch=Dubai&job=HRIS+Developer&status=overdue&page=2');
    expect(fileReturnTo('/team-work?tab=unknown&status=closed&page=0&reassign=bad%2Fid&branch=Riyadh'))
      .toEqual({ href: '/team-work?branch=Riyadh', kind: 'team-work' });
  });

  it('drops a nested returnTo, sanitizes unknown keys, and rejects pages the file will not navigate back to', () => {
    expect(returnFromLocation('/my-work', '?day=tomorrow&returnTo=%2Fsettings')).toBe('/my-work?day=tomorrow');
    expect(returnFromLocation('/search', '?q=Ahmed&returnTo=%2Fmy-work&junk=1')).toBe('/search?q=Ahmed');
    expect(returnFromLocation('/candidates', '?stage=Interview&junk=1')).toBe('/candidates?stage=Interview');
    expect(returnFromLocation('/search', '')).toBeNull();
    expect(returnFromLocation('/candidates/compare', '?job=v1&ids=c1')).toBeNull();
    expect(returnFromLocation('/vacancies/j1/edit', '')).toBeNull();
  });
});

describe('allowedReturn', () => {
  it('accepts the file contract for an actor who can open that page', () => {
    expect(allowedReturn('/candidates?stage=Interview&q=laravel', recruiter)).toBe('/candidates?stage=Interview&q=laravel');
    expect(allowedReturn('/candidates/compare?job=v1&ids=c1,c2', recruiter)).toBe('/candidates/compare?job=v1&ids=c1,c2');
    expect(allowedReturn('/my-work?day=tomorrow&tab=joining', recruiter)).toBe('/my-work?day=tomorrow&tab=joining');
    expect(allowedReturn('/vacancies/j1?stage=Offer', recruiter)).toBe('/vacancies/j1?stage=Offer');
    expect(allowedReturn('/search?q=Ahmed', recruiter)).toBe('/search?q=Ahmed');
    expect(allowedReturn('/reports?tab=time&month=2026-09&job=v1', recruiter)).toBe('/reports?tab=time&month=2026-09&job=v1');
    expect(allowedReturn('/my-result?month=2026-09&job=v1', recruiter)).toBe('/my-result?month=2026-09&job=v1');
    const manager = routeActor('manager', { roles: [{ code: 'HIRING_MANAGER' }], permissions: ['APPLICATION_VIEW'] });
    expect(allowedReturn('/team-work?tab=waiting&status=overdue', manager)).toBe('/team-work?tab=waiting&status=overdue');
    expect(allowedReturn('/team-work', routeActor('manager', { roles: [{ code: 'HIRING_MANAGER' }], permissions: [] }))).toBeNull();
    expect(allowedReturn('/cv-bank?search=Alex&page=2&junk=discard', recruiter)).toBe('/cv-bank?search=Alex&page=2');
    expect(allowedReturn('/cv-bank?search=Alex', noCandidates)).toBeNull();
    expect(allowedReturn('/cv-bank?search=Alex', interviewer)).toBeNull();
    expect(allowedReturn('/search?q=Ahmed', routeActor('manager', { roles: [{ code: 'HIRING_MANAGER' }], permissions: ['APPLICATION_VIEW'] }))).toBe('/search?q=Ahmed');
    expect(
      allowedReturn(
        '/notifications?page=2',
        routeActor('employee', {
          roles: [{ code: 'RECRUITER' }],
          permissions: ['NOTIFICATION_VIEW', 'APPLICATION_VIEW'],
        }),
      ),
    ).toBe('/notifications?page=2');
  });

  it('rejects external, malformed, nested, and unauthorized targets', () => {
    const rejected = [
      'https://evil.example/candidates',
      '//evil.example/candidates',
      '/settings',
      '/candidates/extra',
      '/applications/a1',
      '/vacancies',
      '/vacancies/j1/edit',
      '/my-work/../settings',
      '/search',
      '/search?q=',
      '/search?q=https://evil.example',
      '/search?q=Ahmed&returnTo=/my-work',
      '/candidates/compare?job=v1',
      '/candidates/compare?job=v1&ids=c1',
      '/candidates/compare?job=v1&ids=c1,c2,c3,c4,c5',
      `/${'a'.repeat(2001)}`,
      '/candidates?\nstage=Interview',
      '/candidates?a=1?b=2',
      '/candidates?returnTo=/my-work',
    ];
    for (const raw of rejected) expect(allowedReturn(raw, recruiter)).toBeNull();
    expect(allowedReturn('/candidates', interviewer)).toBeNull();
    expect(allowedReturn('/candidates/compare?job=v1&ids=c1,c2', interviewer)).toBeNull();
    expect(allowedReturn('/candidates', noCandidates)).toBeNull();
    expect(allowedReturn('/candidates/compare?job=v1&ids=c1,c2', noCandidates)).toBeNull();
    expect(allowedReturn('/notifications', noCandidates)).toBeNull();
    expect(allowedReturn('/vacancies/j1', noVacancy)).toBeNull();
    // Ticket 14: managers with CANDIDATE_VIEW have a team-scoped Candidates page; without CANDIDATE_VIEW it is rejected.
    expect(allowedReturn('/candidates', routeActor('manager', { roles: [{ code: 'HIRING_MANAGER' }], permissions: ['APPLICATION_VIEW', 'CANDIDATE_VIEW'] }))).toBe('/candidates');
    expect(allowedReturn('/candidates', routeActor('manager', { roles: [{ code: 'HIRING_MANAGER' }], permissions: ['APPLICATION_VIEW'] }))).toBeNull();
  });
});

describe('withReturnTo', () => {
  it('appends a shaped return only on application, offer, hire, and candidate detail links', () => {
    const back = '/my-work?filter=waiting';
    const encoded = encodeURIComponent(back);
    expect(withReturnTo('/applications/a1?drawer=scorecard&interview=i1', back)).toBe(`/applications/a1?drawer=scorecard&interview=i1&returnTo=${encoded}`);
    expect(withReturnTo('/offers/o1', back)).toBe(`/offers/o1?returnTo=${encoded}`);
    expect(withReturnTo('/hires/h1', back)).toBe(`/hires/h1?returnTo=${encoded}`);
    expect(withReturnTo('/candidates/c1', back)).toBe(`/candidates/c1?returnTo=${encoded}`);
    expect(withReturnTo('/candidates/c1/documents', back)).toBe(`/candidates/c1/documents?returnTo=${encoded}`);
    expect(withReturnTo('/applications/a1', '/search?q=Ahmed')).toBe(`/applications/a1?returnTo=${encodeURIComponent('/search?q=Ahmed')}`);
    expect(withReturnTo('/applications/a1', '/candidates/compare?job=v1&ids=c1,c2')).toBe(
      `/applications/a1?returnTo=${encodeURIComponent('/candidates/compare?job=v1&ids=c1,c2')}`,
    );
    expect(withReturnTo('/vacancies/j1', back)).toBe('/vacancies/j1');
    expect(withReturnTo('/my-interviews?interview=i1', back)).toBe('/my-interviews?interview=i1');
    expect(withReturnTo('/candidates?tab=bank', back)).toBe('/candidates?tab=bank');
    expect(withReturnTo('/candidates/compare?job=v1&ids=c1,c2', back)).toBe('/candidates/compare?job=v1&ids=c1,c2');
  });

  it('leaves an existing returnTo and rejects a return the file will not keep', () => {
    expect(withReturnTo('/applications/a1?returnTo=%2Fcandidates', '/my-work')).toBe('/applications/a1?returnTo=%2Fcandidates');
    expect(withReturnTo('/applications/a1', 'https://evil.example/my-work')).toBe('/applications/a1');
    expect(withReturnTo('/applications/a1', '/search')).toBe('/applications/a1');
    expect(withReturnTo('/applications/a1', '/candidates/compare?job=v1')).toBe('/applications/a1');
    expect(withReturnTo('/applications/a1', 0 as unknown as string)).toBe('/applications/a1');
  });
});

describe('interview scorecard return targets', () => {
  it('carries supported work and interview pages plus application records to the full scorecard page', () => {
    expect(interviewReturnTo('/team-work?tab=waiting&junk=1')).toBe('/team-work?tab=waiting');
    expect(interviewReturnTo('/my-interviews')).toBe('/my-interviews');
    expect(interviewReturnTo('/team-interviews')).toBe('/team-interviews');
    expect(interviewReturnTo('/applications/a_1-2')).toBe('/applications/a_1-2');
    expect(interviewReturnTo('/applications/a1?tab=documents')).toBe('/applications/a1?tab=documents');
    expect(withInterviewReturnTo('/interviews/i1/scorecard', '/team-work?tab=waiting')).toBe('/interviews/i1/scorecard?returnTo=%2Fteam-work%3Ftab%3Dwaiting');
    expect(withInterviewReturnTo('/interviews/i1/scorecard', '/applications/a1')).toBe('/interviews/i1/scorecard?returnTo=%2Fapplications%2Fa1');
  });

  it('rejects external, malformed, nested, and unrelated return routes', () => {
    for (const value of ['https://evil.example', '//evil.example', '/\\evil.example', '/applications/a1?drawer=offer', '/admin', '/interviews/i1/scorecard']) {
      expect(interviewReturnTo(value)).toBeNull();
    }
    expect(withInterviewReturnTo('/interviews/i1/scorecard', 'https://evil.example')).toBe('/interviews/i1/scorecard');
    expect(withInterviewReturnTo('/applications/a1', '/my-work')).toBe('/applications/a1');
    expect(withInterviewReturnTo('/interviews/i1/scorecard?returnTo=%2Fmy-work', '/team-work')).toBe('/interviews/i1/scorecard?returnTo=%2Fmy-work');
  });
});
