import type {
  CreateVacancyRequestInput,
  JdCriteriaDefinition,
  Vacancy,
  VacancyCoreContext,
  VacancyDetailView,
  VacancyRequest,
} from '@recruitflow/contracts';

export const VACANCY_CORE_REPOSITORY = Symbol('VACANCY_CORE_REPOSITORY');

export interface VacancyCoreRepository {
  getContext(organizationId?: string, requesterUserId?: string): Promise<VacancyCoreContext>;
  listRequests(organizationId: string): Promise<VacancyRequest[]>;
  getRequest(organizationId: string, id: string): Promise<VacancyRequest | null>;
  saveRequest(request: VacancyRequest, pendingApprovalId?: string, reviewedCriteria?: JdCriteriaDefinition, sharedDepartmentIds?: string[]): Promise<VacancyRequest>;
  saveRequestAndVacancy(
    request: VacancyRequest,
    vacancy: Vacancy,
  ): Promise<void>;
  createRequest(input: CreateVacancyRequestInput): Promise<VacancyRequest>;
  listVacancies(organizationId: string): Promise<Vacancy[]>;
  getVacancyByRequestId(organizationId: string, requestId: string): Promise<Vacancy | null>;
  getVacancy(organizationId: string, id: string): Promise<Vacancy | null>;
  saveVacancy(vacancy: Vacancy): Promise<Vacancy>;
  ensureUserInOrganization(organizationId: string, userId: string): Promise<void>;
  nextVacancyCode(): Promise<string>;
  getApproverInbox(organizationId: string, userRoleCodes: string[], userId?: string): Promise<VacancyRequest[]>;
  getVacancyDetail(organizationId: string, id: string): Promise<VacancyDetailView | null>;
}

export const requisitionDepartmentSelect = {
  department: { select: { id: true, name: true } },
  sharedDepartments: { select: { department: { select: { id: true, name: true } } }, orderBy: { department: { name: 'asc' } } },
} as const;

export function vacancyDepartmentNames(
  jobDepartment: string | null,
  request?: {
    department?: { name: string } | null;
    sharedDepartments?: { department: { name: string } }[];
  } | null,
): string[] {
  const primary = jobDepartment || request?.department?.name;
  return [...new Set([...(primary ? [primary] : []), ...(request?.sharedDepartments ?? []).map(({ department }) => department.name)])];
}

export function sharedDepartmentsUpdate(ids: string[]) {
  return {
    deleteMany: { departmentId: { notIn: ids } },
    ...(ids.length ? {
      createMany: { data: ids.map((departmentId) => ({ departmentId })), skipDuplicates: true },
    } : {}),
  };
}
