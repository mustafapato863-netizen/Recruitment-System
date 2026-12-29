import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTION_KEY } from '../../common/decorators/audit-action.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { ReportsController } from '../reports.controller';

describe('ReportsController export audit trail & RBAC metadata', () => {
  const cases: Array<[keyof ReportsController, string]> = [
    ['exportExcel', 'REPORT_OVERVIEW_EXPORT_XLSX'],
    ['exportVacancyTrackerExcel', 'REPORT_VACANCY_TRACKER_EXPORT_XLSX'],
    ['exportCandidateActivityExcel', 'REPORT_CANDIDATE_ACTIVITY_EXPORT_XLSX'],
    ['exportMonthlyManagerExcel', 'REPORT_MONTHLY_MANAGER_EXPORT_XLSX'],
  ];

  it.each(cases)('%s requires APPLICATION_VIEW and records @AuditAction(%s)', (method, expectedAction) => {
    const handler = Object.getOwnPropertyDescriptor(ReportsController.prototype, method)?.value as object;
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual(['APPLICATION_VIEW']);
    expect(Reflect.getMetadata(AUDIT_ACTION_KEY, handler)).toBe(expectedAction);
  });
});
