import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BadgeCheck,
  Ban,
  BookOpen,
  CheckCircle2,
  Cpu,
  Crown,
  Database,
  Download,
  Eye,
  EyeOff,
  Flag,
  HardDrive,
  KeyRound,
  Lock,
  LogOut,
  Megaphone,
  PauseCircle,
  PhoneCall,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Wifi,
} from 'lucide-react';
import type {
  AdminCallingOverview,
  AdminPlatformSettings,
  AdminRealtimeOverview,
  AdminReportItem,
  AdminStorageOverview,
  AdminUserItem,
  MikoVoiceAdminStats,
  VerificationBadge,
} from '../types/index.ts';
import { adminApiRequest, getAdminToken, setAdminToken } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { formatFileSize } from '../lib/validation.ts';
import { AdminAppReleasesTab } from '../components/AdminAppReleasesTab.tsx';
import { AdminExclusivesTab } from '../components/AdminExclusivesTab.tsx';
import { AdminTranslateCodesTab } from '../components/AdminTranslateCodesTab.tsx';
import { AdminTranslationEnginesTab } from '../components/AdminTranslationEnginesTab.tsx';
import { AdminApiKeysTab } from '../components/AdminApiKeysTab.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { BrandLogo } from '../components/BrandLogo.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { VerifiedBadge } from '../components/VerifiedBadge.tsx';

interface AdminDashboardPageProps {
  onNavigate: (path: string) => void;
}

interface AdminSwitchProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  showStateText?: boolean;
}

function AdminSwitch({
  checked,
  disabled = false,
  onChange,
  ariaLabel,
  showStateText = true,
}: AdminSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none"
    >
      {showStateText && (
        <span
          className={`text-[11px] font-mono font-bold tracking-wide w-7 text-right ${
            checked ? 'text-[#00A884]' : 'text-slate-400 dark:text-slate-500'
          }`}
        >
          {checked ? 'ON' : 'OFF'}
        </span>
      )}
      <span
        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
          checked ? 'bg-[#00A884]' : 'bg-slate-300 dark:bg-slate-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );
}

interface OverviewPayload {
  stats: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    bannedUsers: number;
    totalPremiumUsers: number;
    quotaReachedUsersCount: number;
    onlineNow: number;
    totalConversations: number;
    totalEncryptedMessages: number;
    totalEncryptedAttachments: number;
    usedStorageBytes: number;
    openReports: number;
    uploadErrorCount: number;
    verifiedGreenCount?: number;
    verifiedGoldCount?: number;
    trustedWeekUsersCount?: number;
    totalReactions?: number;
    infraFreeBytes: number;
    maxSupportableFileBytes: number;
    storageProvider: 'cloudsql-postgres' | 'local-disk' | 'supabase-hybrid';
    providerNotice: string;
  };
  activitySeries: { day: string; count: number }[];
  registrationSeries: { day: string; count: number }[];
  platformSettings: AdminPlatformSettings;
  mikoVoiceStats?: MikoVoiceAdminStats;
}

const DEFAULT_SETTINGS_FORM: AdminPlatformSettings = {
  registrationEnabled: true,
  messagingEnabled: true,
  attachmentsEnabled: true,
  imageUploadsEnabled: true,
  documentUploadsEnabled: true,
  premiumStorageEnabled: true,
  premiumPrivilegesEnabled: true,
  readReceiptsEnabled: true,
  typingIndicatorsEnabled: true,
  onlineStatusEnabled: true,
  lastSeenEnabled: true,
  profilePhotoUploadsEnabled: true,
  userSearchEnabled: true,
  inviteLinksEnabled: true,
  messageEditingEnabled: true,
  messageDeletionEnabled: true,
  deleteForEveryoneEnabled: true,
  userReportsEnabled: true,
  userBlockingEnabled: true,
  maintenanceMode: false,
  pwaInstallEnabled: true,
  p2pBuddyEnabled: true,
  mikoVoiceEnabled: true,
  mikoVoiceDailyMinutes: 10,
  mikoVoiceMaxCallMinutes: 10,
  mikoVoiceSilenceSeconds: 30,
  mikoVoicePitchEn: 1.06,
  mikoVoicePitchOther: 1.06,
  voiceCallsEnabled: true,
  turnRelayEnabled: true,
  turnWarn80Enabled: true,
  turnWarn90Enabled: true,
  turnAutoDisabledByQuota: false,
  turnQuotaGb: 20,
  turnSafetyBufferGb: 1,
  turnLastUsageGb: null,
  turnLastCycleResetAt: null,
  turnLastCheckedAt: null,
  meteredRealtimeEnabled: true,
  realtimeForceWebsocket: false,
  meterRtWarn80Enabled: true,
  meterRtWarn90Enabled: true,
  meterRtAutoDisabledByQuota: false,
  meterRtQuotaMsgs: 100000,
  meterRtBufferMsgs: 5000,
  meterRtLastUsageMsgs: null,
  meterRtLastPeriodStart: null,
  meterRtLastPeriodEnd: null,
  meterRtLastCycleResetAt: null,
  meterRtLastCheckedAt: null,
  freeStorageQuotaMb: 900,
  freeMaxFileSizeMb: 10,
  premiumMaxFileSizeMb: 5120,
  maxAvatarSizeMb: 2,
  platformStorageCapMb: 0,
  maintenanceBanner: '',
};

type BooleanSettingKey = {
  [K in keyof AdminPlatformSettings]: AdminPlatformSettings[K] extends boolean ? K : never;
}[keyof AdminPlatformSettings];

interface ToggleGroupItem {
  key: BooleanSettingKey;
  label: string;
  hint: string;
}

const SETTINGS_TOGGLE_GROUPS: { title: string; subtitle: string; items: ToggleGroupItem[] }[] = [
  {
    title: 'Access & Discovery',
    subtitle: 'Control new account creation, public directory lookup, invite links, and avatars.',
    items: [
      {
        key: 'registrationEnabled',
        label: 'User Registration',
        hint: 'Allow new users to create accounts on /register.',
      },
      {
        key: 'userSearchEnabled',
        label: 'User Search Directory',
        hint: 'Allow authenticated users to search public accounts by @username or User ID.',
      },
      {
        key: 'inviteLinksEnabled',
        label: 'Private Invite Links',
        hint: 'Allow users to open and connect via private /invite/token links.',
      },
      {
        key: 'profilePhotoUploadsEnabled',
        label: 'Profile Photo Uploads',
        hint: 'Allow users to upload or update profile avatars.',
      },
    ],
  },
  {
    title: 'Messaging & Media',
    subtitle: 'Manage encrypted messaging, attachments, and message lifecycle permissions.',
    items: [
      {
        key: 'messagingEnabled',
        label: 'Encrypted Messaging',
        hint: 'Allow starting chats and sending new E2EE messages.',
      },
      {
        key: 'voiceCallsEnabled',
        label: 'One-to-One Voice Calling',
        hint: 'Allow users to place and receive 1-to-1 WebRTC audio voice calls.',
      },
      {
        key: 'turnRelayEnabled',
        label: 'Metered TURN Relay',
        hint: 'Use Metered TURN relay servers alongside STUN. When OFF, direct WebRTC STUN calls continue working.',
      },
      {
        key: 'meteredRealtimeEnabled',
        label: 'Metered Realtime Messaging',
        hint: 'Optional secondary real-time E2EE channel via Metered Realtime alongside built-in WebSocket.',
      },
      {
        key: 'realtimeForceWebsocket',
        label: 'Force Default WebSocket',
        hint: 'Switch all clients immediately to built-in WebSocket without touching Metered quota.',
      },
      {
        key: 'attachmentsEnabled',
        label: 'File Attachments (Master Switch)',
        hint: 'Allow uploading encrypted images and documents in chats.',
      },
      {
        key: 'imageUploadsEnabled',
        label: 'Image Uploads',
        hint: 'Allow sending encrypted JPG, PNG, and WEBP images.',
      },
      {
        key: 'documentUploadsEnabled',
        label: 'Document Uploads',
        hint: 'Allow sending encrypted PDF, DOCX, TXT, CSV, MD, and RTF documents.',
      },
      {
        key: 'messageEditingEnabled',
        label: 'Message Editing',
        hint: 'Allow senders to edit their own encrypted messages.',
      },
      {
        key: 'messageDeletionEnabled',
        label: 'Message Deletion',
        hint: 'Allow users to delete messages from conversations.',
      },
      {
        key: 'deleteForEveryoneEnabled',
        label: 'Delete For Everyone',
        hint: 'Allow senders to wipe a message and its attachment for both participants.',
      },
    ],
  },
  {
    title: 'Privacy, Presence & Safety',
    subtitle: 'Configure platform-wide real-time presence signals and safety controls.',
    items: [
      {
        key: 'readReceiptsEnabled',
        label: 'Read Receipts',
        hint: 'Emit and display read receipt checkmarks when users also enable them.',
      },
      {
        key: 'typingIndicatorsEnabled',
        label: 'Typing Indicators',
        hint: 'Relay ephemeral typing status events inside active conversations.',
      },
      {
        key: 'onlineStatusEnabled',
        label: 'Online Status Presence',
        hint: 'Broadcast real-time online badges across chats and contacts.',
      },
      {
        key: 'lastSeenEnabled',
        label: 'Last Seen Timestamps',
        hint: 'Include last-seen timestamps on peer profiles.',
      },
      {
        key: 'userReportsEnabled',
        label: 'User Abuse Reports',
        hint: 'Allow users to submit moderation reports with optional decrypted evidence.',
      },
      {
        key: 'userBlockingEnabled',
        label: 'User Blocking',
        hint: 'Allow users to block and unblock other accounts.',
      },
    ],
  },
  {
    title: 'Premium, System & PWA',
    subtitle: 'Global controls for Premium Storage tiers, Progressive Web App prompts, and maintenance.',
    items: [
      {
        key: 'premiumStorageEnabled',
        label: 'Premium Storage System',
        hint: 'When OFF, new Premium grants are blocked and Premium quota removal is paused (existing files stay safe).',
      },
      {
        key: 'premiumPrivilegesEnabled',
        label: 'Premium Upload Privileges',
        hint: 'When OFF, Premium users fall back to Free upload limits without deleting any existing files.',
      },
      {
        key: 'pwaInstallEnabled',
        label: 'PWA Install Prompts',
        hint: 'Show Install App controls and guides on supported browsers.',
      },
      {
        key: 'p2pBuddyEnabled',
        label: 'P2P Buddy – Miko (Beta)',
        hint: 'Enable the interactive 3D animated Miko companion and Groq AI chat inside p2p chats for users.',
      },
      {
        key: 'mikoVoiceEnabled',
        label: 'Miko voice calls',
        hint: 'Allow users to place live AI voice calls with Miko inside the Miko chat.',
      },
      {
        key: 'maintenanceMode',
        label: 'Maintenance Mode',
        hint: 'Temporarily pause public messaging/uploads while keeping /khuljasimsim accessible.',
      },
    ],
  },
];

type AdminTab =
  | 'overview'
  | 'users'
  | 'storage'
  | 'calling'
  | 'realtime'
  | 'exclusives'
  | 'translate'
  | 'engines'
  | 'apikeys'
  | 'releases'
  | 'reports'
  | 'settings';

export function AdminDashboardPage({ onNavigate }: AdminDashboardPageProps) {
  const { showToast } = useToast();

  // Admin auth state (strictly verified by backend; never bypassed by URL alone)
  const [authChecking, setAuthChecking] = useState(true);
  const [adminConfigured, setAdminConfigured] = useState<boolean>(true);
  const [authenticatedAdmin, setAuthenticatedAdmin] = useState<{
    email: string;
    role: string;
  } | null>(null);

  // Login / First-run setup form
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Dashboard state
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [storageData, setStorageData] = useState<AdminStorageOverview | null>(null);
  const [callingData, setCallingData] = useState<AdminCallingOverview | null>(null);
  const [refreshingCalling, setRefreshingCalling] = useState(false);
  const [realtimeData, setRealtimeData] = useState<AdminRealtimeOverview | null>(null);
  const [refreshingRealtime, setRefreshingRealtime] = useState(false);
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [storageSearch, setStorageSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedUser, setSelectedUser] = useState<AdminUserItem | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingPremiumId, setTogglingPremiumId] = useState<string | null>(null);
  const [updatingBadgeId, setUpdatingBadgeId] = useState<string | null>(null);
  const [updatingMikoQuotaId, setUpdatingMikoQuotaId] = useState<string | null>(null);
  const [customMikoQuotaInput, setCustomMikoQuotaInput] = useState<string>('');
  const [userSegment, setUserSegment] = useState<
    'all' | 'active' | 'premium' | 'green' | 'gold' | 'trusted' | 'restricted'
  >('all');
  const [quickBanner, setQuickBanner] = useState('');
  const [savingQuickBanner, setSavingQuickBanner] = useState(false);

  const [settingsForm, setSettingsForm] = useState<AdminPlatformSettings>(DEFAULT_SETTINGS_FORM);

  const [confirmAction, setConfirmAction] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => void;
  }>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    onConfirm: () => {},
  });

  const checkBackendAdminAuth = useCallback(async () => {
    setAuthChecking(true);
    try {
      const status = await adminApiRequest<{ configured: boolean; envConfigured: boolean }>(
        '/khuljasimsim/auth-status'
      );
      setAdminConfigured(status.configured);

      try {
        const verified = await adminApiRequest<{
          authenticated: boolean;
          token?: string;
          admin: { email: string; role: string };
        }>('/khuljasimsim/verify');
        if (verified.authenticated) {
          if (verified.token) {
            setAdminToken(verified.token);
          }
          setAuthenticatedAdmin(verified.admin);
        } else {
          setAdminToken(null);
          setAuthenticatedAdmin(null);
        }
      } catch {
        setAdminToken(null);
        setAuthenticatedAdmin(null);
      }
    } catch {
      setAuthenticatedAdmin(null);
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    checkBackendAdminAuth();
  }, [checkBackendAdminAuth]);

  const loadAll = useCallback(async () => {
    if (!authenticatedAdmin || !getAdminToken()) return;
    setLoadingData(true);
    try {
      const [ov, usr, sto, cal, rt, rep] = await Promise.all([
        adminApiRequest<OverviewPayload>('/khuljasimsim/overview'),
        adminApiRequest<{ users: AdminUserItem[] }>(
          `/khuljasimsim/users?q=${encodeURIComponent(userSearch)}&status=${encodeURIComponent(statusFilter)}`
        ),
        adminApiRequest<AdminStorageOverview>('/khuljasimsim/storage'),
        adminApiRequest<AdminCallingOverview>('/khuljasimsim/calling'),
        adminApiRequest<AdminRealtimeOverview>('/khuljasimsim/realtime'),
        adminApiRequest<{ reports: AdminReportItem[] }>('/khuljasimsim/reports'),
      ]);
      setOverview(ov);
      setSettingsForm(ov.platformSettings);
      setQuickBanner(ov.platformSettings.maintenanceBanner || '');
      setUsers(usr.users);
      setStorageData(sto);
      setCallingData(cal);
      setRealtimeData(rt);
      setReports(rep.reports);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Admin session expired.', 'error');
      setAdminToken(null);
      setAuthenticatedAdmin(null);
    } finally {
      setLoadingData(false);
    }
  }, [authenticatedAdmin, showToast, statusFilter, userSearch]);

  useEffect(() => {
    if (authenticatedAdmin) {
      loadAll();
    }
  }, [authenticatedAdmin, loadAll]);

  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const endpoint = adminConfigured ? '/khuljasimsim/login' : '/khuljasimsim/setup';
      const res = await adminApiRequest<{
        token: string;
        admin: { email: string; role: string };
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          email: emailInput.trim(),
          passcode: passwordInput,
        }),
      });
      setAdminToken(res.token);
      setAuthenticatedAdmin(res.admin);
      setAdminConfigured(true);
      setPasswordInput('');
      showToast(
        adminConfigured ? 'Authorized administrator signed in.' : 'Administrator account initialized.',
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setAuthError(msg);
      showToast(msg, 'error');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAdminLogout = async () => {
    try {
      await adminApiRequest('/khuljasimsim/logout', { method: 'POST' });
    } catch {
      // Ignore
    } finally {
      setAdminToken(null);
      setAuthenticatedAdmin(null);
      setOverview(null);
      setUsers([]);
      setStorageData(null);
      setReports([]);
      setEmailInput('');
      setPasswordInput('');
      showToast('Signed out of administrator panel.', 'info');
    }
  };

  const handleUserStatusChange = (
    target: AdminUserItem,
    nextStatus: 'active' | 'suspended' | 'banned'
  ) => {
    setConfirmAction({
      open: true,
      title: `${nextStatus === 'active' ? 'Restore' : nextStatus === 'suspended' ? 'Suspend' : 'Ban'} @${target.username}?`,
      description:
        nextStatus === 'banned'
          ? 'Banned users are immediately blocked from signing in or sending messages.'
          : nextStatus === 'suspended'
            ? 'Suspended users cannot access chats until restored.'
            : 'Restoring sets the account back to active status.',
      confirmLabel: 'Apply Status',
      destructive: nextStatus !== 'active',
      onConfirm: async () => {
        setConfirmAction((s) => ({ ...s, open: false }));
        try {
          await adminApiRequest(`/khuljasimsim/users/${target.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus }),
          });
          showToast(`Updated @${target.username} to ${nextStatus}.`, 'success');
          loadAll();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Failed to update status.', 'error');
        }
      },
    });
  };

  const handleToggleUserPremium = async (
    userId: string,
    username: string,
    nextPremium: boolean
  ) => {
    setTogglingPremiumId(userId);
    try {
      await adminApiRequest(`/khuljasimsim/users/${userId}/premium`, {
        method: 'PATCH',
        body: JSON.stringify({ isPremium: nextPremium }),
      });
      showToast(
        nextPremium
          ? `Premium Features turned ON for @${username}.`
          : `Premium Features turned OFF for @${username} (existing files preserved).`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update Premium status.', 'error');
    } finally {
      setTogglingPremiumId(null);
    }
  };

  const handleUpdateUserBadge = async (
    userId: string,
    username: string,
    badge: VerificationBadge
  ) => {
    setUpdatingBadgeId(userId);
    try {
      await adminApiRequest(`/khuljasimsim/users/${userId}/badge`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationBadge: badge }),
      });
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, verificationBadge: badge } : u))
      );
      showToast(
        badge === 'gold'
          ? `Assigned Gold Verified tick to @${username}.`
          : badge === 'green'
            ? `Assigned Green Verified tick to @${username}.`
            : `Removed verification tick from @${username}.`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update verification tick.', 'error');
    } finally {
      setUpdatingBadgeId(null);
    }
  };

  const handleUpdateUserMikoQuota = async (
    userId: string,
    username: string,
    dailyMinutes: number | null
  ) => {
    setUpdatingMikoQuotaId(userId);
    try {
      const res = await adminApiRequest<{ ok: boolean; mikoDailyQuotaMinutes: number | null }>(
        `/khuljasimsim/users/${userId}/miko-quota`,
        {
          method: 'PATCH',
          body: JSON.stringify({ dailyMinutes }),
        }
      );
      const nextQuota = res.mikoDailyQuotaMinutes ?? null;
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, mikoDailyQuotaMinutes: nextQuota } : u))
      );
      setSelectedUser((prev) =>
        prev && prev.id === userId ? { ...prev, mikoDailyQuotaMinutes: nextQuota } : prev
      );
      setCustomMikoQuotaInput(nextQuota === null ? '' : String(nextQuota));
      showToast(
        nextQuota === null
          ? `Reset @${username} Miko call quota to global default.`
          : nextQuota === 0
            ? `Set @${username} Miko call quota to Unlimited.`
            : `Set @${username} Miko call quota to ${nextQuota} min/day.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update Miko call quota.', 'error');
    } finally {
      setUpdatingMikoQuotaId(null);
    }
  };

  const handleSaveQuickBanner = async (nextBanner: string) => {
    setSavingQuickBanner(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ maintenanceBanner: nextBanner.trim() }),
        }
      );
      setSettingsForm(res.platformSettings);
      setQuickBanner(res.platformSettings.maintenanceBanner || '');
      showToast(
        nextBanner.trim()
          ? 'Live announcement published to connected users.'
          : 'Live announcement cleared.',
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update announcement.', 'error');
    } finally {
      setSavingQuickBanner(false);
    }
  };

  const [savingQuickBuddy, setSavingQuickBuddy] = useState(false);

  const handleToggleQuickBuddy = async (nextVal: boolean) => {
    setSettingsForm((s) => ({ ...s, p2pBuddyEnabled: nextVal }));
    setSavingQuickBuddy(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ p2pBuddyEnabled: nextVal }),
        }
      );
      setSettingsForm(res.platformSettings);
      showToast(
        nextVal ? 'P2P Buddy – Miko (Beta) turned ON.' : 'P2P Buddy – Miko (Beta) turned OFF.',
        'success'
      );
      await loadAll();
    } catch (err) {
      setSettingsForm((s) => ({ ...s, p2pBuddyEnabled: !nextVal }));
      showToast(err instanceof Error ? err.message : 'Could not update P2P Buddy toggle.', 'error');
    } finally {
      setSavingQuickBuddy(false);
    }
  };

  const handleQuickPremiumSwitch = async (
    key: 'premiumStorageEnabled' | 'premiumPrivilegesEnabled',
    nextVal: boolean
  ) => {
    const updated = { ...settingsForm, [key]: nextVal };
    setSettingsForm(updated);
    setSavingSettings(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ [key]: nextVal }),
        }
      );
      setSettingsForm(res.platformSettings);
      showToast('Premium platform switch updated.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update switch.', 'error');
      await loadAll();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleQuickCallingSwitch = async (
    key: 'voiceCallsEnabled' | 'turnRelayEnabled' | 'turnWarn80Enabled' | 'turnWarn90Enabled',
    nextVal: boolean
  ) => {
    setSettingsForm((prev) => ({ ...prev, [key]: nextVal }));
    setSavingSettings(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ [key]: nextVal }),
        }
      );
      setSettingsForm(res.platformSettings);
      const labelMap = {
        voiceCallsEnabled: 'Master Voice Calling',
        turnRelayEnabled: 'Metered TURN Relay',
        turnWarn80Enabled: '80% usage alert',
        turnWarn90Enabled: '90% usage alert',
      };
      showToast(`${labelMap[key]} turned ${nextVal ? 'ON' : 'OFF'}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update calling setting.', 'error');
      await loadAll();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRefreshCallingUsage = async () => {
    setRefreshingCalling(true);
    try {
      const cal = await adminApiRequest<AdminCallingOverview>('/khuljasimsim/calling?refresh=1');
      setCallingData(cal);
      if (cal.usage.available) {
        showToast('Live Metered TURN usage refreshed.', 'success');
      } else {
        showToast(cal.usage.errorReason || 'Metered usage unavailable.', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to refresh Metered usage.', 'error');
    } finally {
      setRefreshingCalling(false);
    }
  };

  const handleQuickRealtimeSwitch = async (
    key:
      | 'meteredRealtimeEnabled'
      | 'realtimeForceWebsocket'
      | 'meterRtWarn80Enabled'
      | 'meterRtWarn90Enabled',
    nextVal: boolean
  ) => {
    setSettingsForm((prev) => ({ ...prev, [key]: nextVal }));
    setSavingSettings(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ [key]: nextVal }),
        }
      );
      setSettingsForm(res.platformSettings);
      const labelMap = {
        meteredRealtimeEnabled: 'Metered Realtime Messaging',
        realtimeForceWebsocket: 'Manual Default WebSocket Override',
        meterRtWarn80Enabled: '80% realtime usage alert',
        meterRtWarn90Enabled: '90% realtime usage alert',
      };
      showToast(`${labelMap[key]} turned ${nextVal ? 'ON' : 'OFF'}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update realtime setting.', 'error');
      await loadAll();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRefreshRealtimeUsage = async () => {
    setRefreshingRealtime(true);
    try {
      const rt = await adminApiRequest<AdminRealtimeOverview>('/khuljasimsim/realtime?refresh=1');
      setRealtimeData(rt);
      if (rt.usage.available) {
        showToast('Live Metered Realtime usage refreshed.', 'success');
      } else {
        showToast(rt.usage.errorReason || 'Metered Realtime usage unavailable.', 'info');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to refresh Metered Realtime usage.',
        'error'
      );
    } finally {
      setRefreshingRealtime(false);
    }
  };

  const handleClearStorageErrors = () => {
    setConfirmAction({
      open: true,
      title: 'Clear storage error log?',
      description: 'Removes all logged upload failure entries from the admin audit log.',
      confirmLabel: 'Clear Errors',
      destructive: true,
      onConfirm: async () => {
        setConfirmAction((s) => ({ ...s, open: false }));
        try {
          await adminApiRequest('/khuljasimsim/storage/errors', { method: 'DELETE' });
          showToast('Storage error log cleared.', 'success');
          loadAll();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not clear errors.', 'error');
        }
      },
    });
  };

  const handleReportStatus = async (
    reportId: string,
    status: 'reviewing' | 'resolved' | 'dismissed'
  ) => {
    try {
      await adminApiRequest(`/khuljasimsim/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast(`Report marked ${status}.`, 'success');
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update report.', 'error');
    }
  };

  const handleSavePlatformSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; platformSettings: AdminPlatformSettings }>(
        '/khuljasimsim/settings',
        {
          method: 'PUT',
          body: JSON.stringify(settingsForm),
        }
      );
      setSettingsForm(res.platformSettings);
      showToast('Platform settings saved and broadcast live.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save settings.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const visibleUsers = useMemo(() => {
    switch (userSegment) {
      case 'active':
        return users.filter((u) => u.accountStatus === 'active');
      case 'premium':
        return users.filter((u) => u.isPremium);
      case 'green':
        return users.filter((u) => u.verificationBadge === 'green');
      case 'gold':
        return users.filter((u) => u.verificationBadge === 'gold');
      case 'trusted':
        return users.filter((u) => u.isTrustedWeekUser);
      case 'restricted':
        return users.filter((u) => u.accountStatus !== 'active');
      default:
        return users;
    }
  }, [userSegment, users]);

  const filteredStorageUsers = useMemo(() => {
    if (!storageData) return [];
    const q = storageSearch.trim().toLowerCase();
    if (!q) return storageData.users;
    return storageData.users.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.userCode.toLowerCase().includes(q)
    );
  }, [storageData, storageSearch]);

  // ==========================================================================
  // MANDATORY BACKEND ADMIN AUTH GATE (BLOCKS DIRECT URL ACCESS WITHOUT AUTH)
  // ==========================================================================
  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-600 dark:text-slate-300 text-sm">
        Verifying administrator session...
      </div>
    );
  }

  if (!authenticatedAdmin) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-4 py-12 bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
          <div className="flex items-center justify-between">
            <BrandLogo size="sm" onClick={() => onNavigate('/')} />
            <span className="text-xs font-mono text-slate-400">Protected Console</span>
          </div>

          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-[#00A884]/15 text-[#00A884] shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-display font-bold text-slate-900 dark:text-white">
                {adminConfigured ? 'Administrator Sign In' : 'Initialize Admin Access'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {adminConfigured
                  ? 'Backend authentication is required to open the Admin Dashboard.'
                  : 'First-run setup: create your server-hashed administrator credentials.'}
              </p>
            </div>
          </div>

          {authError && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs font-medium text-red-700 dark:text-red-300">
              {authError}
            </div>
          )}

          <form onSubmit={handleAdminAuthSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Admin Email
              </label>
              <input
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                required
                autoComplete="email"
                placeholder="Enter administrator email"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Admin Passcode
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  required
                  autoComplete={adminConfigured ? 'current-password' : 'new-password'}
                  placeholder="Enter administrator passcode"
                  className="w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide passcode' : 'Show passcode'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full py-2.5 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px]"
            >
              <ShieldCheck className="w-4 h-4" />
              {authSubmitting
                ? 'Verifying...'
                : adminConfigured
                  ? 'Sign In as Administrator'
                  : 'Save Admin Credentials & Enter'}
            </button>
          </form>

          <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
            Protected by server-side cryptographic verification. E2EE messages remain inaccessible.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#111B21]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <BrandLogo size="sm" onClick={() => onNavigate('/')} />
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Admin Console
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline text-xs font-mono text-slate-500 dark:text-slate-400">
              {authenticatedAdmin.email}
            </span>
            <button
              type="button"
              onClick={handleAdminLogout}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1.5 min-h-[38px]"
            >
              <LogOut className="w-3.5 h-3.5" />
              Admin Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
              <Shield className="w-6 h-6 text-[#00A884]" />
              Admin Dashboard
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[#00A884]" />
              Zero-Knowledge Isolation: Encrypted messages and files remain unreadable to administrators.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-x-auto">
            {(
              [
                { id: 'overview', label: 'Overview', icon: Activity },
                { id: 'users', label: 'Users', icon: Users },
                { id: 'storage', label: 'Premium Storage', icon: HardDrive },
                { id: 'calling', label: 'Calling Settings', icon: PhoneCall },
                { id: 'realtime', label: 'Realtime Messaging', icon: Wifi },
                { id: 'exclusives', label: 'P2P Exclusives', icon: Sparkles },
                { id: 'translate', label: 'AI Translate Codes', icon: BookOpen },
                { id: 'engines', label: 'Translation Engines', icon: Cpu },
                { id: 'apikeys', label: 'API Keys & Secrets', icon: KeyRound },
                { id: 'releases', label: 'App Releases', icon: Download },
                { id: 'reports', label: 'Reports', icon: Flag },
                { id: 'settings', label: 'Platform Settings', icon: Settings },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    tab === item.id
                      ? 'bg-white dark:bg-[#00A884] text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {tab === 'exclusives' && <AdminExclusivesTab />}
        {tab === 'translate' && <AdminTranslateCodesTab />}
        {tab === 'engines' && <AdminTranslationEnginesTab onSwitchToApiKeys={() => setTab('apikeys')} />}
        {tab === 'apikeys' && <AdminApiKeysTab />}
        {tab === 'releases' && <AdminAppReleasesTab />}

        {loadingData && !overview ? (
          <div className="p-8 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm text-slate-500">
            Loading platform statistics...
          </div>
        ) : null}

        {/* OVERVIEW TAB */}
        {tab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {[
                { label: 'Total Registered Users', value: overview.stats.totalUsers },
                { label: 'Active Users', value: overview.stats.activeUsers },
                { label: 'Online Right Now', value: overview.stats.onlineNow },
                { label: 'Open Reports', value: overview.stats.openReports },
                { label: '1-to-1 Conversations', value: overview.stats.totalConversations },
                { label: 'E2EE Messages Stored', value: overview.stats.totalEncryptedMessages },
                {
                  label: 'Encrypted Storage Used',
                  value: formatFileSize(overview.stats.usedStorageBytes),
                },
                {
                  label: 'Premium / Quota-Full',
                  value: `${overview.stats.totalPremiumUsers} / ${overview.stats.quotaReachedUsersCount}`,
                },
                { label: 'Green Verified Ticks', value: overview.stats.verifiedGreenCount ?? 0 },
                { label: 'Gold Verified Ticks', value: overview.stats.verifiedGoldCount ?? 0 },
                { label: '1w+ Trusted Members', value: overview.stats.trustedWeekUsersCount ?? 0 },
                { label: 'Emoji Reactions', value: overview.stats.totalReactions ?? 0 },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1"
                >
                  <p className="text-xs text-slate-500 dark:text-slate-400">{stat.label}</p>
                  <p className="text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {stat.value}
                  </p>
                </div>
              ))}
            </div>

            {/* Quick Live Platform Announcement */}
            <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-[#00A884] shrink-0" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Quick Live Platform Announcement
                  </h2>
                </div>
                {settingsForm.maintenanceBanner?.trim() && (
                  <span className="text-[11px] font-mono font-semibold text-[#00A884]">
                    LIVE BANNER ACTIVE
                  </span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  maxLength={300}
                  value={quickBanner}
                  onChange={(e) => setQuickBanner(e.target.value)}
                  placeholder="Broadcast a short announcement banner to all online users..."
                  className="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={savingQuickBanner}
                    onClick={() => handleSaveQuickBanner(quickBanner)}
                    className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold min-h-[38px]"
                  >
                    {savingQuickBanner ? 'Updating...' : 'Publish Notice'}
                  </button>
                  {(quickBanner.trim() || settingsForm.maintenanceBanner?.trim()) && (
                    <button
                      type="button"
                      disabled={savingQuickBanner}
                      onClick={() => handleSaveQuickBanner('')}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 min-h-[38px]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <Database className="w-5 h-5 text-[#00A884] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white">
                    Infrastructure Capacity: {formatFileSize(overview.stats.infraFreeBytes)} Free Disk · Max File Supported: {formatFileSize(overview.stats.maxSupportableFileBytes)}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {overview.stats.providerNotice}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTab('storage')}
                className="px-3.5 py-2 rounded-xl bg-[#00A884]/15 text-[#00A884] hover:bg-[#00A884]/25 text-xs font-semibold shrink-0"
              >
                Manage Premium Storage
              </button>
            </div>

            {/* P2P Buddy Beta Global Switch */}
            <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/buddy/avatar.jpg"
                  alt="Miko"
                  className="w-11 h-11 object-cover shrink-0 rounded-xl bg-slate-50 dark:bg-[#202C33]"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    P2P Buddy – Miko
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Beta feature · Live 3D companion &amp; AI chat inside p2p chats
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {settingsForm.p2pBuddyEnabled ? 'ON' : 'OFF'}
                </span>
                <AdminSwitch
                  checked={Boolean(settingsForm.p2pBuddyEnabled)}
                  disabled={savingQuickBuddy}
                  ariaLabel="Toggle P2P Buddy Miko Beta"
                  onChange={handleToggleQuickBuddy}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Daily Encrypted Message Volume (Metadata Count)
                </h2>
                {overview.activitySeries.length === 0 ? (
                  <p className="text-xs text-slate-500">No message activity recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {overview.activitySeries.map((d) => (
                      <div key={d.day} className="flex items-center gap-3 text-xs">
                        <span className="font-mono text-slate-500 w-24 shrink-0">{d.day}</span>
                        <div className="flex-1 h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-[#00A884] rounded-full"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(
                                  6,
                                  (d.count /
                                    Math.max(1, ...overview.activitySeries.map((x) => x.count))) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="font-mono font-semibold w-10 text-right">{d.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  New User Registrations
                </h2>
                {overview.registrationSeries.length === 0 ? (
                  <p className="text-xs text-slate-500">No registrations recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {overview.registrationSeries.map((d) => (
                      <div key={d.day} className="flex items-center gap-3 text-xs">
                        <span className="font-mono text-slate-500 w-24 shrink-0">{d.day}</span>
                        <div className="flex-1 h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-600 rounded-full"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(
                                  8,
                                  (d.count /
                                    Math.max(
                                      1,
                                      ...overview.registrationSeries.map((x) => x.count)
                                    )) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="font-mono font-semibold w-10 text-right">{d.count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* USERS TAB */}
        {tab === 'users' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search users by @username, display name, or User ID..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="banned">Banned</option>
              </select>
            </div>

            {/* Segment quick filters */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: `All (${users.length})` },
                  { id: 'active', label: 'Active' },
                  { id: 'premium', label: 'Premium ON' },
                  { id: 'green', label: 'Green Tick' },
                  { id: 'gold', label: 'Gold Tick' },
                  { id: 'trusted', label: '1w+ Trusted' },
                  { id: 'restricted', label: 'Suspended / Banned' },
                ] as const
              ).map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setUserSegment(seg.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    userSegment === seg.id
                      ? 'bg-[#00A884] border-[#00A884] text-white'
                      : 'bg-white dark:bg-[#111B21] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {seg.label}
                </button>
              ))}
            </div>

            {selectedUser && (
              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-[#00A884]/40 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    Account Profile: {selectedUser.displayName} (@{selectedUser.username})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSelectedUser(null)}
                    className="text-xs text-slate-400 hover:text-slate-700"
                  >
                    Close
                  </button>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">Bio: {selectedUser.bio}</p>
                <p className="text-xs font-mono text-slate-500">
                  ID: {selectedUser.userCode} · Storage: {formatFileSize(selectedUser.usedStorageBytes ?? 0)} ({selectedUser.fileCount ?? 0} files) · Joined:{' '}
                  {new Date(selectedUser.createdAt).toLocaleString()}
                </p>
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <PhoneCall className="w-3.5 h-3.5 text-[#00A884]" />
                      Miko Voice Call Daily Quota
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Current:{' '}
                      {selectedUser.mikoDailyQuotaMinutes === null || selectedUser.mikoDailyQuotaMinutes === undefined
                        ? `Global default (${settingsForm.mikoVoiceDailyMinutes === 0 ? 'Unlimited' : `${settingsForm.mikoVoiceDailyMinutes} min/day`})`
                        : selectedUser.mikoDailyQuotaMinutes === 0
                          ? 'Custom: Unlimited'
                          : `Custom: ${selectedUser.mikoDailyQuotaMinutes} min/day`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={updatingMikoQuotaId === selectedUser.id}
                      onClick={() => handleUpdateUserMikoQuota(selectedUser.id, selectedUser.username, null)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      Default ({settingsForm.mikoVoiceDailyMinutes === 0 ? '∞' : `${settingsForm.mikoVoiceDailyMinutes}m`})
                    </button>
                    {[20, 30, 60].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        disabled={updatingMikoQuotaId === selectedUser.id}
                        onClick={() => handleUpdateUserMikoQuota(selectedUser.id, selectedUser.username, mins)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border disabled:opacity-50 ${
                          selectedUser.mikoDailyQuotaMinutes === mins
                            ? 'bg-[#00A884] border-[#00A884] text-white'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {mins}m
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={updatingMikoQuotaId === selectedUser.id}
                      onClick={() => handleUpdateUserMikoQuota(selectedUser.id, selectedUser.username, 0)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border disabled:opacity-50 ${
                        selectedUser.mikoDailyQuotaMinutes === 0
                          ? 'bg-[#00A884] border-[#00A884] text-white'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      Unlimited
                    </button>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = customMikoQuotaInput.trim();
                        if (!trimmed) {
                          void handleUpdateUserMikoQuota(selectedUser.id, selectedUser.username, null);
                          return;
                        }
                        const n = Number(trimmed);
                        if (!Number.isFinite(n) || n < 0 || n > 600) {
                          showToast('Enter a quota between 0 (unlimited) and 600 minutes.', 'error');
                          return;
                        }
                        void handleUpdateUserMikoQuota(selectedUser.id, selectedUser.username, Math.floor(n));
                      }}
                      className="inline-flex items-center gap-1"
                    >
                      <input
                        type="number"
                        min={0}
                        max={600}
                        placeholder="0–600"
                        value={customMikoQuotaInput}
                        onChange={(e) => setCustomMikoQuotaInput(e.target.value)}
                        className="w-20 px-2 py-1 rounded-lg bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-mono"
                      />
                      <button
                        type="submit"
                        disabled={updatingMikoQuotaId === selectedUser.id}
                        className="px-2.5 py-1 rounded-lg bg-[#00A884] text-white text-[11px] font-semibold hover:bg-[#008f70] disabled:opacity-50"
                      >
                        Apply
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">User</th>
                    <th className="py-3 px-4 font-semibold">User ID</th>
                    <th className="py-3 px-4 font-semibold">Verification Tick</th>
                    <th className="py-3 px-4 font-semibold">Premium Features</th>
                    <th className="py-3 px-4 font-semibold">Miko Quota</th>
                    <th className="py-3 px-4 font-semibold text-right">Storage</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Msgs</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleUsers.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 px-4 text-center text-slate-500">
                        No users match the selected filter.
                      </td>
                    </tr>
                  ) : (
                    visibleUsers.map((u) => {
                      const currentBadge: VerificationBadge = u.verificationBadge || 'none';
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <Avatar src={u.avatarUrl} name={u.displayName} size="sm" isOnline={u.isOnline} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="font-semibold text-slate-900 dark:text-white truncate">
                                    {u.displayName}
                                  </p>
                                  <VerifiedBadge badge={currentBadge} size="xs" />
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <p className="text-slate-500">@{u.username}</p>
                                  {u.isTrustedWeekUser && (
                                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-[#008069] dark:text-emerald-300 text-[10px] font-semibold">
                                      <BadgeCheck className="w-2.5 h-2.5" />
                                      1w+
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">
                            {u.userCode}
                          </td>
                          <td className="py-3 px-4">
                            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#202C33]">
                              {(
                                [
                                  { val: 'none', label: 'None' },
                                  { val: 'green', label: 'Green' },
                                  { val: 'gold', label: 'Gold' },
                                ] as const
                              ).map((opt) => {
                                const active = currentBadge === opt.val;
                                const activeClass =
                                  opt.val === 'gold'
                                    ? 'bg-amber-500 text-white'
                                    : opt.val === 'green'
                                      ? 'bg-[#00A884] text-white'
                                      : 'bg-slate-700 dark:bg-slate-600 text-white';
                                return (
                                  <button
                                    key={opt.val}
                                    type="button"
                                    disabled={updatingBadgeId === u.id}
                                    onClick={() => handleUpdateUserBadge(u.id, u.username, opt.val)}
                                    className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                                      active
                                        ? activeClass
                                        : 'text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-700/60'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <AdminSwitch
                                checked={Boolean(u.isPremium)}
                                disabled={togglingPremiumId === u.id}
                                ariaLabel={`Toggle Premium Features for @${u.username}`}
                                onChange={(next) => handleToggleUserPremium(u.id, u.username, next)}
                              />
                              {u.isPremium && !u.effectivePremium && (
                                <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">
                                  (Global OFF)
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedUser(u);
                                setCustomMikoQuotaInput(
                                  u.mikoDailyQuotaMinutes === null || u.mikoDailyQuotaMinutes === undefined
                                    ? ''
                                    : String(u.mikoDailyQuotaMinutes)
                                );
                              }}
                              className={`px-2 py-1 rounded-lg border text-[11px] font-mono font-semibold whitespace-nowrap transition-colors ${
                                u.mikoDailyQuotaMinutes !== null && u.mikoDailyQuotaMinutes !== undefined
                                  ? 'border-[#00A884]/50 bg-[#00A884]/10 text-[#008069] dark:text-[#00A884]'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                              }`}
                            >
                              {u.mikoDailyQuotaMinutes === null || u.mikoDailyQuotaMinutes === undefined
                                ? `Default (${settingsForm.mikoVoiceDailyMinutes === 0 ? '∞' : `${settingsForm.mikoVoiceDailyMinutes}m`})`
                                : u.mikoDailyQuotaMinutes === 0
                                  ? 'Unlimited'
                                  : `${u.mikoDailyQuotaMinutes}m / day`}
                            </button>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatFileSize(u.usedStorageBytes ?? 0)}
                          </td>
                          <td className="py-3 px-4 capitalize font-semibold">
                            <span
                              className={
                                u.accountStatus === 'active'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : u.accountStatus === 'suspended'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-red-600 dark:text-red-400'
                              }
                            >
                              {u.accountStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">
                            {u.messageCount}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedUser(u);
                                  setCustomMikoQuotaInput(
                                    u.mikoDailyQuotaMinutes === null || u.mikoDailyQuotaMinutes === undefined
                                      ? ''
                                      : String(u.mikoDailyQuotaMinutes)
                                  );
                                }}
                                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                Inspect
                              </button>
                              {u.accountStatus !== 'active' && (
                                <button
                                  type="button"
                                  onClick={() => handleUserStatusChange(u, 'active')}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white inline-flex items-center gap-1"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  Unban
                                </button>
                              )}
                              {u.accountStatus === 'active' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleUserStatusChange(u, 'suspended')}
                                    className="px-2.5 py-1 rounded-lg border border-amber-300 text-amber-700 dark:text-amber-300 inline-flex items-center gap-1"
                                  >
                                    <PauseCircle className="w-3 h-3" />
                                    Suspend
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleUserStatusChange(u, 'banned')}
                                    className="px-2.5 py-1 rounded-lg bg-red-600 text-white inline-flex items-center gap-1"
                                  >
                                    <Ban className="w-3 h-3" />
                                    Ban
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

          </div>
        )}

        {/* PREMIUM STORAGE TAB */}
        {tab === 'storage' && storageData && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                {
                  label: 'Total Platform Storage Used',
                  value: formatFileSize(storageData.summary.totalPlatformUsedBytes),
                },
                { label: 'Premium Users', value: storageData.summary.totalPremiumUsers },
                { label: 'Quota-Reached Free Users', value: storageData.summary.quotaReachedUsersCount },
                { label: 'Upload Errors Logged', value: storageData.summary.uploadErrorCount },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1"
                >
                  <p className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</p>
                  <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                    {kpi.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="p-4 sm:p-5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                <Database className="w-4 h-4 shrink-0" />
                Real Infrastructure Capacity ({storageData.infra.storageProvider === 'cloudsql-postgres' ? 'Cloud SQL PostgreSQL + Firebase' : storageData.infra.storageProvider === 'supabase-hybrid' ? 'Supabase Hybrid' : 'Local Server Disk'})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono text-slate-700 dark:text-slate-300">
                <span>Disk Free: {formatFileSize(storageData.infra.infraFreeBytes)}</span>
                <span>Available Allocation: {formatFileSize(storageData.infra.availablePlatformBytes)}</span>
                <span>Max Supportable File: {formatFileSize(storageData.infra.maxSupportableFileBytes)}</span>
              </div>
              <p className="text-xs text-amber-900/90 dark:text-amber-200/80">
                {storageData.infra.providerNotice}
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Crown className="w-4 h-4 text-[#00A884]" />
                  Global Premium Storage Controls
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Turning OFF either global switch blocks new Premium grants and temporarily pauses higher Premium upload limits while keeping all existing Premium users&apos; files intact.
                </p>

                <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                  <div>
                    <p className="text-xs font-semibold">Premium Storage System</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Master switch for per-user Premium storage grants
                    </p>
                  </div>
                  <AdminSwitch
                    checked={settingsForm.premiumStorageEnabled}
                    disabled={savingSettings}
                    ariaLabel="Toggle Premium Storage System"
                    onChange={(next) => handleQuickPremiumSwitch('premiumStorageEnabled', next)}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                  <div>
                    <p className="text-xs font-semibold">Premium Upload Privileges</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Allow active Premium users to bypass Free 900 MB quota and 10 MB file cap
                    </p>
                  </div>
                  <AdminSwitch
                    checked={settingsForm.premiumPrivilegesEnabled}
                    disabled={savingSettings}
                    ariaLabel="Toggle Premium Upload Privileges"
                    onChange={(next) => handleQuickPremiumSwitch('premiumPrivilegesEnabled', next)}
                  />
                </div>
              </div>

              <form
                onSubmit={handleSavePlatformSettings}
                className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Storage Quotas & File Size Limits
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Free User Storage Quota (MB)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={10240}
                      value={settingsForm.freeStorageQuotaMb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          freeStorageQuotaMb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Free Max Single File (MB)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={settingsForm.freeMaxFileSizeMb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          freeMaxFileSizeMb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Premium Max Single File (MB)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={10240}
                      value={settingsForm.premiumMaxFileSizeMb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          premiumMaxFileSizeMb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Platform Cap (MB, 0 = Auto Disk)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1048576}
                      value={settingsForm.platformStorageCapMb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          platformStorageCapMb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {savingSettings ? 'Saving...' : 'Save Storage Limits'}
                </button>
              </form>
            </div>

            {storageData.quotaReachedUsers.length > 0 && (
              <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-red-200 dark:border-red-900/50 space-y-3">
                <h2 className="text-sm font-semibold text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Quota-Reached Free Users ({storageData.quotaReachedUsers.length})
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {storageData.quotaReachedUsers.map((u) => (
                    <div
                      key={u.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-200/70 dark:border-red-900/40"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {u.displayName} (@{u.username})
                        </p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {formatFileSize(u.usedBytes)} / {storageData.summary.freeStorageQuotaMb} MB ({u.fileCount} files)
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={togglingPremiumId === u.id}
                        onClick={() => handleToggleUserPremium(u.id, u.username, true)}
                        className="px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-semibold shrink-0"
                      >
                        Grant Premium
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Per-User Encrypted Storage &amp; Premium Assignments
                </h2>
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={storageSearch}
                    onChange={(e) => setStorageSearch(e.target.value)}
                    placeholder="Filter by @username or ID..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-xs focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                  />
                </div>
              </div>

              <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-semibold">User</th>
                      <th className="py-3 px-4 font-semibold">User ID</th>
                      <th className="py-3 px-4 font-semibold text-right">Files</th>
                      <th className="py-3 px-4 font-semibold text-right">Encrypted Used</th>
                      <th className="py-3 px-4 font-semibold">Quota Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Premium Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredStorageUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 dark:text-white">
                            {u.displayName}
                          </p>
                          <p className="text-slate-500">@{u.username}</p>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-500">{u.userCode}</td>
                        <td className="py-3 px-4 text-right font-mono">{u.fileCount}</td>
                        <td className="py-3 px-4 text-right font-mono">
                          {formatFileSize(u.usedBytes)}
                        </td>
                        <td className="py-3 px-4">
                          {u.effectivePremium ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#00A884]/15 text-[#00A884] font-semibold">
                              <Crown className="w-3 h-3" />
                              Premium (Unlimited Quota)
                            </span>
                          ) : u.isPremium ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
                              Premium Assigned (Global OFF)
                            </span>
                          ) : u.quotaReached ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/15 text-red-700 dark:text-red-300 font-semibold">
                              Quota Reached ({storageData.summary.freeStorageQuotaMb} MB)
                            </span>
                          ) : (
                            <span className="text-slate-500">
                              Free ({storageData.summary.freeStorageQuotaMb} MB limit)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex justify-end">
                            <AdminSwitch
                              checked={u.isPremium}
                              disabled={togglingPremiumId === u.id}
                              ariaLabel={`Toggle Premium Features for @${u.username}`}
                              onChange={(next) => handleToggleUserPremium(u.id, u.username, next)}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Storage &amp; Upload Failure Audit Log ({storageData.recentErrors.length})
                </h2>
                {storageData.recentErrors.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearStorageErrors}
                    className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear Log
                  </button>
                )}
              </div>

              {storageData.recentErrors.length === 0 ? (
                <div className="p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-xs text-slate-500 text-center">
                  No upload or storage errors recorded.
                </div>
              ) : (
                <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2.5 px-4 font-semibold">Time</th>
                        <th className="py-2.5 px-4 font-semibold">User</th>
                        <th className="py-2.5 px-4 font-semibold">Code</th>
                        <th className="py-2.5 px-4 font-semibold">Size</th>
                        <th className="py-2.5 px-4 font-semibold">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {storageData.recentErrors.map((err) => (
                        <tr key={err.id}>
                          <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(err.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-4 font-mono">
                            {err.username ? `@${err.username}` : err.userId || 'System'}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-red-600 dark:text-red-400">
                            {err.errorCode}
                          </td>
                          <td className="py-2.5 px-4 font-mono">
                            {err.attemptedBytes ? formatFileSize(err.attemptedBytes) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                            {err.errorMessage}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* CALLING SETTINGS TAB */}
        {tab === 'calling' && callingData && (
          <div className="space-y-6">
            {/* Honest Metered Usage / Protection Warning Banners */}
            {!callingData.usage.available && (
              <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/80 space-y-2">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                      Live Metered Usage Unavailable — Automatic 19 GB Quota Protection Unverified
                    </p>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {callingData.usage.errorReason ||
                        'Metered usage could not be verified from the Metered API.'}
                    </p>
                    {callingData.usage.isStale && callingData.usage.checkedAt && (
                      <p className="text-xs font-mono text-amber-900 dark:text-amber-200">
                        Last verified usage:{' '}
                        {callingData.usage.lastKnownUsageGb !== null &&
                        callingData.usage.lastKnownUsageGb !== undefined
                          ? `${callingData.usage.lastKnownUsageGb.toFixed(3)} GB`
                          : 'Unknown'}{' '}
                        at {new Date(callingData.usage.checkedAt).toLocaleString()} (stale — live check failed)
                      </p>
                    )}
                    <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                      To verify real monthly usage via <code className="font-mono">GET /api/v1/turn/current_usage</code>, configure{' '}
                      <code className="font-mono font-semibold">METERED_APP_NAME</code> and{' '}
                      <code className="font-mono font-semibold">METERED_SECRET_KEY</code> in server-side secrets. Fake or estimated usage is never displayed.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {callingData.usage.available && callingData.usage.warningLevel === 'cutoff' && (
              <div className="p-4 sm:p-5 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-300 dark:border-red-800/80 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-red-900 dark:text-red-200">
                    Automatic TURN Shutdown Active ({callingData.usage.cutoffGb} GB Cutoff Reached)
                  </p>
                  <p className="text-xs text-red-800 dark:text-red-300">
                    Actual monthly Metered usage is{' '}
                    <span className="font-mono font-semibold">
                      {callingData.usage.usageInGb?.toFixed(2)} GB / {callingData.usage.quotaLimitGb} GB
                    </span>
                    . Metered TURN relay has been automatically disabled server-side to preserve the{' '}
                    {callingData.usage.safetyBufferGb} GB safety buffer. Direct WebRTC calls over free STUN continue working, and TURN will automatically resume when Metered starts its next monthly billing cycle.
                  </p>
                </div>
              </div>
            )}

            {callingData.usage.available &&
              (callingData.usage.warningLevel === 'alert_80' ||
                callingData.usage.warningLevel === 'alert_90') && (
                <div
                  className={`p-4 sm:p-5 rounded-2xl border flex items-start gap-3 ${
                    callingData.usage.warningLevel === 'alert_90'
                      ? 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-800/80 text-red-900 dark:text-red-200'
                      : 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold">
                      {callingData.usage.warningLevel === 'alert_90'
                        ? '90% TURN Quota Warning Alert'
                        : '80% TURN Quota Warning Alert'}
                    </p>
                    <p className="text-xs">
                      {callingData.usage.activeAlerts[0]} Auto-shutdown triggers at{' '}
                      {callingData.usage.cutoffGb} GB.
                    </p>
                  </div>
                </div>
              )}

            {/* Real Metered Usage KPIs */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Actual Monthly TURN Usage
                </p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {callingData.usage.available && callingData.usage.usageInGb !== null
                    ? `${callingData.usage.usageInGb.toFixed(2)} GB`
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Quota: {callingData.usage.quotaLimitGb} GB · Cutoff: {callingData.usage.cutoffGb} GB
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">Remaining Free Quota</p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {callingData.usage.available && callingData.usage.remainingGb !== null
                    ? `${callingData.usage.remainingGb.toFixed(2)} GB`
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Buffer: {callingData.usage.safetyBufferGb} GB reserved
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">Quota Usage %</p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {callingData.usage.available && callingData.usage.usagePercent !== null
                    ? `${callingData.usage.usagePercent.toFixed(1)}%`
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Alerts at 80% / 90%
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">Effective Relay Status</p>
                <p
                  className={`text-lg font-display font-bold ${
                    !callingData.callingSettings.voiceCallsEnabled
                      ? 'text-red-600 dark:text-red-400'
                      : callingData.callingSettings.effectiveTurnActive
                        ? 'text-[#00A884]'
                        : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {!callingData.callingSettings.voiceCallsEnabled
                    ? 'Calling Disabled'
                    : callingData.callingSettings.turnAutoDisabledByQuota
                      ? 'STUN Only (19 GB Cutoff)'
                      : !callingData.callingSettings.turnRelayEnabled
                        ? 'STUN Only (TURN OFF)'
                        : callingData.callingSettings.effectiveTurnActive
                          ? 'TURN + STUN Active'
                          : 'STUN Only (No TURN Key)'}
                </p>
                <p className="text-[11px] text-slate-400">
                  Audio-only · Video disabled
                </p>
              </div>
            </div>

            {/* Quota Progress Bar */}
            <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Radio className="w-4 h-4 text-[#00A884]" />
                    Monthly Metered TURN Quota Monitor ({callingData.usage.quotaLimitGb} GB Cycle)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Real-time data fetched server-side from Metered API. Auto-resets when Metered begins a new monthly billing cycle.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={refreshingCalling}
                  onClick={handleRefreshCallingUsage}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingCalling ? 'animate-spin' : ''}`} />
                  {refreshingCalling ? 'Refreshing...' : 'Refresh Live Usage'}
                </button>
              </div>

              <div className="relative h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                {callingData.usage.available && callingData.usage.usagePercent !== null ? (
                  <div
                    className={`h-full rounded-full transition-all ${
                      callingData.usage.warningLevel === 'cutoff' ||
                      callingData.usage.warningLevel === 'alert_90'
                        ? 'bg-red-500'
                        : callingData.usage.warningLevel === 'alert_80'
                          ? 'bg-amber-500'
                          : 'bg-[#00A884]'
                    }`}
                    style={{
                      width: `${Math.min(100, Math.max(2, callingData.usage.usagePercent))}%`,
                    }}
                  />
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                <span>
                  {callingData.usage.available && callingData.usage.usageInGb !== null
                    ? `${callingData.usage.usageInGb.toFixed(3)} GB used of ${callingData.usage.quotaLimitGb} GB${
                        (callingData.usage.overageInGb ?? 0) > 0
                          ? ` · Overage: ${callingData.usage.overageInGb?.toFixed(3)} GB`
                          : ''
                      }${
                        callingData.usage.meteredReportedQuotaGb !== null
                          ? ` (API reported quota: ${callingData.usage.meteredReportedQuotaGb} GB)`
                          : ''
                      }`
                    : 'Waiting for live Metered usage API'}
                </span>
                <span>
                  80% Warn ({(callingData.usage.quotaLimitGb * 0.8).toFixed(1)} GB) · 90% Warn (
                  {(callingData.usage.quotaLimitGb * 0.9).toFixed(1)} GB) · Cutoff ({callingData.usage.cutoffGb} GB)
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Switches & Quota Threshold Configuration */}
              <form
                onSubmit={handleSavePlatformSettings}
                className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
              >
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <PhoneCall className="w-4 h-4 text-[#00A884]" />
                    Voice Calling &amp; TURN Relay Switches
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    All switches are enforced server-side across REST, WebSocket signaling, and ICE server distribution.
                  </p>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">Master Voice Calling (Audio Only)</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Globally enable or disable all 1-to-1 WebRTC voice calls
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.voiceCallsEnabled}
                      disabled={savingSettings}
                      ariaLabel="Master Voice Calling Switch"
                      onChange={(next) => handleQuickCallingSwitch('voiceCallsEnabled', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">Metered TURN Relay</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {callingData.callingSettings.turnAutoDisabledByQuota ||
                        callingData.usage.warningLevel === 'cutoff'
                          ? 'Locked by automatic 19 GB safety cutoff until next Metered cycle; direct STUN calls continue'
                          : 'When OFF, direct WebRTC voice calls continue working via free STUN'}
                      </p>
                    </div>
                    <AdminSwitch
                      checked={
                        settingsForm.turnRelayEnabled &&
                        !callingData.callingSettings.turnAutoDisabledByQuota &&
                        callingData.usage.warningLevel !== 'cutoff'
                      }
                      disabled={
                        savingSettings ||
                        callingData.callingSettings.turnAutoDisabledByQuota ||
                        callingData.usage.warningLevel === 'cutoff'
                      }
                      ariaLabel="Metered TURN Relay Switch"
                      onChange={(next) => handleQuickCallingSwitch('turnRelayEnabled', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">80% Usage Warning Alert</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Show warning alert when monthly Metered usage reaches 80%
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.turnWarn80Enabled}
                      disabled={savingSettings}
                      ariaLabel="80 Percent Usage Warning Switch"
                      onChange={(next) => handleQuickCallingSwitch('turnWarn80Enabled', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">90% Usage Warning Alert</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Show high-priority alert when monthly Metered usage reaches 90%
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.turnWarn90Enabled}
                      disabled={savingSettings}
                      ariaLabel="90 Percent Usage Warning Switch"
                      onChange={(next) => handleQuickCallingSwitch('turnWarn90Enabled', next)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Monthly Free Quota (GB)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={settingsForm.turnQuotaGb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          turnQuotaGb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Safety Buffer (GB)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      value={settingsForm.turnSafetyBufferGb}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          turnSafetyBufferGb: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-[11px] font-mono text-slate-500">
                    Auto-disable at {Math.max(1, settingsForm.turnQuotaGb - settingsForm.turnSafetyBufferGb)} GB
                  </span>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold"
                  >
                    {savingSettings ? 'Saving...' : 'Save Calling Thresholds'}
                  </button>
                </div>
              </form>

              {/* Server Integration Readiness & Call Telemetry */}
              <div className="space-y-6">
                <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Lock className="w-4 h-4 text-[#00A884]" />
                    Server-Side Metered Integration Status
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Keys stay strictly in server-side environment secrets and are never sent to browsers.
                  </p>
                  <div className="space-y-2 text-xs">
                    {[
                      {
                        name: 'Existing TURN Credential Label',
                        ok: true,
                        detail: callingData.meteredConfig.credentialLabel || 'p2p-chats-turn',
                      },
                      {
                        name: 'METERED_APP_NAME',
                        ok: callingData.meteredConfig.appConfigured,
                        detail: callingData.meteredConfig.appHost || 'Not configured',
                      },
                      {
                        name: 'METERED_API_KEY (TURN Credentials)',
                        ok: callingData.meteredConfig.apiKeyConfigured,
                        detail: callingData.meteredConfig.apiKeyConfigured ? 'Configured on server' : 'Not configured',
                      },
                      {
                        name: 'METERED_SECRET_KEY (Real Usage API)',
                        ok: callingData.meteredConfig.secretKeyConfigured,
                        detail: callingData.meteredConfig.secretKeyConfigured
                          ? 'Configured on server'
                          : 'Missing — required for real quota tracking',
                      },
                    ].map((row) => (
                      <div
                        key={row.name}
                        className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70"
                      >
                        <div className="min-w-0">
                          <p className="font-mono font-semibold truncate">{row.name}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {row.detail}
                          </p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-md font-mono font-semibold text-[10px] shrink-0 ${
                            row.ok
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {row.ok ? 'READY' : 'MISSING'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 space-y-0.5 pt-1">
                    <p>
                      Last Metered check:{' '}
                      {callingData.usage.checkedAt
                        ? new Date(callingData.usage.checkedAt).toLocaleString()
                        : 'Not yet verified'}
                    </p>
                    <p>
                      Last billing-cycle auto-reset:{' '}
                      {callingData.usage.lastCycleResetAt
                        ? new Date(callingData.usage.lastCycleResetAt).toLocaleString()
                        : 'None recorded yet'}
                    </p>
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Voice Call Activity (Cloud SQL + SQLite)
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: 'Total Calls Logged', val: callingData.callStats.totalCalls },
                      { label: 'Active / Ringing', val: callingData.callStats.activeOrRingingCalls },
                      { label: 'Missed Calls', val: callingData.callStats.missedCalls },
                      { label: 'Last 30 Days', val: callingData.callStats.last30dCalls },
                    ].map((s) => (
                      <div
                        key={s.label}
                        className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70"
                      >
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</p>
                        <p className="text-xl font-display font-bold font-mono text-slate-900 dark:text-white">
                          {s.val}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* REALTIME MESSAGING SETTINGS TAB */}
        {tab === 'realtime' && realtimeData && (
          <div className="space-y-6">
            {!realtimeData.usage.available && (
              <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/80 space-y-2">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                      Metered Realtime Usage Unavailable — Default WebSocket Remains Active
                    </p>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {realtimeData.usage.errorReason ||
                        'Live Metered Realtime usage could not be verified from rms.metered.ca.'}
                    </p>
                    <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                      Add <code className="font-mono font-semibold">METERED_REALTIME_SK_ID</code> and{' '}
                      <code className="font-mono font-semibold">METERED_REALTIME_SK_SECRET</code> on the
                      server to mint scoped JWTs and track real monthly messages against your 100,000
                      free quota. Fake or estimated counts are never shown.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {realtimeData.usage.available && realtimeData.usage.warningLevel === 'cutoff' && (
              <div className="p-4 sm:p-5 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-300 dark:border-red-800/80 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-red-900 dark:text-red-200">
                    Automatic 95% Quota Cutoff Active (
                    {realtimeData.usage.cutoffMsgs.toLocaleString()} Messages)
                  </p>
                  <p className="text-xs text-red-800 dark:text-red-300">
                    Monthly usage is{' '}
                    <span className="font-mono font-semibold">
                      {realtimeData.usage.messagesUsed?.toLocaleString()} /{' '}
                      {realtimeData.usage.quotaLimitMsgs.toLocaleString()} msgs
                    </span>
                    . Clients have been automatically switched server-side to the built-in WebSocket to
                    preserve your {realtimeData.usage.safetyBufferMsgs.toLocaleString()}-message buffer.
                    Metered Realtime automatically resumes on the next billing cycle.
                  </p>
                </div>
              </div>
            )}

            {realtimeData.usage.available &&
              (realtimeData.usage.warningLevel === 'alert_80' ||
                realtimeData.usage.warningLevel === 'alert_90') && (
                <div
                  className={`p-4 sm:p-5 rounded-2xl border flex items-start gap-3 ${
                    realtimeData.usage.warningLevel === 'alert_90'
                      ? 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-800/80 text-red-900 dark:text-red-200'
                      : 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold">
                      {realtimeData.usage.warningLevel === 'alert_90'
                        ? '90% Realtime Quota Warning Alert'
                        : '80% Realtime Quota Warning Alert'}
                    </p>
                    <p className="text-xs">
                      {realtimeData.usage.activeAlerts[0]} Automatic cutoff triggers at{' '}
                      {realtimeData.usage.cutoffMsgs.toLocaleString()} messages.
                    </p>
                  </div>
                </div>
              )}

            {/* Realtime KPIs */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Monthly Messages Used
                </p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {realtimeData.usage.available && realtimeData.usage.messagesUsed !== null
                    ? realtimeData.usage.messagesUsed.toLocaleString()
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Quota: {realtimeData.usage.quotaLimitMsgs.toLocaleString()} · Cutoff:{' '}
                  {realtimeData.usage.cutoffMsgs.toLocaleString()}
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Remaining Free Quota
                </p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {realtimeData.usage.available && realtimeData.usage.remainingMessages !== null
                    ? realtimeData.usage.remainingMessages.toLocaleString()
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Buffer: {realtimeData.usage.safetyBufferMsgs.toLocaleString()} msgs reserved
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">Quota Usage %</p>
                <p className="text-2xl font-display font-bold font-mono text-slate-900 dark:text-white">
                  {realtimeData.usage.available && realtimeData.usage.usagePercent !== null
                    ? `${realtimeData.usage.usagePercent.toFixed(1)}%`
                    : 'Unavailable'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  Alerts at 80% / 90% · Cutoff 95%
                </p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Active Live Transport
                </p>
                <p
                  className={`text-lg font-display font-bold ${
                    realtimeData.realtimeSettings.effectiveTransport === 'metered'
                      ? 'text-[#00A884]'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {realtimeData.realtimeSettings.effectiveTransport === 'metered'
                    ? 'Metered + WebSocket'
                    : 'Default WebSocket'}
                </p>
                <p className="text-[11px] text-slate-400 truncate">
                  {realtimeData.realtimeSettings.fallbackReason || 'Secondary E2EE layer active'}
                </p>
              </div>
            </div>

            {/* Quota Progress Bar */}
            <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-[#00A884]" />
                    Monthly Metered Realtime Quota Monitor (
                    {realtimeData.usage.quotaLimitMsgs.toLocaleString()} Messages)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Real-time usage fetched server-side from rms.metered.ca/v1/usage. Ciphertext &amp;
                    ephemeral typing only — zero plaintext ever sent.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={refreshingRealtime}
                  onClick={handleRefreshRealtimeUsage}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingRealtime ? 'animate-spin' : ''}`} />
                  {refreshingRealtime ? 'Refreshing...' : 'Refresh Live Usage'}
                </button>
              </div>

              <div className="relative h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                {realtimeData.usage.available && realtimeData.usage.usagePercent !== null ? (
                  <div
                    className={`h-full rounded-full transition-all ${
                      realtimeData.usage.warningLevel === 'cutoff' ||
                      realtimeData.usage.warningLevel === 'alert_90'
                        ? 'bg-red-500'
                        : realtimeData.usage.warningLevel === 'alert_80'
                          ? 'bg-amber-500'
                          : 'bg-[#00A884]'
                    }`}
                    style={{
                      width: `${Math.min(100, Math.max(2, realtimeData.usage.usagePercent))}%`,
                    }}
                  />
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                <span>
                  {realtimeData.usage.available && realtimeData.usage.messagesUsed !== null
                    ? `${realtimeData.usage.messagesUsed.toLocaleString()} used of ${realtimeData.usage.quotaLimitMsgs.toLocaleString()} msgs`
                    : 'Waiting for Metered Realtime usage API'}
                </span>
                <span>
                  80% Warn ({Math.floor(realtimeData.usage.quotaLimitMsgs * 0.8).toLocaleString()}) ·
                  90% Warn ({Math.floor(realtimeData.usage.quotaLimitMsgs * 0.9).toLocaleString()}) ·
                  Cutoff ({realtimeData.usage.cutoffMsgs.toLocaleString()})
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Switches & Quota Threshold Form */}
              <form
                onSubmit={handleSavePlatformSettings}
                className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
              >
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-[#00A884]" />
                    Realtime Transport &amp; Quota Switches
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    All switches are enforced server-side. Switching transports causes zero page reloads
                    or message loss.
                  </p>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">Metered Realtime Messaging</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Enable optional secondary E2EE messaging relay via Metered Realtime
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.meteredRealtimeEnabled}
                      disabled={savingSettings}
                      ariaLabel="Metered Realtime Messaging Switch"
                      onChange={(next) => handleQuickRealtimeSwitch('meteredRealtimeEnabled', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">Manual Default WebSocket Override</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        When ON, immediately routes all users through built-in /ws WebSocket only
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.realtimeForceWebsocket}
                      disabled={savingSettings}
                      ariaLabel="Manual Default WebSocket Override Switch"
                      onChange={(next) => handleQuickRealtimeSwitch('realtimeForceWebsocket', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">80% Usage Warning Alert</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Show warning banner when monthly Metered Realtime usage reaches 80%
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.meterRtWarn80Enabled}
                      disabled={savingSettings}
                      ariaLabel="Realtime 80 Percent Usage Warning Switch"
                      onChange={(next) => handleQuickRealtimeSwitch('meterRtWarn80Enabled', next)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
                    <div>
                      <p className="text-xs font-semibold">90% Usage Warning Alert</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Show high-priority alert when monthly Metered Realtime usage reaches 90%
                      </p>
                    </div>
                    <AdminSwitch
                      checked={settingsForm.meterRtWarn90Enabled}
                      disabled={savingSettings}
                      ariaLabel="Realtime 90 Percent Usage Warning Switch"
                      onChange={(next) => handleQuickRealtimeSwitch('meterRtWarn90Enabled', next)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Monthly Free Quota (Msgs)
                    </label>
                    <input
                      type="number"
                      min={1000}
                      max={100000000}
                      value={settingsForm.meterRtQuotaMsgs}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          meterRtQuotaMsgs: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Safety Buffer (Msgs)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={50000000}
                      value={settingsForm.meterRtBufferMsgs}
                      onChange={(e) =>
                        setSettingsForm((s) => ({
                          ...s,
                          meterRtBufferMsgs: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-[11px] font-mono text-slate-500">
                    Auto-cutoff at{' '}
                    {Math.max(
                      1,
                      settingsForm.meterRtQuotaMsgs - settingsForm.meterRtBufferMsgs
                    ).toLocaleString()}{' '}
                    msgs
                  </span>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold"
                  >
                    {savingSettings ? 'Saving...' : 'Save Realtime Thresholds'}
                  </button>
                </div>
              </form>

              {/* Server Integration Status & Live Connection Telemetry */}
              <div className="space-y-6">
                <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <Lock className="w-4 h-4 text-[#00A884]" />
                    Server-Side Metered Realtime Secrets
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Signing secrets stay strictly on the server; clients receive short-lived 1-to-1
                    scoped JWTs only.
                  </p>
                  <div className="space-y-2 text-xs">
                    {[
                      {
                        name: 'METERED_REALTIME_SK_ID',
                        ok: realtimeData.meteredConfig.skIdConfigured,
                        detail: realtimeData.meteredConfig.skIdConfigured
                          ? 'Configured on server'
                          : 'Missing — required for JWT & usage API',
                      },
                      {
                        name: 'METERED_REALTIME_SK_SECRET',
                        ok: realtimeData.meteredConfig.skSecretConfigured,
                        detail: realtimeData.meteredConfig.skSecretConfigured
                          ? 'Configured on server (HS256 signer)'
                          : 'Missing — required to sign scoped JWTs',
                      },
                      {
                        name: 'METERED_REALTIME_APP_ID',
                        ok: Boolean(realtimeData.meteredConfig.appId),
                        detail:
                          realtimeData.meteredConfig.appId || 'Auto-discovered from /v1/usage when active',
                      },
                    ].map((row) => (
                      <div
                        key={row.name}
                        className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70"
                      >
                        <div className="min-w-0">
                          <p className="font-mono font-semibold truncate">{row.name}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {row.detail}
                          </p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-md font-mono font-semibold text-[10px] shrink-0 ${
                            row.ok
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {row.ok ? 'READY' : 'MISSING'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 space-y-0.5 pt-1">
                    <p>
                      Last Metered usage check:{' '}
                      {realtimeData.usage.checkedAt
                        ? new Date(realtimeData.usage.checkedAt).toLocaleString()
                        : 'Not yet verified'}
                    </p>
                    <p>
                      Billing cycle period:{' '}
                      {realtimeData.usage.periodStartUnix && realtimeData.usage.periodEndUnix
                        ? `${new Date(realtimeData.usage.periodStartUnix * 1000).toLocaleDateString()} → ${new Date(realtimeData.usage.periodEndUnix * 1000).toLocaleDateString()}`
                        : 'Pending Metered API'}
                    </p>
                    <p>
                      Last billing-cycle auto-reset:{' '}
                      {realtimeData.usage.lastCycleResetAt
                        ? new Date(realtimeData.usage.lastCycleResetAt).toLocaleString()
                        : 'None recorded yet'}
                    </p>
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Live Connection Telemetry
                  </h2>
                  <div className="grid grid-cols-3 gap-3">
                    {[
                      {
                        label: '/ws Online Users',
                        val: realtimeData.wsStats.onlineUsers,
                      },
                      {
                        label: 'Metered Concurrent',
                        val:
                          realtimeData.usage.available && realtimeData.usage.concurrentNow !== null
                            ? realtimeData.usage.concurrentNow
                            : '—',
                      },
                      {
                        label: 'Peak Concurrent',
                        val:
                          realtimeData.usage.available && realtimeData.usage.peakConcurrent !== null
                            ? realtimeData.usage.peakConcurrent
                            : '—',
                      },
                    ].map((s) => (
                      <div
                        key={s.label}
                        className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70"
                      >
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</p>
                        <p className="text-xl font-display font-bold font-mono text-slate-900 dark:text-white">
                          {s.val}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* REPORTS TAB */}
        {tab === 'reports' && (
          <div className="space-y-4">
            {reports.length === 0 ? (
              <div className="p-8 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 text-sm text-slate-500 text-center">
                No user reports submitted.
              </div>
            ) : (
              reports.map((rep) => (
                <div
                  key={rep.id}
                  className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      @{rep.reporterUsername} reported @{rep.reportedUsername}{' '}
                      <span className="text-xs font-mono text-slate-500">({rep.status})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleReportStatus(rep.id, 'reviewing')}
                        className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700"
                      >
                        Mark Reviewing
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReportStatus(rep.id, 'resolved')}
                        className="px-2.5 py-1 text-xs rounded-lg bg-[#00A884] text-white"
                      >
                        Resolve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReportStatus(rep.id, 'dismissed')}
                        className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>

                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    Reason: {rep.reason}
                  </p>
                  {rep.details && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">{rep.details}</p>
                  )}
                  {rep.voluntaryEvidenceText && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 space-y-1">
                      <p className="text-[11px] font-semibold text-slate-500">
                        Voluntarily Submitted Decrypted Evidence:
                      </p>
                      <pre className="text-xs font-mono whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                        {rep.voluntaryEvidenceText}
                      </pre>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* PLATFORM SETTINGS TAB (21 PERSISTENT TOGGLES + NUMERIC LIMITS + MAINTENANCE BANNER) */}
        {tab === 'settings' && (
          <form onSubmit={handleSavePlatformSettings} className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {SETTINGS_TOGGLE_GROUPS.map((group) => (
                <div
                  key={group.title}
                  className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
                >
                  <div>
                    <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                      {group.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{group.subtitle}</p>
                  </div>
                  <div className="space-y-2.5">
                    {group.items.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-start justify-between gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70"
                      >
                        <div className="space-y-0.5">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white block">
                            {item.label}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                            {item.hint}
                          </span>
                        </div>
                        <AdminSwitch
                          checked={Boolean(settingsForm[item.key])}
                          ariaLabel={item.label}
                          onChange={(next) =>
                            setSettingsForm((s) => ({
                              ...s,
                              [item.key]: next,
                            }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Miko Voice Calls Settings Panel */}
            <div className="p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src="/buddy/avatar.jpg"
                    alt="Miko"
                    className="w-11 h-11 object-cover shrink-0 rounded-xl bg-slate-50 dark:bg-[#202C33]"
                  />
                  <div className="min-w-0">
                    <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                      Miko voice calls
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Configure daily limits, auto-silence hangup, and voice pitch for live AI calls with Miko.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Miko voice calls
                  </span>
                  <AdminSwitch
                    checked={Boolean(settingsForm.mikoVoiceEnabled)}
                    ariaLabel="Miko voice calls"
                    onChange={(next) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoiceEnabled: next,
                      }))
                    }
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Deepgram key:</span>
                  <span
                    className={`px-2 py-0.5 rounded-md font-mono font-semibold text-[11px] ${
                      overview?.mikoVoiceStats?.configured
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {overview?.mikoVoiceStats?.configured ? 'configured' : 'missing'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Calls active now:</span>
                  <span className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                    {overview?.mikoVoiceStats?.activeCallsCount ?? 0}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Minutes used today (all users):
                  </span>
                  <span className="font-mono font-bold text-sm text-slate-900 dark:text-white">
                    {overview?.mikoVoiceStats?.minutesUsedTodayAllUsers ?? 0}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Daily minutes per user (0 = unlimited)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    value={settingsForm.mikoVoiceDailyMinutes}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoiceDailyMinutes: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Max call length (minutes, 1–60)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={settingsForm.mikoVoiceMaxCallMinutes}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoiceMaxCallMinutes: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Silence hang-up (seconds, 10–120)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={settingsForm.mikoVoiceSilenceSeconds}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoiceSilenceSeconds: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      Voice cuteness (pitch) · English
                    </span>
                    <span className="font-mono font-bold text-[#00A884]">
                      {Number(settingsForm.mikoVoicePitchEn ?? 1.06).toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.0}
                    max={1.25}
                    step={0.01}
                    value={settingsForm.mikoVoicePitchEn}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoicePitchEn: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#00A884]"
                  />
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      Voice cuteness (pitch) · Other languages
                    </span>
                    <span className="font-mono font-bold text-[#00A884]">
                      {Number(settingsForm.mikoVoicePitchOther ?? 1.06).toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.0}
                    max={1.25}
                    step={0.01}
                    value={settingsForm.mikoVoicePitchOther}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        mikoVoicePitchOther: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#00A884]"
                  />
                </div>
              </div>
            </div>

            <div className="p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-5">
              <div>
                <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
                  Storage Quotas, File Size Caps &amp; Maintenance Banner
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Changes take effect immediately across all connected clients via live broadcast.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Free Quota (MB)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={10240}
                    value={settingsForm.freeStorageQuotaMb}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        freeStorageQuotaMb: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Free Max File (MB)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settingsForm.freeMaxFileSizeMb}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        freeMaxFileSizeMb: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Premium Max File (MB)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={10240}
                    value={settingsForm.premiumMaxFileSizeMb}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        premiumMaxFileSizeMb: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Max Avatar (MB)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={settingsForm.maxAvatarSizeMb}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        maxAvatarSizeMb: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Platform Cap (MB, 0=Auto)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1048576}
                    value={settingsForm.platformStorageCapMb}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        platformStorageCapMb: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Maintenance Notice Banner (Optional)
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={settingsForm.maintenanceBanner}
                  onChange={(e) =>
                    setSettingsForm((s) => ({ ...s, maintenanceBanner: e.target.value }))
                  }
                  placeholder="Optional notice displayed to all connected users"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>

              <div className="flex items-center justify-between gap-4 pt-2">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  21 global feature switches configured · Saved persistently to database
                </span>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-6 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-sm font-semibold min-h-[44px]"
                >
                  {savingSettings ? 'Saving Settings...' : 'Save All Platform Settings'}
                </button>
              </div>
            </div>
          </form>
        )}
      </main>

      <ConfirmDialog
        open={confirmAction.open}
        title={confirmAction.title}
        description={confirmAction.description}
        confirmLabel={confirmAction.confirmLabel}
        destructive={confirmAction.destructive}
        onConfirm={confirmAction.onConfirm}
        onCancel={() => setConfirmAction((s) => ({ ...s, open: false }))}
      />
    </div>
  );
}
