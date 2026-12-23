import type { AssistantSeat } from '@recruitflow/contracts';
import type { GuideLocale } from './guideCopy';

export type WalkthroughId =
  | 'users-find-inactive'
  | 'users-deactivate'
  | 'users-reactivate'
  | 'users-delete-invited';

export interface WalkthroughStep {
  id: string;
  title: Record<GuideLocale, string>;
  purpose: Record<GuideLocale, string>;
  body: Record<GuideLocale, string>;
  note?: Record<GuideLocale, string>;
  /** Verified internal route only; never mutated or fabricated. */
  route?: '/users' | '/audit-log';
  routeLabel?: Record<GuideLocale, string>;
}

export interface WalkthroughDefinition {
  id: WalkthroughId;
  kind: 'access' | 'blocker';
  requiresMutation: boolean;
  title: Record<GuideLocale, string>;
  summary: Record<GuideLocale, string>;
  steps: readonly WalkthroughStep[];
}

export const USERS_WALKTHROUGHS: readonly WalkthroughDefinition[] = [
  {
    id: 'users-find-inactive',
    kind: 'access',
    requiresMutation: false,
    title: {
      en: 'Find inactive users',
      ar: 'العثور على المستخدمين غير النشطين',
    },
    summary: {
      en: 'Filter the directory by Status: Inactive and open a matching account.',
      ar: 'صفِّ دليل المستخدمين حسب الحالة: غير نشط وافتح الحساب المطابق.',
    },
    steps: [
      {
        id: 'open-directory',
        title: {
          en: 'Open the User Directory',
          ar: 'افتح دليل المستخدمين',
        },
        purpose: {
          en: 'Start on the Users screen where account status filters live.',
          ar: 'ابدأ من شاشة المستخدمين حيث توجد مرشحات حالة الحساب.',
        },
        body: {
          en: 'Go to `/users` and make sure the **User Directory** tab is selected (not Visual Org Chart & Reporting Tree).',
          ar: 'انتقل إلى `/users` وتأكد من تحديد تبويب **User Directory** (وليس مخطط الهيكل التنظيمي).',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
      {
        id: 'filter-inactive',
        title: {
          en: 'Select Status: Inactive',
          ar: 'اختر الحالة: غير نشط',
        },
        purpose: {
          en: 'Narrow the directory table to deactivated accounts.',
          ar: 'حصر جدول الدليل في الحسابات المعطَّلة فقط.',
        },
        body: {
          en: 'Use the **Status filter** dropdown above the table and choose **Status: Inactive**.',
          ar: 'استخدم قائمة **Status filter** أعلى الجدول واختر **Status: Inactive**.',
        },
        note: {
          en: 'If no rows appear, check **Search users**, **Role filter**, and **Branch filter** and clear them to see all Inactive accounts.',
          ar: 'إذا لم تظهر صفوف، راجع **Search users** و**Role filter** و**Branch filter** وأفرغها لعرض جميع الحسابات غير النشطة.',
        },
      },
      {
        id: 'open-user-detail',
        title: {
          en: 'Open a matching user',
          ar: 'افتح حساب مستخدم مطابق',
        },
        purpose: {
          en: 'Inspect account details, role, reporting line, and last sign-in.',
          ar: 'راجع تفاصيل الحساب والدور والمدير المباشر وآخر تسجيل دخول.',
        },
        body: {
          en: 'Select the user’s name in the **User** column (`Open <name>`) to open their detail drawer and verify the **Inactive** status chip.',
          ar: 'اضغط على اسم المستخدم في عمود **User** لفتح لوحة التفاصيل والتحقق من شارة الحالة **Inactive**.',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
    ],
  },
  {
    id: 'users-deactivate',
    kind: 'blocker',
    requiresMutation: true,
    title: {
      en: 'Deactivate an account',
      ar: 'تعطيل حساب مستخدم',
    },
    summary: {
      en: 'Review history retention, confirm deactivation, and handle USER_OWNS_OPEN_WORK.',
      ar: 'راجع حفظ السجل، وأكّد التعطيل، وتعامل مع USER_OWNS_OPEN_WORK.',
    },
    steps: [
      {
        id: 'open-active-user',
        title: {
          en: 'Open the active user',
          ar: 'افتح حساب المستخدم النشط',
        },
        purpose: {
          en: 'Reach the account drawer where deactivation and confirmation live.',
          ar: 'الوصول إلى لوحة المستخدم التي تحتوي على إجراء التعطيل والتأكيد.',
        },
        body: {
          en: 'On `/users`, click the user’s name in the **User** column to open their detail drawer. Deactivation keeps the user’s hiring history — accounts are not deleted.',
          ar: 'في `/users` اضغط على اسم المستخدم في عمود **User** لفتح لوحة التفاصيل. يحافظ التعطيل على سجل التوظيف الخاص بالمستخدم ولا يتم حذف الحسابات.',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
      {
        id: 'confirm-deactivate',
        title: {
          en: 'Use Deactivate → Confirm deactivate',
          ar: 'استخدم تعطيل ثم تأكيد التعطيل',
        },
        purpose: {
          en: 'Prevent accidental sign-in revocation using the real two-step confirmation.',
          ar: 'منع تعطيل تسجيل الدخول بالخطأ عبر التأكيد ذي الخطوتين.',
        },
        body: {
          en: 'In the user detail drawer, click **Deactivate** and then **Confirm deactivate**. The Guide never changes account status for you — complete the confirmation on the Users screen.',
          ar: 'داخل لوحة تفاصيل المستخدم اضغط **Deactivate** ثم **Confirm deactivate**. لا يغيّر الدليل حالة الحساب نيابةً عنك — أكمل التأكيد من شاشة المستخدمين.',
        },
      },
      {
        id: 'handle-open-work',
        title: {
          en: 'If blocked by USER_OWNS_OPEN_WORK',
          ar: 'إذا تم الإيقاف بسبب USER_OWNS_OPEN_WORK',
        },
        purpose: {
          en: 'Clear open ownership before retrying deactivation.',
          ar: 'نقل الأعمال المفتوحة قبل إعادة محاولة التعطيل.',
        },
        body: {
          en: 'When the API returns `USER_OWNS_OPEN_WORK`, the drawer displays **"[Name] still owns open work"** along with any counts returned by the server (open files as primary recruiter or task owner, open jobs, and open requisitions). If counts are omitted, it states that counts are unavailable.',
          ar: 'عندما يعيد الخادم `USER_OWNS_OPEN_WORK` تعرض اللوحة رسالة تفيد بأن المستخدم لا يزال يملك أعمالًا مفتوحة مع الأعداد التي أعادها الخادم إن وُجدت (الملفات المفتوحة والوظائف المفتوحة وطلبات التوظيف). وإن لم تتوفر أعداد فسيوضح ذلك.',
        },
        note: {
          en: 'For open files, use **Move their open files to**, pick a **Reason (admin override, kept in Audit)**, and click **Reassign <count> file(s)** or **Reassign all open files** (only where your permissions allow). Open jobs and requisitions must be reassigned on the job or requisition itself.',
          ar: 'للملفات المفتوحة استخدم **Move their open files to** واختر **Reason (admin override, kept in Audit)** ثم اضغط **Reassign <count> file(s)** أو **Reassign all open files** (فقط حيث تسمح صلاحياتك). أما الوظائف وطلبات التوظيف المفتوحة فيجب نقلها من شاشة الوظيفة أو الطلب نفسه.',
        },
      },
      {
        id: 'retry-deactivate',
        title: {
          en: 'Retry deactivation',
          ar: 'أعد محاولة التعطيل',
        },
        purpose: {
          en: 'Complete deactivation once open ownership is cleared.',
          ar: 'إتمام التعطيل بعد إزالة الأعمال المفتوحة.',
        },
        body: {
          en: 'After reassigning the open work, return to the user’s detail drawer on `/users` and click **Deactivate** → **Confirm deactivate** again.',
          ar: 'بعد إعادة إسناد الأعمال المفتوحة، عُد إلى لوحة تفاصيل المستخدم في `/users` واضغط **Deactivate** ثم **Confirm deactivate** مرة أخرى.',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
    ],
  },
  {
    id: 'users-reactivate',
    kind: 'access',
    requiresMutation: true,
    title: {
      en: 'Reactivate an account',
      ar: 'إعادة تفعيل حساب مستخدم',
    },
    summary: {
      en: 'Find an Inactive user and restore Active status from the detail drawer.',
      ar: 'اعثر على المستخدم غير النشط وأعد حالته إلى نشط من لوحة التفاصيل.',
    },
    steps: [
      {
        id: 'locate-inactive',
        title: {
          en: 'Filter by Status: Inactive',
          ar: 'صفِّ حسب الحالة: غير نشط',
        },
        purpose: {
          en: 'Find the deactivated account in the directory.',
          ar: 'الوصول إلى الحساب المعطَّل في دليل المستخدمين.',
        },
        body: {
          en: 'Open `/users`, keep **User Directory** selected, and set **Status filter** to **Status: Inactive**.',
          ar: 'افتح `/users` وتأكد من تبويب **User Directory** ثم اختر **Status: Inactive** من قائمة **Status filter**.',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
      {
        id: 'open-inactive-detail',
        title: {
          en: 'Open the user detail drawer',
          ar: 'افتح لوحة تفاصيل المستخدم',
        },
        purpose: {
          en: 'Verify you selected the right account before restoring access.',
          ar: 'التأكد من اختيار الحساب الصحيح قبل إعادة الصلاحية.',
        },
        body: {
          en: 'Click the user’s name in the **User** column and confirm their status chip reads **Inactive**.',
          ar: 'اضغط على اسم المستخدم في عمود **User** وتحقق من أن شارة الحالة هي **Inactive**.',
        },
      },
      {
        id: 'click-reactivate',
        title: {
          en: 'Click Reactivate',
          ar: 'اضغط إعادة تفعيل',
        },
        purpose: {
          en: 'Restore Active status on the Users screen.',
          ar: 'استعادة حالة الحساب إلى نشط من شاشة المستخدمين.',
        },
        body: {
          en: 'Click the primary **Reactivate** button in the detail drawer. Once updated to **Active**, the user can sign in again with their existing credentials (and must change their password if **Must change password** is shown).',
          ar: 'اضغط زر **Reactivate** الرئيسي في لوحة التفاصيل. بعد تحديث الحالة إلى **Active** يمكن للمستخدم تسجيل الدخول مرة أخرى ببياناته الحالية (وتغيير كلمة المرور إذا ظهرت شارة **Must change password**).',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
    ],
  },
  {
    id: 'users-delete-invited',
    kind: 'blocker',
    requiresMutation: true,
    title: {
      en: 'Delete an eligible invited user',
      ar: 'حذف حساب مدعو مؤهل نهائيًا',
    },
    summary: {
      en: 'Filter Status: Invited, verify server eligibility, confirm permanent delete, then verify removal and check Audit if permitted.',
      ar: 'صفِّ حسب Status: Invited، تحقّق من أهلية الخادم، أكّد الحذف النهائي، ثم تحقق من الإزالة وراجع سجل التدقيق إن أمكن.',
    },
    steps: [
      {
        id: 'filter-invited',
        title: {
          en: 'Filter by Status: Invited',
          ar: 'صفِّ حسب الحالة: مدعو',
        },
        purpose: {
          en: 'Locate unused invited accounts on the User Directory tab.',
          ar: 'العثور على الحسابات المدعوة غير المستخدمة في دليل المستخدمين.',
        },
        body: {
          en: 'Open `/users` with **User Directory** selected and set **Status filter** to **Status: Invited** (or narrow with **Search users** and verify the **Invited** status chip). Only server-eligible, unused **Invited** accounts can be deleted.',
          ar: 'افتح `/users` مع تحديد تبويب **User Directory** واضبط **Status filter** على **Status: Invited** (أو ابحث عبر **Search users** وتأكد من شارة الحالة **Invited**). يُسمح بالحذف النهائي فقط للحسابات المدعوة غير المستخدمة والمؤهلة من الخادم.',
        },
        route: '/users',
        routeLabel: {
          en: 'Open Users',
          ar: 'افتح المستخدمين',
        },
      },
      {
        id: 'open-invited-detail-check',
        title: {
          en: 'Open the detail drawer and check server eligibility',
          ar: 'افتح لوحة التفاصيل وتحقق من أهلية الخادم',
        },
        purpose: {
          en: 'Let the server determine whether permanent deletion is permitted.',
          ar: 'السماح للخادم بتحديد ما إذا كان الحذف النهائي مسموحًا.',
        },
        body: {
          en: 'Select the user’s name in the **User** column (`Open <name>`) and review the **Permanent deletion** section. Wait for the server check to finish — only eligible accounts show **Delete invited account**.',
          ar: 'اضغط على اسم المستخدم في عمود **User** لفتح لوحة التفاصيل وراجع قسم **Permanent deletion**. انتظر انتهاء فحص الخادم — يظهر زر **Delete invited account** للحسابات المؤهلة فقط.',
        },
        note: {
          en: 'Protected self/admin accounts and any associated or ever-activated accounts stay and cannot be deleted. If ineligible, deactivate the account instead where applicable to preserve history. If the check fails, use **Retry** or **Recheck eligibility**.',
          ar: 'الحسابات المحمية (حسابك الشخصي/المسؤول) وأي حساب مرتبط بسجلات أو تم تفعيله سابقًا يبقى ولا يمكن حذفه. عند عدم الأهلية استخدم التعطيل بدلًا من ذلك لحفظ السجل حيثما ينطبق. وإذا فشل الفحص استخدم **Retry** أو **Recheck eligibility**.',
        },
      },
      {
        id: 'confirm-permanent-delete',
        title: {
          en: 'Use Delete invited account → Confirm permanent delete',
          ar: 'استخدم حذف الحساب المدعو ثم تأكيد الحذف النهائي',
        },
        purpose: {
          en: 'Acknowledge that permanent deletion is irreversible and complete it on the Users screen.',
          ar: 'الإقرار بأن الحذف النهائي لا يمكن التراجع عنه وإتمامه من شاشة المستخدمين.',
        },
        body: {
          en: 'Permanent deletion cannot be undone. Click **Delete invited account**, verify the name and email shown, and click **Confirm permanent delete** (or **Cancel** to keep the account). The Guide never opens a confirm dialog or deletes accounts for you.',
          ar: 'الحذف النهائي لا يمكن التراجع عنه. اضغط **Delete invited account** وتأكد من الاسم والبريد الإلكتروني ثم اضغط **Confirm permanent delete** (أو **Cancel** للإبقاء على الحساب). لا يفتح الدليل نافذة التأكيد ولا يحذف الحسابات نيابةً عنك.',
        },
        note: {
          en: 'There is no optimistic or fake success: wait for the server confirmation message. If deletion fails, the account is retained — review the error and click **Recheck eligibility**.',
          ar: 'لا يوجد نجاح متفائل أو وهمي: انتظر رسالة تأكيد الخادم. وإذا فشل الحذف يبقى الحساب محفوظًا — راجع الخطأ واضغط **Recheck eligibility**.',
        },
      },
      {
        id: 'refresh-and-audit',
        title: {
          en: 'Verify removal and check Audit if permitted',
          ar: 'تحقق من إزالة الحساب وراجع سجل التدقيق إن كانت لديك صلاحية',
        },
        purpose: {
          en: 'Confirm the account is removed from the directory and verify the audit trail.',
          ar: 'التأكد من إزالة الحساب من الدليل ومراجعة سجل التدقيق.',
        },
        body: {
          en: 'After successful deletion, `/users` refreshes automatically — verify the account no longer appears in **User Directory**. If your role can open Audit, review the recorded deletion entry in `/audit-log`.',
          ar: 'بعد نجاح الحذف تتحدث قائمة `/users` تلقائيًا — تحقق من عدم ظهور الحساب في **User Directory**. وإذا كانت لديك صلاحية سجل التدقيق، راجع القيد المسجّل في `/audit-log`.',
        },
        route: '/audit-log',
        routeLabel: {
          en: 'Open Audit Log',
          ar: 'افتح سجل التدقيق',
        },
      },
    ],
  },
];

export interface WalkthroughAccessInput {
  pathname: string;
  seat: AssistantSeat;
  canOpenUsers: boolean;
  canManageUsers: boolean;
}

/**
 * Deterministic, permission-aware walkthrough selector.
 * Delete invited account walkthrough is visible only to ADMINISTRATOR callers (effective server policy: PermissionsGuard admin bypass returns true; non-admin with USERS_MANAGE is denied).
 */
export function getAvailableWalkthroughs({
  pathname,
  seat,
  canOpenUsers,
  canManageUsers,
}: WalkthroughAccessInput): readonly WalkthroughDefinition[] {
  if (seat !== 'admin' || !canOpenUsers) return [];
  if (!pathname.startsWith('/users')) return [];
  return USERS_WALKTHROUGHS.filter((wt) => !wt.requiresMutation || canManageUsers);
}

export function getWalkthroughById(id: WalkthroughId | null): WalkthroughDefinition | null {
  if (!id) return null;
  return USERS_WALKTHROUGHS.find((wt) => wt.id === id) ?? null;
}
