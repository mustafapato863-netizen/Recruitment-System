import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Bell,
  Eye,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  User,
} from 'lucide-react';
import type {
  ChangePasswordInput,
  UpdateUserPreferencesInput,
  UserPreferences,
  UserProfile,
} from '@recruitflow/contracts';
import { getApi, patchApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { changeOwnPassword } from '../../auth/passwordApi';
import { evaluateStrongPassword } from '../../auth/passwordPolicy';
import { PasswordStrengthMeter } from '../../components/auth/PasswordStrengthMeter';
import { useToast } from '../../components/ui/ToastContext';
import {
  ButtonV2,
  EmptyStateV2,
  InputV2,
  SelectV2,
  SkeletonV2,
  StatusChip,
  TabPanelV2,
  TabsV2,
  WorkspaceHeaderV2,
  type TabV2Item,
} from '../../components/v2';
import { useTheme } from '../../theme/ThemeContext';
import { useCachedResource } from '../api/useCachedResource';
import { getInitials } from '../userIdentity';
import '../styles/v2-layout.css';
import './profile-v2.css';

type TabKey = 'profile' | 'preferences' | 'security' | 'notifications' | 'accessibility';

interface ProfileSettingsPayload {
  profile: UserProfile;
  preferences: UserPreferences;
}

const preferenceLabels: Array<{
  key: keyof Pick<
    UserPreferences,
    | 'inAppNotifications'
    | 'emailNotifications'
    | 'interviewReminders'
    | 'approvalReminders'
    | 'taskReminders'
  >;
  label: string;
  description: string;
}> = [
  { key: 'inAppNotifications', label: 'In-app notifications', description: 'Show operational updates in the notification center.' },
  { key: 'emailNotifications', label: 'Email notifications', description: 'Receive important workflow updates by email.' },
  { key: 'interviewReminders', label: 'Interview reminders', description: 'Remind me about upcoming interviews and missing feedback.' },
  { key: 'approvalReminders', label: 'Approval reminders', description: 'Highlight decisions that are approaching their SLA.' },
  { key: 'taskReminders', label: 'Task reminders', description: 'Keep assigned work visible when it is due.' },
];

function initialsFor(displayName: string) {
  const value = getInitials(displayName);
  return value === '?' ? 'U' : value;
}

function formatLastLogin(value: string | null) {
  if (!value) return 'Not available';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function ProfilePage() {
  const { user, refreshUser, logout } = useAuth();
  const { setReducedMotion, hasPersistedMotionPreference } = useTheme();
  const { show } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab') as TabKey | null;
  const [activeTab, setActiveTab] = useState<TabKey>(tabParam || 'security');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (tabParam && ['profile', 'preferences', 'security', 'notifications', 'accessibility'].includes(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);

  const handleTabChange = (key: TabKey) => {
    setActiveTab(key);
    setSearchParams({ tab: key }, { replace: true });
  };

  const settingsRes = useCachedResource<ProfileSettingsPayload>({
    key: 'me:profile-settings',
    attempt,
    userId: user?.id ?? null,
    fetcher: async () => {
      const [profileResponse, preferencesResponse] = await Promise.all([
        getApi<UserProfile>('/me/profile'),
        getApi<UserPreferences>('/me/preferences'),
      ]);
      return { profile: profileResponse, preferences: preferencesResponse };
    },
  });

  const [displayName, setDisplayName] = useState('');
  const [preferencesDraft, setPreferencesDraft] = useState<UserPreferences | null>(null);
  const [password, setPassword] = useState<ChangePasswordInput & { confirmPassword: string }>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const profile = settingsRes.kind === 'ready' ? settingsRes.data.profile : null;
  const preferences = preferencesDraft ?? (settingsRes.kind === 'ready' ? settingsRes.data.preferences : null);

  useEffect(() => {
    if (settingsRes.kind !== 'ready') return;
    setDisplayName(settingsRes.data.profile.displayName);
    setPreferencesDraft(settingsRes.data.preferences);
    if (!hasPersistedMotionPreference) {
      setReducedMotion(settingsRes.data.preferences.reducedMotion);
    }
  }, [settingsRes, hasPersistedMotionPreference, setReducedMotion]);

  const activeUser = profile ?? user;
  const roleLabel = useMemo(
    () => activeUser?.roles.map((role) => role.name).join(', ') || 'Workspace member',
    [activeUser],
  );

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!preferences) return;
    setSavingProfile(true);
    setError(null);
    try {
      const updated = await patchApi<UserProfile>('/me/profile', { displayName });
      settingsRes.setData({ profile: updated, preferences });
      setDisplayName(updated.displayName);
      await refreshUser();
      show({ tone: 'success', title: 'Profile updated', message: 'Your display name is now visible across RecruitFlow.' });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save your profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const savePreferences = async (event: FormEvent) => {
    event.preventDefault();
    if (!preferences || !profile) return;
    setSavingPreferences(true);
    setError(null);
    const payload: UpdateUserPreferencesInput = {
      theme: 'light',
      timezone: preferences.timezone,
      dateFormat: preferences.dateFormat,
      timeFormat: preferences.timeFormat,
      reducedMotion: preferences.reducedMotion,
      inAppNotifications: preferences.inAppNotifications,
      emailNotifications: preferences.emailNotifications,
      interviewReminders: preferences.interviewReminders,
      approvalReminders: preferences.approvalReminders,
      taskReminders: preferences.taskReminders,
    };
    try {
      const updated = await patchApi<UserPreferences>('/me/preferences', payload);
      setPreferencesDraft(updated);
      settingsRes.setData({ profile, preferences: updated });
      setReducedMotion(updated.reducedMotion);
      show({ tone: 'success', title: 'Preferences saved', message: 'Your workspace preferences have been updated.' });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save your preferences.');
    } finally {
      setSavingPreferences(false);
    }
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError(null);
    if (password.newPassword !== password.confirmPassword) {
      setPasswordError('New password and confirmation must match.');
      return;
    }
    const evaluation = evaluateStrongPassword(password.newPassword, activeUser?.email);
    if (!evaluation.valid) {
      setPasswordError(`Your new password must meet every requirement: ${evaluation.unmetLabels.join('; ')}.`);
      return;
    }

    setChangingPassword(true);
    try {
      await changeOwnPassword({
        currentPassword: password.currentPassword,
        newPassword: password.newPassword,
      });
      show({ tone: 'success', title: 'Password updated', message: 'Sign in again with your new password.' });
      setPassword({ currentPassword: '', newPassword: '', confirmPassword: '' });
      await logout();
      navigate('/login', { replace: true });
    } catch (err: unknown) {
      setPasswordError(err instanceof Error ? err.message : 'Unable to update your password.');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleSignOutDevice = async () => {
    setSigningOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  const updatePreference = <K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) => {
    setPreferencesDraft((current) => {
      const base = current ?? preferences;
      return base ? { ...base, [key]: value } : null;
    });
  };

  if (settingsRes.kind === 'loading') {
    return (
      <div className="rf2-jobs rf2-prof">
        <WorkspaceHeaderV2 variant="hero" eyebrow="Saudi German Health · Account settings" title="Account & System Settings" icon={<User />} description="Checking your account and saved preferences." />
        <SkeletonV2 lines={6} label="Loading settings…" />
      </div>
    );
  }

  if (settingsRes.kind === 'error' || !profile || !preferences) {
    const loadMessage = settingsRes.kind === 'error' && settingsRes.error instanceof Error
      ? settingsRes.error.message
      : 'Unable to load your profile settings.';
    return (
      <div className="rf2-jobs rf2-prof">
        <WorkspaceHeaderV2 variant="hero" eyebrow="Saudi German Health · Account settings" title="Account & System Settings" icon={<User />} />
        <div role="alert">
          <EmptyStateV2
            title="Profile settings unavailable"
            body={loadMessage}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Retry</ButtonV2>}
          />
        </div>
      </div>
    );
  }

  const tabItems: TabV2Item[] = [
    { key: 'profile', label: 'Profile & Identity', icon: <User />, controls: 'prof-panel-profile' },
    { key: 'preferences', label: 'Preferences', icon: <SlidersHorizontal />, controls: 'prof-panel-preferences' },
    { key: 'security', label: 'Security & Sessions', icon: <ShieldCheck />, controls: 'prof-panel-security' },
    { key: 'notifications', label: 'Notifications', icon: <Bell />, controls: 'prof-panel-notifications' },
    { key: 'accessibility', label: 'Accessibility', icon: <Eye />, controls: 'prof-panel-accessibility' },
  ];

  return (
    <div className="rf2-jobs rf2-prof">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Account settings"
        title="Account & System Settings"
        icon={<User />}
        description="Manage your workspace identity, regional format, password, notifications, and motion settings."
      >
        <TabsV2
          workspace
          ariaLabel="Account settings sections"
          items={tabItems}
          activeKey={activeTab}
          onChange={(key) => handleTabChange(key as TabKey)}
        />
      </WorkspaceHeaderV2>

      {error ? (
        <p className="rf2-form-error" role="alert">
          {error}{' '}
          <ButtonV2 kind="tertiary" size="sm" onClick={() => setError(null)}>Dismiss</ButtonV2>
        </p>
      ) : null}

      <TabPanelV2 id="prof-panel-profile" labelledBy="rf2-tab-profile" hidden={activeTab !== 'profile'}>
        <div className="rf2-prof__stack">
          <section className="rf2-prof__card" aria-labelledby="profile-identity-title">
            <div className="rf2-prof__identity">
              <div className="rf2-prof__person">
                <span className="rf2-prof__avatar" aria-hidden="true">{initialsFor(profile.displayName)}</span>
                <div style={{ minWidth: 0 }}>
                  <StatusChip tone="info" label="Saudi German Health Member" />
                  <h2 id="profile-identity-title" className="rf2-prof__card-title" style={{ marginTop: 6 }}>
                    {profile.displayName}
                  </h2>
                  <p className="rf2-prof__card-sub">{profile.email} · {roleLabel}</p>
                </div>
              </div>
              <div className="rf2-prof__meta-grid">
                <div className="rf2-prof__meta-box">
                  <span className="rf2-prof__meta-label">Organization</span>
                  <strong className="rf2-prof__meta-val">{profile.organizationName}</strong>
                </div>
                <div className="rf2-prof__meta-box">
                  <span className="rf2-prof__meta-label">Last sign in</span>
                  <strong className="rf2-prof__meta-val">{formatLastLogin(profile.lastLoginAt)}</strong>
                </div>
              </div>
            </div>
          </section>

          <form onSubmit={(event) => void saveProfile(event)} className="rf2-prof__card">
            <div>
              <h2 className="rf2-prof__card-title">Personal details</h2>
              <p className="rf2-prof__card-sub">Update your public display name shown across the workspace.</p>
            </div>
            <div className="rf2-prof__fields rf2-prof__fields--2">
              <InputV2
                id="profile-display-name"
                label="Display name"
                required
                minLength={2}
                maxLength={160}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <InputV2
                id="profile-email"
                label="Email address"
                hint="Managed by your organization administrator."
                value={profile.email}
                readOnly
              />
              <InputV2 id="profile-organization" label="Organization" value={profile.organizationName} readOnly />
              <InputV2 id="profile-role" label="Workspace role" value={roleLabel} readOnly />
            </div>
            <div className="rf2-prof__actions">
              <ButtonV2 type="submit" loading={savingProfile}>Save personal details</ButtonV2>
            </div>
          </form>
        </div>
      </TabPanelV2>

      <TabPanelV2 id="prof-panel-preferences" labelledBy="rf2-tab-preferences" hidden={activeTab !== 'preferences'}>
        <form onSubmit={(event) => void savePreferences(event)} className="rf2-prof__card">
          <div>
            <h2 className="rf2-prof__card-title">Locale &amp; Display Preferences</h2>
            <p className="rf2-prof__card-sub">Configure formatting and timezone across your account.</p>
          </div>
          <div className="rf2-prof__fields rf2-prof__fields--2">
            <InputV2
              id="preference-timezone"
              label="Timezone"
              hint="Used for interviews and notifications."
              value={preferences.timezone}
              onChange={(event) => updatePreference('timezone', event.target.value)}
            />
            <SelectV2
              id="preference-date-format"
              label="Date format"
              value={preferences.dateFormat}
              onChange={(event) => updatePreference('dateFormat', event.target.value)}
            >
              <option value="MMM d, yyyy">Jan 8, 2026</option>
              <option value="dd/MM/yyyy">08/01/2026</option>
              <option value="yyyy-MM-dd">2026-01-08</option>
            </SelectV2>
            <SelectV2
              id="preference-time-format"
              label="Time format"
              value={preferences.timeFormat}
              onChange={(event) => updatePreference('timeFormat', event.target.value as UserPreferences['timeFormat'])}
            >
              <option value="12h">12-hour (AM/PM)</option>
              <option value="24h">24-hour (Military)</option>
            </SelectV2>
          </div>
          <div className="rf2-prof__actions">
            <ButtonV2 type="submit" loading={savingPreferences}>Save preferences</ButtonV2>
          </div>
        </form>
      </TabPanelV2>

      <TabPanelV2 id="prof-panel-security" labelledBy="rf2-tab-security" hidden={activeTab !== 'security'}>
        <div className="rf2-prof__stack">
          <form onSubmit={(event) => void changePassword(event)} className="rf2-prof__card" noValidate>
            <div>
              <div className="rf2-prof__card-title-row">
                <KeyRound size={18} aria-hidden="true" />
                <h2 className="rf2-prof__card-title">Password &amp; Authentication</h2>
              </div>
              <p className="rf2-prof__card-sub">
                Update your account password. Changing your password signs you out on this device.
              </p>
            </div>

            <div className="rf2-prof__fields rf2-prof__narrow">
              <InputV2
                id="current-password"
                label="Current Password"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                required
                value={password.currentPassword}
                onChange={(event) => setPassword((current) => ({ ...current, currentPassword: event.target.value }))}
              />

              <div>
                <InputV2
                  id="new-password"
                  label="New Password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="••••••••"
                  required
                  minLength={10}
                  hint="At least 10 characters with upper and lower case, a number and a symbol."
                  value={password.newPassword}
                  onChange={(event) => setPassword((current) => ({ ...current, newPassword: event.target.value }))}
                />
                <div style={{ marginTop: 10 }}>
                  <PasswordStrengthMeter password={password.newPassword} email={activeUser?.email} />
                </div>
              </div>

              <InputV2
                id="confirm-password"
                label="Confirm New Password"
                type="password"
                autoComplete="new-password"
                placeholder="••••••••"
                required
                error={passwordError ?? undefined}
                value={password.confirmPassword}
                onChange={(event) => setPassword((current) => ({ ...current, confirmPassword: event.target.value }))}
              />
            </div>

            <div className="rf2-prof__actions rf2-prof__actions--start">
              <ButtonV2 type="submit" icon={<Lock />} loading={changingPassword}>
                Update Password
              </ButtonV2>
            </div>
          </form>

          <section className="rf2-prof__card" aria-labelledby="prof-session-h">
            <div className="rf2-prof__card-head">
              <div className="rf2-prof__card-title-row">
                <ShieldCheck size={18} aria-hidden="true" />
                <h2 id="prof-session-h" className="rf2-prof__card-title">Current Session</h2>
              </div>
              <StatusChip tone="success" label="This device" />
            </div>
            <p className="rf2-prof__card-sub">
              Signed-in sessions use HttpOnly session cookies scoped to your organization.
            </p>
            <div className="rf2-prof__session">
              <div className="rf2-prof__session-left">
                <span className="rf2-prof__session-icon" aria-hidden="true"><Laptop size={18} /></span>
                <div style={{ minWidth: 0 }}>
                  <strong className="rf2-jtable__name">{profile.email}</strong>
                  <p className="rf2-prof__card-sub">
                    {profile.organizationName} · Last sign in: {formatLastLogin(profile.lastLoginAt)}
                  </p>
                </div>
              </div>
              <ButtonV2 kind="secondary" size="sm" icon={<LogOut />} loading={signingOut} onClick={() => void handleSignOutDevice()}>
                Sign out of this device
              </ButtonV2>
            </div>
          </section>
        </div>
      </TabPanelV2>

      <TabPanelV2 id="prof-panel-notifications" labelledBy="rf2-tab-notifications" hidden={activeTab !== 'notifications'}>
        <form onSubmit={(event) => void savePreferences(event)} className="rf2-prof__card">
          <div>
            <div className="rf2-prof__card-title-row">
              <Bell size={18} aria-hidden="true" />
              <h2 className="rf2-prof__card-title">Notification Channels &amp; Alerts</h2>
            </div>
            <p className="rf2-prof__card-sub">
              Choose how and when you receive recruitment updates, approvals, and reminders.
            </p>
          </div>
          <div className="rf2-prof__checks">
            {preferenceLabels.map((item) => (
              <label key={item.key} className="rf2-prof__check-row">
                <input
                  type="checkbox"
                  checked={preferences[item.key]}
                  onChange={(event) => updatePreference(item.key, event.target.checked)}
                />
                <span>
                  <span className="rf2-prof__check-title">{item.label}</span>
                  <span className="rf2-prof__check-desc">{item.description}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="rf2-prof__actions">
            <ButtonV2 type="submit" loading={savingPreferences}>Save notification settings</ButtonV2>
          </div>
        </form>
      </TabPanelV2>

      <TabPanelV2 id="prof-panel-accessibility" labelledBy="rf2-tab-accessibility" hidden={activeTab !== 'accessibility'}>
        <form onSubmit={(event) => void savePreferences(event)} className="rf2-prof__card">
          <div>
            <div className="rf2-prof__card-title-row">
              <Eye size={18} aria-hidden="true" />
              <h2 className="rf2-prof__card-title">Accessibility &amp; Motion Controls</h2>
            </div>
            <p className="rf2-prof__card-sub">
              Adjust motion comfort across your workspace. Visible keyboard focus rings remain enabled by default.
            </p>
          </div>
          <div className="rf2-prof__checks">
            <label className="rf2-prof__check-row">
              <input
                type="checkbox"
                checked={preferences.reducedMotion}
                onChange={(event) => updatePreference('reducedMotion', event.target.checked)}
              />
              <span>
                <span className="rf2-prof__check-title">Reduce motion</span>
                <span className="rf2-prof__check-desc">Minimize animations, transitions, and smooth scrolling across screens.</span>
              </span>
            </label>
          </div>
          <div className="rf2-prof__actions">
            <ButtonV2 type="submit" loading={savingPreferences}>Save accessibility settings</ButtonV2>
          </div>
        </form>
      </TabPanelV2>
    </div>
  );
}

export default ProfilePage;

export { ProfilePage as ProfileV2 };
