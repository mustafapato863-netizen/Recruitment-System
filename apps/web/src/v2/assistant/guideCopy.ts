import type { AssistantSeat } from '@recruitflow/contracts';

export type GuideLocale = 'en' | 'ar';

export interface GuideCopy {
  title: string;
  dialogLabel: string;
  closeLabel: string;
  switchLanguageLabel: string;
  switchLanguageText: string;
  intro: string;
  suggestedTitle: string;
  suggestedRegionLabel: string;
  suggestedHintReport: string;
  suggestedHintBlocker: string;
  suggestedHintGuide: string;
  suggestedEmptyTitle: string;
  suggestedEmptyBody: string;
  loadingSuggestions: string;
  suggestionsFallbackNote: string;
  retry: string;
  retryQuestion: string;
  editQuestion: string;
  lookingUpAnswer: string;
  answerLiveReport: string;
  answerGuide: string;
  answerTagAi: string;
  answerTagGrounded: string;
  answerGroundedNotice: string;
  liveScopeLabel: string;
  liveDateRangeLabel: string;
  copyAnswer: string;
  copyLabel: string;
  copiedAnswer: string;
  copiedLabel: string;
  copyFailedLabel: string;
  relatedDetailsSummary: string;
  nextStepsLabel: string;
  followUpsLabel: string;
  composerLabel: string;
  composerPlaceholder: string;
  composerHint: string;
  sendLabel: string;
  askButton: string;
  newTopic: string;
  jumpToLatest: string;
  contextUpdatedPrefix: string;
  pendingErrorPrefix: string;
  dismissErrorCode: string;
  restrictedBadge: string;
  rateLimitedBadge: string;
  errorBadge: string;
  errorSuggestionsRetryable: string;
  errorSuggestionsRestricted: string;
  errorSuggestionsRateLimited: string;
  errorAskFallback: string;
  errorAskRestricted: string;
  errorAskAuth: string;
  errorAskRateLimited: (seconds: number) => string;
  citationsSummary: (count: number) => string;
  walkthroughsTitle: string;
  walkthroughCardHint: string;
  walkthroughBadge: string;
  walkthroughStepOf: (current: number, total: number) => string;
  walkthroughBack: string;
  walkthroughNext: string;
  walkthroughDone: string;
  walkthroughExit: string;
  walkthroughLocalNote: string;
  seatDisplay: Record<AssistantSeat, string>;
  announceLoading: string;
  announceAnswerReady: (modeLabel: string) => string;
  announceError: (message: string) => string;
  announceNewTopic: string;
  announceScopeReset: string;
}

const GUIDE_COPY: Record<GuideLocale, GuideCopy> = {
  en: {
    title: 'RecruitFlow Guide',
    dialogLabel: 'RecruitFlow Guide',
    closeLabel: 'Close RecruitFlow Guide',
    switchLanguageLabel: 'Switch guide language to Arabic',
    switchLanguageText: 'العربية',
    intro: 'Ask in English or Arabic how to complete a hiring step, resolve a blocking error, or check live numbers in Reports.',
    suggestedTitle: 'Suggested questions',
    suggestedRegionLabel: 'Suggested questions',
    suggestedHintReport: 'Live report question',
    suggestedHintBlocker: 'Blocker help',
    suggestedHintGuide: 'Sends a guide question',
    suggestedEmptyTitle: 'Ready when you are',
    suggestedEmptyBody: 'Ask about this screen, a workflow gate, or a report number below.',
    loadingSuggestions: 'Loading suggested questions…',
    suggestionsFallbackNote: 'Grounded guide mode — live AI synthesis is currently unavailable.',
    retry: 'Retry',
    retryQuestion: 'Retry question',
    editQuestion: 'Edit question',
    lookingUpAnswer: 'Looking up your answer…',
    answerLiveReport: 'Live report',
    answerGuide: 'Guide answer',
    answerTagAi: 'AI',
    answerTagGrounded: 'Grounded',
    answerGroundedNotice: 'Answered from the verified RecruitFlow guide (live AI synthesis unavailable).',
    liveScopeLabel: 'Verified scope',
    liveDateRangeLabel: 'Date range',
    copyAnswer: 'Copy answer',
    copyLabel: 'Copy',
    copiedAnswer: 'Copied answer',
    copiedLabel: 'Copied',
    copyFailedLabel: 'Copy failed',
    relatedDetailsSummary: 'View related guide details',
    nextStepsLabel: 'Where to go next',
    followUpsLabel: 'Follow-up questions',
    composerLabel: 'Ask a question about RecruitFlow',
    composerPlaceholder: 'Ask a question in English or Arabic…',
    composerHint: 'Enter sends · Shift+Enter adds a line',
    sendLabel: 'Send question',
    askButton: 'Ask',
    newTopic: 'New topic',
    jumpToLatest: 'Jump to latest',
    contextUpdatedPrefix: 'Current screen',
    pendingErrorPrefix: 'Error context',
    dismissErrorCode: 'Clear error context',
    restrictedBadge: 'Restricted',
    rateLimitedBadge: 'Rate limited',
    errorBadge: 'Needs retry',
    errorSuggestionsRetryable: 'Could not load suggested questions.',
    errorSuggestionsRestricted: 'Suggested questions are not available for your current access.',
    errorSuggestionsRateLimited: 'Too many requests while loading suggestions. Try again shortly.',
    errorAskFallback: 'Unable to reach the RecruitFlow Guide right now.',
    errorAskRestricted: 'Your current access does not allow this request.',
    errorAskAuth: 'Your session has expired. Please sign in again to continue.',
    errorAskRateLimited: (seconds) => `Rate limit reached. Please wait ${seconds}s before asking again.`,
    citationsSummary: (count) => `Verified sources (${count})`,
    walkthroughsTitle: 'Guided walkthroughs',
    walkthroughCardHint: 'Starts a step-by-step walkthrough',
    walkthroughBadge: 'Walkthrough',
    walkthroughStepOf: (current, total) => `Step ${current} of ${total}`,
    walkthroughBack: 'Back',
    walkthroughNext: 'Next',
    walkthroughDone: 'Done',
    walkthroughExit: 'Close walkthrough',
    walkthroughLocalNote: 'Local step-by-step guide — works even when AI synthesis is unavailable. No account changes are made here.',
    seatDisplay: {
      employee: 'Employee Workspace',
      manager: 'Manager Workspace',
      admin: 'Admin Workspace',
    },
    announceLoading: 'Looking up your answer.',
    announceAnswerReady: (modeLabel) => `${modeLabel} ready.`,
    announceError: (message) => `Guide error: ${message}`,
    announceNewTopic: 'Started a new topic.',
    announceScopeReset: 'Workspace access changed. Conversation cleared.',
  },
  ar: {
    title: 'دليل RecruitFlow',
    dialogLabel: 'دليل RecruitFlow',
    closeLabel: 'إغلاق دليل RecruitFlow',
    switchLanguageLabel: 'التبديل إلى اللغة الإنجليزية',
    switchLanguageText: 'EN',
    intro: 'اسأل بالعربية أو الإنجليزية عن خطوات التوظيف، أو سبب تعطل إجراء معين، أو الأرقام المباشرة في التقارير.',
    suggestedTitle: 'أسئلة مقترحة',
    suggestedRegionLabel: 'أسئلة مقترحة',
    suggestedHintReport: 'سؤال تقرير مباشر',
    suggestedHintBlocker: 'شرح عائق أو خطأ',
    suggestedHintGuide: 'يرسل سؤالًا إلى الدليل',
    suggestedEmptyTitle: 'جاهز لمساعدتك',
    suggestedEmptyBody: 'اكتب سؤالك أدناه حول هذه الشاشة أو خطوة عمل أو رقم في التقارير.',
    loadingSuggestions: 'جاري تحميل الأسئلة المقترحة…',
    suggestionsFallbackNote: 'وضع الدليل الموثّق — التوليد الذكي المباشر غير متاح حاليًا.',
    retry: 'إعادة المحاولة',
    retryQuestion: 'إعادة إرسال السؤال',
    editQuestion: 'تعديل السؤال',
    lookingUpAnswer: 'جاري البحث عن الإجابة…',
    answerLiveReport: 'تقرير مباشر',
    answerGuide: 'إجابة الدليل',
    answerTagAi: 'ذكاء اصطناعي',
    answerTagGrounded: 'دليل موثّق',
    answerGroundedNotice: 'إجابة مستندة إلى دليل RecruitFlow الموثّق (التوليد الذكي غير متاح حاليًا).',
    liveScopeLabel: 'النطاق الموثّق',
    liveDateRangeLabel: 'الفترة الزمنية',
    copyAnswer: 'نسخ الإجابة',
    copyLabel: 'نسخ',
    copiedAnswer: 'تم نسخ الإجابة',
    copiedLabel: 'تم النسخ',
    copyFailedLabel: 'تعذر النسخ',
    relatedDetailsSummary: 'عرض تفاصيل الدليل المرتبطة',
    nextStepsLabel: 'إلى أين تتجه بعد ذلك',
    followUpsLabel: 'أسئلة متابعة',
    composerLabel: 'اكتب سؤالك حول RecruitFlow',
    composerPlaceholder: 'اكتب سؤالك بالعربية أو الإنجليزية…',
    composerHint: 'Enter للإرسال · Shift+Enter لسطر جديد',
    sendLabel: 'إرسال السؤال',
    askButton: 'اسأل',
    newTopic: 'موضوع جديد',
    jumpToLatest: 'الانتقال إلى الأحدث',
    contextUpdatedPrefix: 'الشاشة الحالية',
    pendingErrorPrefix: 'رمز الخطأ المرفق',
    dismissErrorCode: 'إزالة رمز الخطأ',
    restrictedBadge: 'غير متاح',
    rateLimitedBadge: 'تم بلوغ الحد',
    errorBadge: 'تعذر التنفيذ',
    errorSuggestionsRetryable: 'تعذر تحميل الأسئلة المقترحة.',
    errorSuggestionsRestricted: 'الأسئلة المقترحة غير متاحة لصلاحياتك الحالية.',
    errorSuggestionsRateLimited: 'تم إرسال طلبات كثيرة أثناء تحميل الاقتراحات. حاول بعد قليل.',
    errorAskFallback: 'تعذر الوصول إلى دليل RecruitFlow حاليًا.',
    errorAskRestricted: 'صلاحياتك الحالية لا تسمح بهذا الطلب.',
    errorAskAuth: 'انتهت جلستك. يرجى تسجيل الدخول مرة أخرى للمتابعة.',
    errorAskRateLimited: (seconds) => `تم بلوغ حد الطلبات. يرجى الانتظار ${seconds} ثانية قبل المحاولة مرة أخرى.`,
    citationsSummary: (count) => `المصادر الموثّقة (${count})`,
    walkthroughsTitle: 'جولات إرشادية خطوة بخطوة',
    walkthroughCardHint: 'يبدأ جولة إرشادية خطوة بخطوة',
    walkthroughBadge: 'جولة إرشادية',
    walkthroughStepOf: (current, total) => `الخطوة ${current} من ${total}`,
    walkthroughBack: 'السابق',
    walkthroughNext: 'التالي',
    walkthroughDone: 'إنهاء',
    walkthroughExit: 'إغلاق الجولة',
    walkthroughLocalNote: 'دليل محلي خطوة بخطوة — يعمل حتى عند تعذّر التوليد الذكي. لا تُجرى أي تغييرات على الحسابات من هنا.',
    seatDisplay: {
      employee: 'مساحة عمل الموظف',
      manager: 'مساحة عمل المدير',
      admin: 'مساحة عمل المشرف',
    },
    announceLoading: 'جاري البحث عن الإجابة.',
    announceAnswerReady: (modeLabel) => `${modeLabel} جاهزة.`,
    announceError: (message) => `خطأ في الدليل: ${message}`,
    announceNewTopic: 'تم بدء موضوع جديد.',
    announceScopeReset: 'تغيرت صلاحيات مساحة العمل. تم مسح المحادثة.',
  },
};

export function getGuideCopy(locale: GuideLocale): GuideCopy {
  return GUIDE_COPY[locale];
}

export function detectInitialGuideLocale(): GuideLocale {
  if (typeof document !== 'undefined') {
    const lang = document.documentElement.lang?.trim().toLowerCase() ?? '';
    if (lang === 'ar' || lang.startsWith('ar-')) return 'ar';
  }
  return 'en';
}

interface PageLabelPair {
  en: string;
  ar: string;
}

const PAGE_LABEL_RULES: ReadonlyArray<{ test: (pathname: string) => boolean; label: PageLabelPair }> = [
  { test: (p) => p.startsWith('/candidates/compare'), label: { en: 'Candidate Compare', ar: 'مقارنة المرشحين' } },
  {
    test: (p) => p.startsWith('/candidates/upload-cv') || /^\/vacancies\/[^/]+\/upload-cv/.test(p),
    label: { en: 'CV Intake', ar: 'استلام السير الذاتية' },
  },
  { test: (p) => p.startsWith('/cv-bank'), label: { en: 'CV Bank', ar: 'بنك السير الذاتية' } },
  { test: (p) => p.startsWith('/candidates'), label: { en: 'Candidates', ar: 'المرشحون' } },
  { test: (p) => p.startsWith('/sourcing-match'), label: { en: 'Smart Match', ar: 'المطابقة الذكية' } },
  { test: (p) => /^\/applications\/[^/]+\/screening/.test(p), label: { en: 'Screening', ar: 'الفرز الأولي' } },
  { test: (p) => p.startsWith('/applications'), label: { en: 'Application File', ar: 'ملف الطلب' } },
  { test: (p) => /^\/interviews\/[^/]+\/scorecard/.test(p), label: { en: 'Scorecard', ar: 'بطاقة التقييم' } },
  { test: (p) => p.startsWith('/my-interviews'), label: { en: 'My Interviews', ar: 'مقابلاتي' } },
  { test: (p) => p.startsWith('/team-interviews'), label: { en: 'Team Interviews', ar: 'مقابلات الفريق' } },
  { test: (p) => p.startsWith('/interviews'), label: { en: 'Interviews', ar: 'المقابلات' } },
  { test: (p) => p.startsWith('/vacancies'), label: { en: 'Jobs', ar: 'الوظائف' } },
  { test: (p) => p.startsWith('/vacancy-requests'), label: { en: 'Requisitions', ar: 'طلبات التوظيف' } },
  { test: (p) => p.startsWith('/approvals'), label: { en: 'Approvals', ar: 'الموافقات' } },
  { test: (p) => p.startsWith('/offers'), label: { en: 'Offers', ar: 'العروض الوظيفية' } },
  { test: (p) => p.startsWith('/hires') || p.startsWith('/joinings'), label: { en: 'Hires & Joining', ar: 'التعيين والمباشرة' } },
  { test: (p) => p.startsWith('/licenses'), label: { en: 'Medical Licenses', ar: 'التراخيص الطبية' } },
  { test: (p) => p.startsWith('/reports'), label: { en: 'Reports', ar: 'التقارير' } },
  { test: (p) => p.startsWith('/master-data'), label: { en: 'Master Data', ar: 'البيانات الأساسية' } },
  { test: (p) => p.startsWith('/pipeline-settings'), label: { en: 'Pipeline Settings', ar: 'إعدادات المسار' } },
  { test: (p) => p.startsWith('/whatsapp-templates'), label: { en: 'WhatsApp Templates', ar: 'قوالب واتساب' } },
  { test: (p) => p.startsWith('/users'), label: { en: 'Users & Access', ar: 'المستخدمون والصلاحيات' } },
  { test: (p) => p.startsWith('/roles'), label: { en: 'Roles & Permissions', ar: 'الأدوار والصلاحيات' } },
  { test: (p) => p.startsWith('/audit-log'), label: { en: 'Audit Log', ar: 'سجل التدقيق' } },
  { test: (p) => p.startsWith('/integrations'), label: { en: 'Integrations', ar: 'التكاملات' } },
  { test: (p) => p.startsWith('/my-work'), label: { en: 'My Work', ar: 'عملي' } },
  { test: (p) => p.startsWith('/team-work'), label: { en: 'Team Work', ar: 'عمل الفريق' } },
  { test: (p) => p.startsWith('/my-result'), label: { en: 'My Result', ar: 'نتائجي' } },
  { test: (p) => p.startsWith('/notifications'), label: { en: 'Notifications', ar: 'الإشعارات' } },
  { test: (p) => p.startsWith('/profile'), label: { en: 'Profile', ar: 'الملف الشخصي' } },
  { test: (p) => p.startsWith('/search'), label: { en: 'Search', ar: 'البحث' } },
];

export function pageLabelForPath(pathname: string, locale: GuideLocale = 'en'): string | null {
  const match = PAGE_LABEL_RULES.find((rule) => rule.test(pathname));
  return match ? match.label[locale] : null;
}
