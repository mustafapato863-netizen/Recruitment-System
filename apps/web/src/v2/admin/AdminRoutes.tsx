import { lazy, Suspense } from 'react';
import { SkeletonV2 } from '../../components/v2/PageStates';

const UsersV2 = lazy(() => import('./UsersV2').then((m) => ({ default: m.UsersV2 })));
const RolesV2 = lazy(() => import('./RolesV2').then((m) => ({ default: m.RolesV2 })));
const MasterDataV2 = lazy(() => import('./MasterDataV2').then((m) => ({ default: m.MasterDataV2 })));
const PipelineV2 = lazy(() => import('./PipelineV2').then((m) => ({ default: m.PipelineV2 })));
const TemplatesV2 = lazy(() => import('./TemplatesV2').then((m) => ({ default: m.TemplatesV2 })));
const AuditV2 = lazy(() => import('./AuditV2').then((m) => ({ default: m.AuditV2 })));
const IntegrationsV2 = lazy(() => import('./IntegrationsV2').then((m) => ({ default: m.IntegrationsV2 })));
const LicenseManagementV2 = lazy(() => import('./LicenseManagementV2').then((m) => ({ default: m.LicenseManagementV2 })));

const wrap = (node: React.ReactNode) => <Suspense fallback={<SkeletonV2 lines={6} label="Loading admin page…" />}>{node}</Suspense>;

/** v2 Admin pages. Lazy wrappers keep each route in its own chunk while preserving test exports. */
export const UsersRoute = () => wrap(<UsersV2 />);
export const RolesRoute = () => wrap(<RolesV2 />);
export const MasterDataRoute = () => wrap(<MasterDataV2 />);
export const PipelineRoute = () => wrap(<PipelineV2 />);
/** Saved email templates stay on the API for v3. This page edits WhatsApp templates only. */
export const TemplatesRoute = () => wrap(<TemplatesV2 />);
export const AuditRoute = () => wrap(<AuditV2 />);
export const IntegrationsRoute = () => wrap(<IntegrationsV2 />);
export const LicensesRoute = () => wrap(<LicenseManagementV2 />);
