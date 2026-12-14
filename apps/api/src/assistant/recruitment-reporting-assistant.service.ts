import { Injectable } from '@nestjs/common';
import type { AssistantAskResponse, AssistantSeat, AuthUser } from '@recruitflow/contracts';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { PrismaService } from '../database/prisma.service';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { AccessControlService } from '../access-control/access-control.service';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { ReportsService } from '../reports/reports.service';
import type { MonthlyManagerReportQueryDto } from '../reports/reports.dto';
import { cairoToday, monthRange } from '../results/results.calc';

type Topic = 'vacancies' | 'hires' | 'joiners' | 'funnel' | 'pipeline' | 'blockers' | 'roles';
type Period = Pick<MonthlyManagerReportQueryDto, 'month' | 'from' | 'to'>;
const MONTHS = [
  'jan(?:uary)?', 'feb(?:ruary)?', 'mar(?:ch)?', 'apr(?:il)?', 'may', 'jun(?:e)?',
  'jul(?:y)?', 'aug(?:ust)?', 'sep(?:t(?:ember)?)?', 'oct(?:ober)?', 'nov(?:ember)?', 'dec(?:ember)?',
];
const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const FILTERS = { site: 'branchId', dept: 'departmentId', owner: 'ownerId', job: 'vacancyId' } as const;
const PAGE = '/reports?report=monthly';

function isArabicText(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function normalizeArabicDigitsAndLetters(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىئ]/g, 'ي');
}

function followUpsForTopic(topic: Topic, arabic: boolean): string[] {
  if (arabic) {
    switch (topic) {
      case 'vacancies':
        return ['إيه العوائق الحالية في التوظيف؟', 'كام شخص متوقع ينضم الشهر الجاي؟'];
      case 'hires':
        return ['كام شاغر مفتوح أو متبقي الشهر ده؟', 'اعرض مسار التوظيف والتحويل للشهر اللي فات'];
      case 'joiners':
        return ['كام شخص اتعين الشهر ده؟', 'إيه العوائق الحالية في التوظيف؟'];
      case 'funnel':
        return ['كام مرشح في البايبلاين حالياً؟', 'كام شخص اتعين الشهر ده؟'];
      case 'pipeline':
        return ['اعرض مسار التوظيف والتحويل للشهر الحالي', 'إيه العوائق الحالية في التوظيف؟'];
      case 'blockers':
        return ['كام شاغر مفتوح أو متبقي الشهر ده؟', 'كام شخص متوقع ينضم الشهر الجاي؟'];
      case 'roles':
        return ['كام شخص اتعين الشهر ده؟', 'كام شاغر مفتوح أو متبقي الشهر ده؟'];
    }
  }
  switch (topic) {
    case 'vacancies':
      return ['What are the current hiring blockers?', 'How many people are expected to join next month?'];
    case 'hires':
      return ['How many seats are filled or still needed this month?', 'Show the recruiter funnel for last month'];
    case 'joiners':
      return ['How many people were hired this month?', 'What are the current hiring blockers?'];
    case 'funnel':
      return ['How many applications are currently in the pipeline?', 'How many people were hired this month?'];
    case 'pipeline':
      return ['Show the recruiter funnel for this month', 'What are the current hiring blockers?'];
    case 'blockers':
      return ['How many seats are filled or still needed this month?', 'How many people are expected to join next month?'];
    case 'roles':
      return ['How many seats are filled or still needed this month?', 'How many people were hired this month?'];
  }
}

function reportTopic(question: string): Topic | null {
  const norm = normalizeArabicDigitsAndLetters(question);
  if (/\b(?:GATE_|OFFER_PAY_|DUE_DATE_REQUIRED)|^(?:where (?:can|do|is)|how (?:can|do|does|is) (?:i\b|we\b|the system)|what (?:does|is the definition))/i.test(question)) return null;
  if (/^(?:ازاي|كيف|فين|ما معني|يعني ايه)\b/i.test(norm.trim()) && !/(?:كام|كم|عدد|احصائ|تقرير)/.test(norm)) return null;

  if (/\brole.by.entity\b/i.test(question) || (/\b(?:by|which|what) (?:job )?(?:role|position)s?\b/i.test(question) && /\b(?:fill\w*|hire\w*|join\w*|start\w*)\b/i.test(question)) || /(?:ايه|اي|ما هي) (?:الوظايف|المسميات) .*(?:اتقفلت|اتعينت|تم تعيين|انضمت)/.test(norm)) return 'roles';
  if (/\b(?:blocker|challenge|bottleneck|delay reason)s?\b|\bwhat (?:is |was )?blocking\b/i.test(question) || /(?:عوائق|عائق|مشاكل|تاخير|معوقات) (?:التوظيف|الوظايف|التعيين)?|(?:ايه|ما) (?:العوائق|المعوقات)/.test(norm)) return 'blockers';
  if (/\b(?:conversion|conversions|funnel|drop.off|dropping out|drop out|weakest stage|recruiter performance)\b/i.test(question) || /(?:مسار التوظيف|نسبه التحويل|معدل التحويل|اداء الركروتر|اداء فريق التوظيف|تسرب المرشحين)/.test(norm)) return 'funnel';
  if ((/\b(?:in process|in the pipeline|active applications|pipeline count|pipeline as of)\b/i.test(question) && !/\boffers in process\b/i.test(question)) || /(?:كام|كم|عدد) .*(?:في البايبلاين|قيد الاجراء|ملفات نشطه|مرشح في البايبلاين)/.test(norm)) return 'pipeline';
  if (/\b(?:hired|hires|actual join|accepted offer|offers accepted|started work|filled positions)\w*|^how many\b.*\bhire\b/i.test(question) || /(?:كام|كم|عدد) .*(?:اتعين|تم تعيين|تعيينات|انضم|بدا العمل|اوفر مقبول|عروض مقبوله)/.test(norm)) return 'hires';
  if (/\b(?:expected to join|expected join|planned join|joining forecast|joiners next month)\w*/i.test(question) || /(?:متوقع ينضم|توقعات الانضمام|هينضم|منضمين الشهر الجاي|الانضمام المتوقع)/.test(norm)) return 'joiners';
  if (/\b(?:vacanc(?:y|ies) (?:coverage|status)|still needed|(?:filled|planned|remaining|open|on hold) seats|seats are filled|slots to fill|offers in (?:process|progress))\b/i.test(question) || /(?:كام|كم|عدد|تغطيه|حاله) .*(?:شاغر|شواغر|وظايف مفتوحه|مقاعد|مقعد|محتاجين|متبقي)/.test(norm)) return 'vacancies';
  return null;
}

function validDay(day: string, now: Date) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || day > cairoToday(now)) return false;
  const parsed = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function periodFor(question: string, context: URLSearchParams, now: Date): Period | null {
  const current = cairoToday(now).slice(0, 7);
  const explicit = [...question.matchAll(/\b(20\d{2}-(?:0[1-9]|1[0-2]))\b(?!-\d{2})/g)].map((m) => m[1]!);
  const named = [...question.matchAll(new RegExp(`\\b(${MONTHS.join('|')})\\b(?:\\s+(20\\d{2}))?`, 'gi'))]
    .filter((m) => m[1]!.toLowerCase() !== 'may' || m[2] || /(?:in|for|to|through|–|-)\s*$/i.test(question.slice(0, m.index)));
  const year = named.filter((m) => m[2]).at(-1)?.[2] ?? current.slice(0, 4);
  const months = [...new Set([...explicit, ...named.map((m) => {
    const number = MONTHS.findIndex((name) => new RegExp(`^${name}$`, 'i').test(m[1]!)) + 1;
    return `${m[2] ?? year}-${String(number).padStart(2, '0')}`;
  })])];
  const days = [...question.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((m) => m[1]!);
  if (days.length) {
    if (days.length > 2 || months.length || !days.every((day) => validDay(day, now))) return null;
    const to = days.at(-1)!;
    const from = days.length === 1 && /\bas of\b/i.test(question) ? `${to.slice(0, 7)}-01` : days[0]!;
    return from <= to ? { from, to } : null;
  }
  if (months.some((month) => month > current) || months.length > 2) return null;
  if (months.length === 2) {
    if (months[0]! > months[1]!) return null;
    const from = monthRange(months[0], now)!;
    const to = monthRange(months[1], now)!;
    return { from: from.firstDay, to: cairoToday(new Date(to.to.getTime() - 1)) };
  }
  if (months[0]) return { month: months[0] };
  const normQ = normalizeArabicDigitsAndLetters(question);
  if (/\b(?:last|previous) month\b/i.test(question) || /(?:الشهر اللي فات|الشهر الماضي|الشهر السابق)/.test(normQ)) {
    const date = new Date(`${current}-01T12:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() - 1);
    return { month: date.toISOString().slice(0, 7) };
  }
  if (/\btoday\b/i.test(question) || /(?:النهارده|اليوم)/.test(normQ)) return { from: cairoToday(now), to: cairoToday(now) };
  if (/\b(?:this month|next month|current(?:ly| month)?)\b/i.test(question) || /(?:الشهر ده|الشهر الحالي|هذا الشهر|الشهر الجاي|الشهر القادم|حاليا)/.test(normQ)) return { month: current };
  const years = [...new Set(question.match(/\b20\d{2}\b/g) ?? [])];
  if (years.length) {
    const year = years[0]!;
    if (years.length !== 1 || year > current.slice(0, 4)) return null;
    return { from: `${year}-01-01`, to: year === current.slice(0, 4) ? cairoToday(now) : `${year}-12-31` };
  }
  if (/\b(?:last week|yesterday|last quarter|this quarter)\b/i.test(question)) return null;
  const from = context.get('from');
  const to = context.get('to');
  if (from && to && validDay(from, now) && validDay(to, now) && from <= to) return { from, to };
  const selected = context.get('month');
  return { month: selected && MONTH.test(selected) && selected <= current ? selected : current };
}

function scopedLink(filters: MonthlyManagerReportQueryDto) {
  const params = new URLSearchParams({ report: 'monthly', source: 'assistant' });
  if (filters.month) params.set('month', filters.month);
  if (filters.country) params.set('country', filters.country);
  if (filters.from && filters.to) {
    params.set('from', filters.from);
    params.set('to', filters.to);
  }
  for (const [key, field] of Object.entries(FILTERS)) {
    const value = filters[field];
    if (value) params.set(key, value);
  }
  return `/reports?${params}`;
}

function clean(value: string) {
  return value.replace(/[\r\n\x60*]/g, ' ').trim().slice(0, 160);
}

function listed<T>(rows: T[], format: (row: T) => string) {
  return rows.length
    ? [...rows.slice(0, 12).map(format), ...(rows.length > 12 ? [`Showing 12 of ${rows.length} groups. Open the report for the full list.`] : [])].join('\n')
    : 'No matching records are visible in this scope.';
}

@Injectable()
export class RecruitmentReportingAssistant {
  constructor(private readonly reports: ReportsService, private readonly prisma: PrismaService, private readonly access: AccessControlService) {}

  async answer(user: AuthUser, seat: AssistantSeat, permitted: boolean, question: string, currentRoute?: string): Promise<AssistantAskResponse | null> {
    const topic = reportTopic(question);
    if (!topic) return null;
    const arabic = isArabicText(question);
    const reply = (answer: string, route?: string, withFollowUps = false): AssistantAskResponse => ({
      answer, seat, mode: 'live-report',
      citations: route ? [{ chunkId: 'monthly-manager-report', title: 'Monthly Manager Report', topic: 'Recruitment data', sourceDoc: 'RecruitFlow reporting records', routes: [route], errorCodes: [] }] : [],
      suggestedActions: route ? [{ label: arabic ? 'افتح التقرير المصدر' : 'Open source report', route }] : [],
      followUpQuestions: withFollowUps ? followUpsForTopic(topic, arabic) : [],
    });
    if (!permitted) return reply(arabic ? 'صلاحياتك الحالية لا تشمل عرض تقارير التوظيف.' : 'Your current permissions do not include recruitment reporting.');

    const now = new Date();
    const context = currentRoute?.split('?')[0] === '/reports'
      ? new URLSearchParams(currentRoute.slice('/reports'.length))
      : new URLSearchParams();
    const period = periodFor(question, context, now);
    if (!period) return reply('Choose an elapsed month or an ordered date range. For example, September 2026 or August–September 2026.');
    const filters: MonthlyManagerReportQueryDto = { ...period };
    for (const [key, field] of Object.entries(FILTERS)) {
      const id = context.get(key);
      if (!id) continue;
      if (!UUID.test(id)) return reply('Choose a valid report filter and ask again.', PAGE);
      filters[field] = id;
    }

    const recruiter = question.match(/\brecruiter\s*:\s*([^;?,]+)/i)?.[1]
      ?? question.match(/\bdid ([\p{Lu}][\p{L}.-]*(?: [\p{Lu}][\p{L}.-]*)?) (?:hire|close|place|start)\b/u)?.[1]
      ?? question.match(/\b([\p{Lu}][\p{L}.-]*(?: [\p{Lu}][\p{L}.-]*)?)['’]s (?:recruitment )?(?:funnel|activity|hires)\b/u)?.[1];
    if (recruiter) {
      const name = recruiter.trim().replace(/^(?:show|compare|give me) /i, '');
      const visibility = await this.access.getApplicationVisibilityWhere(user);
      const matches = await this.prisma.user.findMany({
        where: {
          organizationId: user.organizationId,
          AND: [
            { OR: [{ id: user.userId }, { primaryApplications: { some: visibility } }] },
            { OR: [
              { displayName: { equals: name, mode: 'insensitive' } },
              { displayName: { startsWith: `${name} `, mode: 'insensitive' } },
            ] },
          ],
        },
        select: { id: true }, take: 2,
      });
      if (matches.length !== 1) return reply('Select one recruiter in the Monthly Manager Report, then ask again.', PAGE);
      filters.ownerId = matches[0]!.id;
    }

    const site = question.match(/\bsite\s*:\s*([^;?,]+)/i)?.[1]
      ?? question.match(/\b(?:in|for)\s+(Dubai|Sharjah|Ajman|Offshore(?: Cairo)?)\b/i)?.[1]
      ?? question.match(/\b(Offshore) hiring\b/i)?.[1];
    if (site) {
      const name = site.trim();
      const visibility = await this.access.getVacancyVisibilityWhere(user);
      const matches = await this.prisma.branch.findMany({
        where: { organizationId: user.organizationId, vacancies: { some: visibility }, OR: [
          { name: { equals: name, mode: 'insensitive' } },
          { city: { equals: name, mode: 'insensitive' } },
          ...(name.toLowerCase() === 'offshore' ? [{ name: { startsWith: 'Offshore ', mode: 'insensitive' as const } }] : []),
        ] },
        select: { id: true }, take: 2,
      });
      if (matches.length !== 1) return reply('Select the specific site in the Monthly Manager Report, then ask again.', PAGE);
      filters.branchId = matches[0]!.id;
    }

    const department = question.match(/\bdepartment\s*:\s*([^;?,]+)/i)?.[1];
    if (department) {
      const visibility = await this.access.getVacancyVisibilityWhere(user);
      const matches = await this.prisma.masterDataValue.findMany({
        where: {
          organizationId: user.organizationId,
          category: 'departments',
          name: { equals: department.trim(), mode: 'insensitive' },
          departmentRequests: { some: { vacancy: visibility } },
        },
        select: { id: true }, take: 2,
      });
      if (matches.length !== 1) return reply('Select the department in the Monthly Manager Report, then ask again.', PAGE);
      filters.departmentId = matches[0]!.id;
    }

    const country = context.get('country');
    if (country && !/^[A-Z]{3}$/.test(country)) return reply('Choose a valid report country and ask again.', PAGE);
    if (/\b(?:UAE|United Arab Emirates)\b/i.test(question) || /(?:الامارات)/.test(normalizeArabicDigitsAndLetters(question))) filters.country = 'ARE';
    else if (country) filters.country = country;
    const route = scopedLink(filters);
    const selectedCurrentMonth = period.month === cairoToday(now).slice(0, 7);
    if (topic === 'vacancies' && !selectedCurrentMonth && period.to !== cairoToday(now)) {
      return reply('Historical vacancy seat balances are unavailable. Ask for current vacancy coverage or actual starts during the selected period.', route);
    }
    if (topic === 'joiners' && !selectedCurrentMonth) {
      return reply('The joining forecast reflects current scheduled starts. Historical forecasts are unavailable. Ask for actual starts in that period or expected joiners this month.', route);
    }
    if (topic === 'blockers' && !selectedCurrentMonth && period.to !== cairoToday(now)) {
      return reply('Historical blocker decisions are unavailable. Ask for current blockers to see recorded reasons, owners, actions, and due dates.', route);
    }

    const report = await this.reports.getMonthlyManagerReport(user.organizationId, filters, user);
    const range = report.range;
    const dates = `${cairoToday(new Date(range.from))} through ${cairoToday(new Date(new Date(range.to).getTime() - 1))}`;
    const appliedFilters = [
      filters.country && (filters.country === 'ARE' ? 'UAE' : filters.country), filters.branchId && 'site', filters.departmentId && 'department', filters.ownerId && 'recruiter', filters.vacancyId && 'job',
    ].filter(Boolean);
    const scope = `Period ${dates} (Cairo) · ${appliedFilters.length ? `filters: ${appliedFilters.join(', ')}` : 'records visible to you'}`;
    const metrics = report.talentAcquisition;
    const totals = report.candidateActivity.totals;
    let answer: string;
    switch (topic) {
      case 'vacancies': {
        const s = report.vacancyTracker.summary;
        const departments = new Map<string, { planned: number; filled: number; needed: number }>();
        const groupByDepartment = /\b(?:by|all) department/i.test(question);
        if (groupByDepartment) {
          for (const row of report.vacancyTracker.rows) {
            const label = row.departmentName || 'Unassigned department';
            const totals = departments.get(label) ?? { planned: 0, filled: 0, needed: 0 };
            totals.planned += row.plannedSeats;
            totals.filled += row.filledSeats;
            if (row.isOpen) totals.needed += row.remainingSeats - row.onHoldSeats;
            departments.set(label, totals);
          }
        }
        const detail = groupByDepartment
          ? listed([...departments].sort(([a], [b]) => a.localeCompare(b)), ([label, counts]) =>
              `- ${clean(label)} · ${counts.filled} of ${counts.planned} filled · ${counts.needed} still needed`)
          : listed(report.vacancyTracker.byBranch, (row) => `- ${clean(row.branchName)} · ${row.filledSeats} of ${row.plannedSeats} filled · ${row.onHoldSeats} on hold`);
        answer = [
          `**Vacancy coverage** · ${s.filledSeats} of ${s.plannedSeats} planned seats filled${s.plannedSeats ? ` (${Math.round(100 * s.filledSeats / s.plannedSeats)}%)` : ''}.`,
          `- ${s.stillNeededSeats} still needed · ${s.onHoldSeats} on hold · ${s.offersInProgress} offers or pre-hire files in progress.`,
          'Latest vacancy state in the report scope. Offers and pre-hire files can overlap with open seats.',
          detail,
        ].join('\n');
        break;
      }
      case 'hires': {
        const starts = listed(metrics.joinsByRecruiterAndEntity, (r) => `- ${clean(r.recruiter)} · ${clean(r.entity)} · ${r.joins} starts`);
        answer = `**${totals.actualJoins} actual starts** · ${totals.offersAccepted} accepted offers.\n${starts}`;
        if (/expected to join|expected joiners|joining forecast/i.test(question)) {
          const forecast = report.joiningForecast.summary;
          answer += selectedCurrentMonth
            ? `\nExpected starts: ${forecast.thisMonthCount} this month and ${forecast.nextMonthCount} next month.`
            : '\nHistorical forecasts are unavailable. Ask for expected joiners this month.';
        }
        break;
      }
      case 'joiners':
        answer = `**Expected starts** · ${report.joiningForecast.summary.thisMonthCount} this month · ${report.joiningForecast.summary.nextMonthCount} next month.\n${listed(report.joiningForecast.byBranch, (r) => `- ${clean(r.branchName)} · ${r.thisMonthCount} this month · ${r.nextMonthCount} next month`)}`;
        break;
      case 'funnel':
        answer = `**Recruiter funnel** · Rates use the preceding stage. Only dated evidence through the reporting cutoff counts.\n${listed(metrics.recruiterFunnels, (r) => {
          const series = r.stages.map((s) => `${s.label} ${s.count}${s.fromPreviousPct === null ? '' : ` (${s.fromPreviousPct}%)`}`).join(' → ');
          const lowest = r.stages.reduce<number | null>((index, stage, i) => {
            if (stage.fromPreviousPct === null || stage.fromPreviousPct === 100) return index;
            return index === null || stage.fromPreviousPct < r.stages[index]!.fromPreviousPct! ? i : index;
          }, null);
          const drop = lowest === null ? '' : ` Largest drop: ${r.stages[lowest - 1]!.label} → ${r.stages[lowest]!.label} (${r.stages[lowest]!.fromPreviousPct}% moved forward).`;
          const coverage = r.basis === 'applications' ? ' Recorded invitation coverage unavailable.' : '';
          return `- **${clean(r.recruiter)}** · ${series}.${drop}${coverage}`;
        })}`;
        break;
      case 'pipeline':
        answer = `**${metrics.pipeline.active} applications in process** ${metrics.pipeline.historical ? 'at the end of the selected period' : 'currently'}. ${metrics.pipeline.unknownStage ? `${metrics.pipeline.unknownStage} had insufficient stage evidence and are excluded. ` : ''}Entity and recruiter labels use current records.\n${listed(metrics.pipeline.byEntity, (r) => `- ${clean(r.entity)} · ${clean(r.recruiter)} · ${r.active}`)}`;
        break;
      case 'blockers': {
        const rows = report.vacancyTracker.rows.filter((r) => r.isOpen && r.blockerReason);
        answer = `**${rows.length} open vacancies with a recorded blocker**.\n${listed(rows, (r) => `- ${clean(r.positionTitle)} (${clean(r.departmentName || 'Unassigned department')}) · ${clean(r.blockerReason!)} · Owner ${clean(r.blockerOwnerName || 'unassigned')} · Action ${clean(r.blockerNextAction || 'unrecorded')} · Due ${r.blockerTargetDate || 'unrecorded'}`)}`;
        break;
      }
      case 'roles': {
        const rows = metrics.joinsByPosition;
        answer = `**${rows.reduce((sum, r) => sum + r.joins, 0)} actual starts by entity and role**.\n${listed(rows, (r) => `- ${clean(r.entity)} · ${clean(r.department)} · ${clean(r.position)} · ${r.joins}`)}`;
        break;
      }
    }
    return reply(`${scope}\n\n${answer}`, route, true);
  }
}
