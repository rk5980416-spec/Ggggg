import { getStoredMastiVideoQualitySync } from './videoDelivery';

export interface MastiBaseRemoteTheme {
  iconStyle?: string;
  fontFamily?: string;
  isDarkMode?: boolean;
  layoutType?: string;
  borderRadius?: number;
  cameraEngine?: string;
  primaryColor?: string;
  secondaryColor?: string;
}

export interface MastiBaseAdsConfig {
  enabled: boolean;
  globalAdsEnabled: boolean;
  testAdsEnabled: boolean;
  rawTestMode?: boolean;
  appId: string;
  bannerAdUnitId: string;
  interstitialAdUnitId: string;
  rewardedAdUnitId: string;
  nativeAdUnitId: string;
  adFrequency: number;
  bannerFrequency: number;
  interstitialFrequency: number;
  isUploadAllowed: boolean;
  isMaintenanceMode: boolean;
  isVerificationEnabled: boolean;
  isMonetizationEnabled?: boolean;
  isVirtualGiftingEnabled?: boolean;
  isSubscriptionsEnabled?: boolean;
  isBadgesEnabled?: boolean;
  minWithdrawalAmount?: number;
  earningRatePer1000Views?: number;
  announcementText: string;
  theme?: MastiBaseRemoteTheme;
  updatedAt?: string;
}

const API_BASE = 'https://masti-basen.lovable.app';
const API_KEY = 'mb_live_rajkali_8789_7b31a6fe89d24643';
const MASTIBASE_USER_API_KEYS_STORAGE = '@masti_user_api_keys_v1';

interface ActiveMastiBaseActor {
  uid?: string;
  email?: string;
  mastiBaseUserId?: string;
  userId?: string;
  apiKey?: string;
}

let activeMastiBaseActor: ActiveMastiBaseActor | null = null;
const inMemoryUserApiKeys = new Map<string, string>();
const inFlightApiKeyLookups = new Map<string, Promise<string>>();

const normApiKeyAlias = (val: unknown): string =>
  String(val ?? '').trim().replace(/^@+/, '').toLowerCase();

const readStoredUserApiKeyMap = (): Record<string, string> => {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(MASTIBASE_USER_API_KEYS_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const saveMastiBaseUserApiKey = (
  aliases: Array<string | null | undefined>,
  rawApiKey?: string | null,
) => {
  const apiKey = String(rawApiKey || '').trim();
  if (!apiKey || !apiKey.startsWith('mb_live_')) return;
  const cleanAliases = Array.from(
    new Set(aliases.map(normApiKeyAlias).filter(Boolean)),
  );
  if (cleanAliases.length === 0) return;
  const isAdminAliasSet = cleanAliases.some((a) => isMasterCreatorAdminIdentity(a));
  if (apiKey === API_KEY && !isAdminAliasSet) return;
  if (apiKey !== API_KEY && isAdminAliasSet) return;

  const stored = readStoredUserApiKeyMap();
  let changed = false;
  cleanAliases.forEach((alias) => {
    inMemoryUserApiKeys.set(alias, apiKey);
    if (stored[alias] !== apiKey) {
      stored[alias] = apiKey;
      changed = true;
    }
  });
  if (changed) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MASTIBASE_USER_API_KEYS_STORAGE, JSON.stringify(stored));
      }
    } catch {}
  }
};

export const setActiveMastiBaseActor = (actor: ActiveMastiBaseActor | null) => {
  if (!actor) {
    activeMastiBaseActor = null;
    return;
  }
  const cleanEmail = String(actor.email || '').trim().toLowerCase();
  const isAdmin = isMasterCreatorAdminIdentity(
    actor.uid,
    cleanEmail,
    actor.mastiBaseUserId,
    actor.userId,
  );
  const validKey =
    isAdmin
      ? API_KEY
      : actor.apiKey && actor.apiKey.startsWith('mb_live_') && actor.apiKey !== API_KEY
        ? actor.apiKey
        : undefined;
  activeMastiBaseActor = {
    uid: actor.uid ? String(actor.uid).trim() : undefined,
    email: cleanEmail || undefined,
    mastiBaseUserId: actor.mastiBaseUserId ? String(actor.mastiBaseUserId).trim() : undefined,
    userId: actor.userId ? String(actor.userId).trim() : undefined,
    ...(validKey ? { apiKey: validKey } : {}),
  };
  if (validKey) {
    saveMastiBaseUserApiKey(
      [actor.uid, cleanEmail, actor.mastiBaseUserId, actor.userId],
      validKey,
    );
  }
};

export const clearActiveMastiBaseActor = () => {
  activeMastiBaseActor = null;
};

export const resolveMastiBaseApiKeyForUser = (
  hints?: Array<string | null | undefined> | string | null,
): string => {
  const hintList = (Array.isArray(hints) ? hints : hints ? [hints] : [])
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  const activeHints = activeMastiBaseActor
    ? [
        activeMastiBaseActor.email,
        activeMastiBaseActor.uid,
        activeMastiBaseActor.mastiBaseUserId,
        activeMastiBaseActor.userId,
      ].filter(Boolean) as string[]
    : [];
  const effectiveHints = hintList.length > 0 ? hintList : activeHints;

  if (effectiveHints.some((h) => isMasterCreatorAdminIdentity(h))) {
    return API_KEY;
  }

  const normalizedHints = Array.from(
    new Set(effectiveHints.map(normApiKeyAlias).filter(Boolean)),
  );
  const stored = readStoredUserApiKeyMap();
  for (const h of normalizedHints) {
    const memKey = inMemoryUserApiKeys.get(h);
    if (memKey && memKey !== API_KEY) return memKey;
    const diskKey = stored[h];
    if (diskKey && diskKey !== API_KEY && String(diskKey).startsWith('mb_live_')) {
      inMemoryUserApiKeys.set(h, diskKey);
      return diskKey;
    }
  }
  if (
    activeMastiBaseActor?.apiKey &&
    activeMastiBaseActor.apiKey !== API_KEY &&
    (hintList.length === 0 ||
      normalizedHints.some((h) =>
        [
          activeMastiBaseActor?.email,
          activeMastiBaseActor?.uid,
          activeMastiBaseActor?.mastiBaseUserId,
          activeMastiBaseActor?.userId,
        ]
          .map(normApiKeyAlias)
          .includes(h),
      ))
  ) {
    return activeMastiBaseActor.apiKey;
  }
  const emailHint = effectiveHints.find((h) => h.includes('@') && !/@mastiapp\.io$/i.test(h));
  if (emailHint) {
    return `mb_live_${emailHint.trim().toLowerCase()}`;
  }
  return API_KEY;
};

export const ensureMastiBaseApiKeyForUser = async (
  hints?: Array<string | null | undefined> | string | null,
): Promise<string> => {
  const hintList = (Array.isArray(hints) ? hints : hints ? [hints] : [])
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  if (hintList.some((h) => isMasterCreatorAdminIdentity(h))) {
    return API_KEY;
  }
  const normalizedHints = Array.from(
    new Set(hintList.map(normApiKeyAlias).filter(Boolean)),
  );
  if (normalizedHints.length === 0) {
    return resolveMastiBaseApiKeyForUser();
  }
  const stored = readStoredUserApiKeyMap();
  for (const h of normalizedHints) {
    const cached = inMemoryUserApiKeys.get(h) || stored[h];
    if (cached && cached.startsWith('mb_live_') && cached !== API_KEY) {
      inMemoryUserApiKeys.set(h, cached);
      return cached;
    }
  }

  const lookupKey = normalizedHints[0];
  const existingPromise = inFlightApiKeyLookups.get(lookupKey);
  if (existingPromise) return existingPromise;

  const lookupPromise = (async (): Promise<string> => {
    const emailCandidate = hintList.find(
      (h) => h.includes('@') && !/@mastiapp\.io$/i.test(h),
    );
    const idCandidate =
      hintList.find((h) => /^usr_[a-z0-9]+/i.test(h)) ||
      emailCandidate ||
      hintList[0];

    try {
      if (idCandidate) {
        const probeKey = emailCandidate ? `mb_live_${emailCandidate.toLowerCase()}` : API_KEY;
        const res = await fetch(
          `${API_BASE}/api/v1/social/user/${encodeURIComponent(idCandidate)}/synced-profile?_t=${Date.now()}`,
          { headers: { 'x-api-key': probeKey, 'Content-Type': 'application/json' }, cache: 'no-store' },
        );
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const u = data?.user || data?.data?.user || {};
          const k = String(u?.apiKey || data?.apiKey || '').trim();
          const uEmail = String(u?.email || '').trim().toLowerCase();
          const emailMatches = !emailCandidate || !uEmail || uEmail === emailCandidate.toLowerCase();
          if (k && k.startsWith('mb_live_') && k !== API_KEY && emailMatches && !isMasterCreatorAdminRecord(u)) {
            saveMastiBaseUserApiKey([...hintList, u?.id, uEmail], k);
            return k;
          }
        }
      }
      if (emailCandidate && !/@(?:masti\.in|phone\.firebase\.masti\.in)$/i.test(emailCandidate)) {
        const res = await fetch(`${API_BASE}/api/auth/email-sync`, {
          method: 'POST',
          headers: {
            'x-api-key': `mb_live_${emailCandidate.toLowerCase()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ email: emailCandidate.toLowerCase() }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const u = data?.user || {};
          const k = String(u?.apiKey || data?.apiKey || '').trim();
          const uEmail = String(u?.email || '').trim().toLowerCase();
          if (
            k &&
            k.startsWith('mb_live_') &&
            k !== API_KEY &&
            (!uEmail || uEmail === emailCandidate.toLowerCase()) &&
            !isMasterCreatorAdminRecord(u)
          ) {
            saveMastiBaseUserApiKey([...hintList, u?.id, uEmail], k);
            return k;
          }
        }
      }
    } catch {}
    return resolveMastiBaseApiKeyForUser(hintList);
  })().finally(() => {
    inFlightApiKeyLookups.delete(lookupKey);
  });

  inFlightApiKeyLookups.set(lookupKey, lookupPromise);
  return lookupPromise;
};

const apiHeaders = (extra: Record<string, string> = {}) => ({
  'x-api-key': resolveMastiBaseApiKeyForUser(),
  'Content-Type': 'application/json',
  ...extra,
});

const apiHeadersForUser = (
  hints?: Array<string | null | undefined> | string | null,
  extra: Record<string, string> = {},
) => ({
  'x-api-key': resolveMastiBaseApiKeyForUser(hints),
  'Content-Type': 'application/json',
  ...extra,
});

const compactChatAvatarForWire = (url: unknown): string => {
  const s = String(url ?? '').trim();
  if (!s) return '';
  // Never resend large inline base64 data URLs inside every chat message — saves huge MB on 2G/3G
  if (s.startsWith('data:') && s.length > 1024) return '';
  return s;
};

const fetchWithChatTimeout = async (
  input: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('offline');
  }
  if (typeof AbortController === 'undefined') {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

export const isAllowedAdminRemoteAvatar = (url: unknown): boolean => {
  const s = String(url ?? '').trim();
  if (!s) return false;
  return /mb_avatar_1795869512566_c4e089e5|dicebear\.com\/.*seed=(?:Raj(?:%20|\+)Kali(?:%20|\+)Kumar|rajkalikumar|usr_rajkali_owner)/i.test(s);
};

export const normalizeMastiAvatarUrl = (url: any, allowAdminDicebear = false): string => {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (
    !allowAdminDicebear &&
    !isAllowedAdminRemoteAvatar(trimmed) &&
    /dicebear|bottts|robohash|avatar\.iran\.liara\.run|images\.unsplash\.com\/photo-1534528741775|mb_avatar_1794937509074_6edfe27c/i.test(trimmed)
  ) {
    return '';
  }
  if (/20261117_155140_5c092eda|20261119_221650_1383c3ea/i.test(trimmed)) {
    return MASTER_CREATOR_ADMIN_DEFAULT_DP;
  }
  return trimmed;
};

export const normalizeMastiMediaUrl = (url: any): string => {
  if (!url) return '';
  return String(url).trim();
};

export const MASTER_CREATOR_ADMIN_EMAIL = 'rajkalikumar8789@gmail.com';
export const MASTER_CREATOR_ADMIN_MASTIBASE_ID = 'usr_rajkali_owner';
export const MASTER_CREATOR_ADMIN_FIREBASE_UID = 'EBihDXVKsUZ4WKHVrBi1ZGhPvCE2';
export const MASTER_CREATOR_ADMIN_DISPLAY_NAME = 'Masti Video Official';
export const MASTER_CREATOR_ADMIN_HANDLE = '@mastivideoofficial';
export const MASTER_CREATOR_ADMIN_USERNAME = 'mastivideoofficial';
export const MASTER_CREATOR_ADMIN_BIO = 'Short video creator on Masti 🇮🇳';
export const MASTER_CREATOR_ADMIN_DEFAULT_DP = 'https://masti-basen.lovable.app/uploads/mb_avatar_1795869512566_c4e089e5.jpg';
export const MASTER_CREATOR_ADMIN_LOCAL_LOGO = '/assets/aistudio/20261119_221650_1383c3ea.png';
export const MASTER_CREATOR_ADMIN_LEGACY_ALIASES = [
  MASTER_CREATOR_ADMIN_MASTIBASE_ID,
  MASTER_CREATOR_ADMIN_EMAIL,
  MASTER_CREATOR_ADMIN_FIREBASE_UID,
  'rajkalikumar8789',
  '@rajkalikumar8789',
  'rajkalikumar',
  '@rajkalikumar',
  'Raj Kali Kumar',
  'mastivideoofficial',
  '@mastivideoofficial',
  'Masti Video Official',
  MASTER_CREATOR_ADMIN_USERNAME,
  MASTER_CREATOR_ADMIN_HANDLE,
  MASTER_CREATOR_ADMIN_DISPLAY_NAME,
];
const MASTER_ADMIN_PERMANENT_PROFILE_KEY = '@masti_master_admin_permanent_profile_v3';
const MASTER_ADMIN_IDENTITY_SET = new Set([
  'rajkalikumar8789@gmail.com',
  'usr_rajkali_owner',
  'ebihdxvksuz4wkhvrbi1zghpvce2',
  'rajkalikumar8789',
  'rajkalikumar',
  'raj kali kumar',
  'mastivideoofficial',
  'masti video official',
]);

export const isMasterCreatorAdminIdentity = (...candidates: unknown[]): boolean => {
  for (const cand of candidates) {
    if (cand === null || cand === undefined) continue;
    const raw = String(cand).trim().replace(/^@+/, '').toLowerCase();
    if (!raw) continue;
    if (MASTER_ADMIN_IDENTITY_SET.has(raw)) return true;
  }
  return false;
};

export const isMasterCreatorAdminRecord = (record: any): boolean => {
  if (!record || typeof record !== 'object') {
    return isMasterCreatorAdminIdentity(record);
  }
  return isMasterCreatorAdminIdentity(
    record.email,
    record.userEmail,
    record.ownerEmail,
    record.peerEmail,
    record.id,
    record.mastiBaseUserId,
    record.backendUserId,
    record.firebaseUid,
    record.authUid,
    record.uid,
    record.accountId,
    record.userId,
    record.user,
    record.username,
    record.userName,
    record.name,
    record.displayName,
    record.actorId,
    record.actorName,
    record.senderId,
    record.senderName,
    record.peerId,
    record.peerUserId,
    record.peerName,
    record.profile?.id,
    record.profile?.mastiBaseUserId,
    record.profile?.firebaseUid,
    record.profile?.email,
    record.profile?.username,
    record.profile?.userName,
    record.profile?.userId,
    record.profile?.name,
    record.user?.id,
    record.user?.firebaseUid,
    record.user?.email,
    record.user?.username,
    record.user?.name,
  );
};

export const isDefaultMasterAdminAvatar = (url: unknown): boolean => {
  const clean = normalizeMastiAvatarUrl(url, true);
  if (!clean) return true;
  if (
    clean === MASTER_CREATOR_ADMIN_DEFAULT_DP ||
    clean === MASTER_CREATOR_ADMIN_LOCAL_LOGO ||
    isAllowedAdminRemoteAvatar(clean) ||
    /20261119_221650_1383c3ea|20261117_155140_5c092eda|mb_avatar_1795869512566_c4e089e5/i.test(clean)
  ) {
    return true;
  }
  return false;
};

export const isCustomMasterAdminAvatar = (url: unknown): boolean => {
  const clean = normalizeMastiAvatarUrl(url, true);
  return Boolean(clean) && !isDefaultMasterAdminAvatar(clean);
};

export const readMasterAdminPermanentProfile = (): Record<string, any> => {
  let stored: Record<string, any> = {};
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(MASTER_ADMIN_PERMANENT_PROFILE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          stored = parsed;
        }
      }
    }
  } catch {}

  const storedDp = normalizeMastiAvatarUrl(stored.profileImage || stored.avatarUrl || stored.avatar || '', true);
  const hasCustomDp = Boolean(
    isCustomMasterAdminAvatar(storedDp) && stored.hasCustomDp !== false,
  );
  const dp = hasCustomDp ? storedDp : MASTER_CREATOR_ADMIN_DEFAULT_DP;
  const socialLinks = {
    website: String(stored.socialLinks?.website || ''),
    youtube: String(stored.youtube ?? stored.socialLinks?.youtube ?? ''),
    facebook: String(stored.facebook ?? stored.socialLinks?.facebook ?? ''),
    whatsapp: String(stored.socialLinks?.whatsapp || ''),
    instagram: String(stored.instagram ?? stored.socialLinks?.instagram ?? ''),
  };
  const rawStoredBio = String(stored.bio ?? '').trim();
  const bio = (!rawStoredBio || rawStoredBio === 'Masti Video Creator & Content Publisher')
    ? MASTER_CREATOR_ADMIN_BIO
    : rawStoredBio;

  return {
    ...stored,
    id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
    mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
    firebaseUid: MASTER_CREATOR_ADMIN_FIREBASE_UID,
    accountId: MASTER_CREATOR_ADMIN_FIREBASE_UID,
    email: MASTER_CREATOR_ADMIN_EMAIL,
    name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
    userId: MASTER_CREATOR_ADMIN_HANDLE,
    username: MASTER_CREATOR_ADMIN_USERNAME,
    userName: MASTER_CREATOR_ADMIN_HANDLE,
    bio,
    hasCustomDp,
    profileImage: dp,
    avatarUrl: dp,
    avatar: dp,
    isVerified: true,
    youtube: socialLinks.youtube,
    instagram: socialLinks.instagram,
    facebook: socialLinks.facebook,
    socialLinks,
    previousHandles: Array.from(
      new Set([
        MASTER_CREATOR_ADMIN_HANDLE,
        '@rajkalikumar8789',
        ...(Array.isArray(stored.previousHandles) ? stored.previousHandles : []),
      ]),
    ),
  };
};

export const resolveMasterAdminAvatar = (...candidates: unknown[]): string => {
  for (const cand of candidates) {
    const clean = normalizeMastiAvatarUrl(cand, true);
    if (isCustomMasterAdminAvatar(clean)) {
      return clean;
    }
  }
  const permanent = readMasterAdminPermanentProfile();
  if (permanent.hasCustomDp && isCustomMasterAdminAvatar(permanent.profileImage)) {
    return permanent.profileImage;
  }
  for (const cand of candidates) {
    const clean = normalizeMastiAvatarUrl(cand, true);
    if (isAllowedAdminRemoteAvatar(clean)) {
      return clean;
    }
  }
  return MASTER_CREATOR_ADMIN_DEFAULT_DP;
};

export const saveMasterAdminPermanentProfile = (patch: Record<string, any> = {}) => {
  const current = readMasterAdminPermanentProfile();
  const incomingDp = normalizeMastiAvatarUrl(
    patch.profileImage || patch.avatarUrl || patch.avatar || '',
  );
  const explicitResetToDefault = patch.hasCustomDp === false;
  let nextDp: string;
  let nextHasCustomDp: boolean;

  if (explicitResetToDefault) {
    nextDp = MASTER_CREATOR_ADMIN_DEFAULT_DP;
    nextHasCustomDp = false;
  } else if (isCustomMasterAdminAvatar(incomingDp)) {
    nextDp = incomingDp;
    nextHasCustomDp = true;
  } else if (current.hasCustomDp && isCustomMasterAdminAvatar(current.profileImage)) {
    nextDp = current.profileImage;
    nextHasCustomDp = true;
  } else {
    nextDp = incomingDp || current.profileImage || MASTER_CREATOR_ADMIN_DEFAULT_DP;
    nextHasCustomDp = isCustomMasterAdminAvatar(nextDp);
  }
  const nextBio =
    typeof patch.bio === 'string' && patch.bio.trim()
      ? patch.bio.trim()
      : current.bio || MASTER_CREATOR_ADMIN_BIO;
  const incomingSocial = patch.socialLinks && typeof patch.socialLinks === 'object' ? patch.socialLinks : {};
  const nextYoutube = String(patch.youtube ?? incomingSocial.youtube ?? current.youtube ?? '').trim();
  const nextInstagram = String(patch.instagram ?? incomingSocial.instagram ?? current.instagram ?? '').trim();
  const nextFacebook = String(patch.facebook ?? incomingSocial.facebook ?? current.facebook ?? '').trim();
  const nextWhatsapp = String(incomingSocial.whatsapp ?? current.socialLinks?.whatsapp ?? '').trim();
  const nextWebsite = String(incomingSocial.website ?? current.socialLinks?.website ?? '').trim();

  const merged = {
    ...current,
    ...patch,
    id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
    mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
    firebaseUid: MASTER_CREATOR_ADMIN_FIREBASE_UID,
    accountId: MASTER_CREATOR_ADMIN_FIREBASE_UID,
    email: MASTER_CREATOR_ADMIN_EMAIL,
    name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
    userId: MASTER_CREATOR_ADMIN_HANDLE,
    username: MASTER_CREATOR_ADMIN_USERNAME,
    userName: MASTER_CREATOR_ADMIN_HANDLE,
    bio: nextBio,
    hasCustomDp: nextHasCustomDp,
    profileImage: nextDp,
    avatarUrl: nextDp,
    avatar: nextDp,
    isVerified: true,
    youtube: nextYoutube,
    instagram: nextInstagram,
    facebook: nextFacebook,
    socialLinks: {
      website: nextWebsite,
      youtube: nextYoutube,
      facebook: nextFacebook,
      whatsapp: nextWhatsapp,
      instagram: nextInstagram,
    },
    previousHandles: Array.from(
      new Set([
        MASTER_CREATOR_ADMIN_HANDLE,
        '@rajkalikumar8789',
        ...(Array.isArray(current.previousHandles) ? current.previousHandles : []),
        ...(Array.isArray(patch.previousHandles) ? patch.previousHandles : []),
      ]),
    ),
    updatedAt: new Date().toISOString(),
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MASTER_ADMIN_PERMANENT_PROFILE_KEY, JSON.stringify(merged));
      localStorage.setItem(`@masti_profile_dp_${MASTER_CREATOR_ADMIN_FIREBASE_UID}`, nextDp);
    }
  } catch {}
  return merged;
};

export const normalizeMastiBaseActionResponse = (res: any) => {
  if (!res || typeof res !== 'object') return { success: true };
  const nested = res.data && typeof res.data === 'object' ? res.data : {};
  const social = res.social && typeof res.social === 'object' ? res.social : {};
  const likesCount =
    res.likesCount ?? nested.likesCount ?? social.likes ?? res.likes ?? nested.likes ?? res.count ?? nested.count;
  const isLiked =
    typeof res.isLiked === 'boolean'
      ? res.isLiked
      : typeof nested.isLiked === 'boolean'
        ? nested.isLiked
        : typeof social.isLiked === 'boolean'
          ? social.isLiked
          : undefined;
  const sharesCount =
    res.sharesCount ??
    res.totalShares ??
    nested.sharesCount ??
    nested.totalShares ??
    social.shares ??
    res.shares ??
    nested.shares;
  const savesCount =
    res.savesCount ??
    res.totalSaves ??
    res.bookmarksCount ??
    nested.savesCount ??
    nested.totalSaves ??
    nested.bookmarksCount ??
    social.saves ??
    res.saves ??
    nested.saves;
  const commentsCount =
    res.commentsCount ??
    res.totalComments ??
    nested.commentsCount ??
    nested.totalComments ??
    social.comments ??
    res.comments ??
    nested.comments;
  const isBookmarked =
    typeof res.isBookmarked === 'boolean'
      ? res.isBookmarked
      : typeof nested.isBookmarked === 'boolean'
        ? nested.isBookmarked
        : typeof res.isSaved === 'boolean'
          ? res.isSaved
          : typeof nested.isSaved === 'boolean'
            ? nested.isSaved
            : typeof social.isBookmarked === 'boolean'
              ? social.isBookmarked
              : typeof social.isSaved === 'boolean'
                ? social.isSaved
                : undefined;
  const followersCount =
    res.followersCount ??
    res.totalFollowers ??
    nested.followersCount ??
    nested.totalFollowers ??
    res.followers ??
    nested.followers;
  const followingCount =
    res.followingCount ??
    res.totalFollowing ??
    nested.followingCount ??
    nested.totalFollowing ??
    res.following ??
    nested.following;
  const isFollowing =
    typeof res.isFollowing === 'boolean'
      ? res.isFollowing
      : typeof nested.isFollowing === 'boolean'
        ? nested.isFollowing
        : undefined;
  return {
    ...res,
    ...(likesCount !== undefined ? { likesCount } : {}),
    ...(typeof isLiked === 'boolean' ? { isLiked } : {}),
    ...(savesCount !== undefined ? { savesCount } : {}),
    ...(typeof isBookmarked === 'boolean' ? { isBookmarked } : {}),
    ...(commentsCount !== undefined ? { commentsCount } : {}),
    ...(sharesCount !== undefined ? { sharesCount } : {}),
    ...(followersCount !== undefined ? { followersCount } : {}),
    ...(followingCount !== undefined ? { followingCount } : {}),
    ...(typeof isFollowing === 'boolean' ? { isFollowing } : {}),
  };
};

export const parseMastiBaseVerifiedFlag = (value: unknown): boolean => {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    return clean === 'true' || clean === '1' || clean === 'yes' || clean === 'verified';
  }
  return false;
};

export const parseMastiBaseMonetizationFlag = (raw: any): boolean | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const nested = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : {};
  const monObj =
    (raw.monetization && typeof raw.monetization === 'object' ? raw.monetization : null) ||
    (nested.monetization && typeof nested.monetization === 'object' ? nested.monetization : null) ||
    {};

  const boolCandidates = [
    raw.isEnabled,
    raw.monetizationEnabled,
    raw.isMonetized,
    raw.monetized,
    raw.viewfundEnabled,
    raw.viewFundEnabled,
    nested.isEnabled,
    nested.monetizationEnabled,
    nested.isMonetized,
    nested.monetized,
    nested.viewfundEnabled,
    nested.viewFundEnabled,
    monObj.isEnabled,
    monObj.monetizationEnabled,
    monObj.isMonetized,
    monObj.enabled,
  ];
  for (const val of boolCandidates) {
    if (typeof val === 'boolean') return val;
    if (val === 1) return true;
    if (val === 0) return false;
    if (typeof val === 'string') {
      const clean = val.trim().toLowerCase();
      if (['true', '1', 'on', 'yes', 'active', 'enabled'].includes(clean)) return true;
      if (['false', '0', 'off', 'no', 'disabled', 'inactive', 'suspended', 'blocked'].includes(clean)) return false;
    }
  }

  const statusCandidates = [
    raw.monetizationStatus,
    raw.appSyncStatus,
    raw.status,
    nested.monetizationStatus,
    nested.appSyncStatus,
    nested.status,
    monObj.monetizationStatus,
    monObj.appSyncStatus,
    monObj.status,
  ];
  for (const rawStatus of statusCandidates) {
    const clean = String(rawStatus ?? '').trim().toLowerCase();
    if (!clean) continue;
    if (['active', 'enabled', 'on', 'monetized_active', 'monetized-active'].includes(clean)) return true;
    if (['disabled', 'off', 'inactive', 'suspended', 'blocked', 'monetized_disabled', 'monetized-disabled'].includes(clean)) return false;
  }

  return undefined;
};

// ── Live MastiBase Cloud API Integration ──

const VIDEO_SONG_META_STORAGE_KEY = '@masti_video_songs_v1';

export interface VideoSongMetadataEntry {
  song: any;
  musicVol?: number;
  originalSoundVol?: number;
  updatedAt?: string;
}

export const getLocalVideoSongMetadataMap = (): Record<string, VideoSongMetadataEntry> => {
  try {
    const raw = localStorage.getItem(VIDEO_SONG_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const saveLocalVideoSongMetadata = (
  keys: Array<string | undefined | null>,
  entry: VideoSongMetadataEntry,
) => {
  try {
    const current = getLocalVideoSongMetadataMap();
    const record: VideoSongMetadataEntry = {
      ...entry,
      updatedAt: entry.updatedAt || new Date().toISOString(),
    };
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim();
      if (!k) continue;
      current[k] = record;
      const cleanId = k.replace(/^db-/, '');
      if (cleanId && cleanId !== k) {
        current[cleanId] = record;
      } else if (k && !k.startsWith('http') && !k.startsWith('db-')) {
        current[`db-${k}`] = record;
      }
      if (k.startsWith('http')) {
        current[k.split('?')[0]] = record;
      }
    }
    localStorage.setItem(VIDEO_SONG_META_STORAGE_KEY, JSON.stringify(current));
    return current;
  } catch {
    return getLocalVideoSongMetadataMap();
  }
};

let lastSongMetaFetchAt = 0;
const isNativeCapacitorApp = (): boolean =>
  typeof window !== 'undefined' &&
  Boolean((window as any).Capacitor?.isNativePlatform?.() || (window as any).AndroidBridge);

export const fetchServerVideoSongMetadata = async (): Promise<Record<string, VideoSongMetadataEntry>> => {
  const localMap = getLocalVideoSongMetadataMap();
  if (isNativeCapacitorApp()) return localMap;
  if (Date.now() - lastSongMetaFetchAt < 45_000) return localMap;
  lastSongMetaFetchAt = Date.now();
  try {
    const res = await fetch('/api/videos/song-metadata');
    if (!res.ok) return localMap;
    const data = await res.json();
    const map = data?.metadata;
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      const merged = { ...map, ...localMap };
      try {
        localStorage.setItem(VIDEO_SONG_META_STORAGE_KEY, JSON.stringify(merged));
      } catch {}
      return merged;
    }
  } catch {}
  return localMap;
};

const readLocalVideoInteractionsMap = (): Record<string, any> => {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem('@masti_store_videoInteractions');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const fetchServerVideoSocialStatsMap = async (): Promise<Record<string, any>> => {
  if (isNativeCapacitorApp()) return {};
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
    try {
      const res = await fetch('/api/social/stats', {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return {};
      const data = await res.json();
      return data?.stats && typeof data.stats === 'object' ? data.stats : {};
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return {};
  }
};

export const syncVideoSongMetadataToServer = async (params: {
  videoId?: string | null;
  videoUrl?: string | null;
  song: any;
  musicVol?: number;
  originalSoundVol?: number;
}) => {
  const { videoId, videoUrl, song, musicVol, originalSoundVol } = params;
  if (!song || typeof song !== 'object') return;
  saveLocalVideoSongMetadata([videoId, videoUrl], {
    song,
    musicVol,
    originalSoundVol,
  });
  try {
    await fetch('/api/videos/song-metadata', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId,
        videoUrl,
        song,
        musicVol,
        originalSoundVol,
      }),
    });
  } catch {}
};

export const findSavedSongMetadataForItem = (
  item: any,
  songMetaMap: Record<string, VideoSongMetadataEntry>,
): VideoSongMetadataEntry | null => {
  if (!item || !songMetaMap) return null;
  const idStr = String(item.id || '').trim();
  const cleanId = idStr.replace(/^db-/, '');
  const urlStr = String(item.videoUrl || item.url || item.mediaUrl || '').trim();
  const candidates = [
    idStr,
    cleanId,
    cleanId ? `db-${cleanId}` : '',
    urlStr,
    urlStr ? urlStr.split('?')[0] : '',
  ].filter(Boolean);
  for (const key of candidates) {
    const found = songMetaMap[key];
    if (found?.song) return found;
  }
  return null;
};

const VIDEO_QUALITIES_STORAGE_KEY = '@masti_video_qualities_v1';

export interface VideoQualityItemEntry {
  id: string;
  quality: string;
  label: string;
  url: string;
  bytes?: number;
}

export interface VideoQualityMetadataEntry {
  videoId?: string;
  originalUrl?: string;
  qualityUrls: Record<string, string>;
  qualities: VideoQualityItemEntry[];
  updatedAt?: string;
}

export const getLocalVideoQualitiesMap = (): Record<string, VideoQualityMetadataEntry> => {
  try {
    const raw = localStorage.getItem(VIDEO_QUALITIES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const saveLocalVideoQualities = (
  keys: Array<string | undefined | null>,
  entry: VideoQualityMetadataEntry,
) => {
  try {
    const current = getLocalVideoQualitiesMap();
    const record: VideoQualityMetadataEntry = {
      ...entry,
      updatedAt: entry.updatedAt || new Date().toISOString(),
    };
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim();
      if (!k) continue;
      current[k] = record;
      const cleanId = k.replace(/^db-/, '');
      if (cleanId && cleanId !== k) {
        current[cleanId] = record;
      } else if (k && !k.startsWith('http') && !k.startsWith('db-')) {
        current[`db-${k}`] = record;
      }
      if (k.startsWith('http')) {
        current[k.split('?')[0]] = record;
      }
    }
    localStorage.setItem(VIDEO_QUALITIES_STORAGE_KEY, JSON.stringify(current));
    return current;
  } catch {
    return getLocalVideoQualitiesMap();
  }
};

let lastServerQualitiesFetchAt = 0;

export const fetchServerVideoQualities = async (): Promise<Record<string, VideoQualityMetadataEntry>> => {
  const localMap = getLocalVideoQualitiesMap();
  if (isNativeCapacitorApp()) return localMap;
  if (Date.now() - lastServerQualitiesFetchAt < 45_000) return localMap;
  lastServerQualitiesFetchAt = Date.now();
  try {
    const res = await fetch('/api/videos/qualities');
    if (!res.ok) return localMap;
    const data = await res.json();
    const serverMap = data?.qualities;
    if (serverMap && typeof serverMap === 'object' && !Array.isArray(serverMap)) {
      const merged: Record<string, VideoQualityMetadataEntry> = { ...localMap };
      for (const [k, sEntry] of Object.entries(serverMap) as Array<[string, VideoQualityMetadataEntry]>) {
        const lEntry = localMap[k];
        if (!lEntry) {
          merged[k] = sEntry;
        } else {
          const mergedUrls = {
            ...(lEntry.qualityUrls || {}),
            ...(sEntry?.qualityUrls || {}),
          };
          const byQ = new Map<string, VideoQualityItemEntry>();
          (lEntry.qualities || []).forEach((q) => { if (q?.quality) byQ.set(q.quality, q); });
          (sEntry?.qualities || []).forEach((q) => { if (q?.quality) byQ.set(q.quality, q); });
          merged[k] = {
            ...lEntry,
            ...sEntry,
            qualityUrls: mergedUrls,
            qualities: Array.from(byQ.values()),
          };
        }
      }
      try {
        localStorage.setItem(VIDEO_QUALITIES_STORAGE_KEY, JSON.stringify(merged));
      } catch {}
      return merged;
    }
  } catch {}
  return localMap;
};

export const findSavedVideoQualitiesForItem = (
  item: any,
  qualitiesMap: Record<string, VideoQualityMetadataEntry>,
): VideoQualityMetadataEntry | null => {
  if (!item || !qualitiesMap) return null;
  const idStr = String(item.id || '').trim();
  const cleanId = idStr.replace(/^db-/, '');
  const urlStr = String(item.videoUrl || item.url || item.mediaUrl || '').trim();
  const candidates = [
    idStr,
    cleanId,
    cleanId ? `db-${cleanId}` : '',
    urlStr,
    urlStr ? urlStr.split('?')[0] : '',
  ].filter(Boolean);
  for (const key of candidates) {
    const found = qualitiesMap[key];
    if (found?.qualityUrls && Object.keys(found.qualityUrls).length > 0) return found;
  }
  return null;
};

const isOriginalPlaceholderTitle = (title?: string) => {
  const t = String(title || '').trim().toLowerCase();
  return !t || t === 'original audio' || t === 'original sound';
};

const isCustomOrAttachedSong = (song: any, videoId?: string) => {
  if (!song || typeof song !== 'object') return false;
  if (song.title && !isOriginalPlaceholderTitle(song.title)) return true;
  const audio = song.audioUrl || song.url;
  if (audio) {
    const cleanVid = String(videoId || '').replace(/^db-/, '');
    const sid = String(song.id || '');
    if (!sid || (sid !== `original-${cleanVid}` && sid !== `original_${cleanVid}` && sid !== `original-${videoId}`)) {
      return true;
    }
  }
  return false;
};

const DELETED_VIDEO_IDS_STORAGE_KEY = '@masti_deleted_video_ids_global';

export const getLocalDeletedVideoIdsMap = (): Record<string, boolean> => {
  try {
    const raw = localStorage.getItem(DELETED_VIDEO_IDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const isDeletedVideoRecord = (
  item: any,
  deletedMap: Record<string, boolean>,
): boolean => {
  if (!item || !deletedMap) return false;
  const idCandidates = [item.id, item.mediaId, item.videoId]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  for (const rawId of idCandidates) {
    const cleanId = rawId.replace(/^db-/, '');
    if (
      deletedMap[rawId] ||
      (cleanId && deletedMap[cleanId]) ||
      (cleanId && deletedMap[`db-${cleanId}`])
    ) {
      return true;
    }
  }
  const urlCandidates = [item.videoUrl, item.url, item.mediaUrl]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  for (const rawUrl of urlCandidates) {
    const noQuery = rawUrl.split('?')[0];
    if (deletedMap[rawUrl] || (noQuery && deletedMap[noQuery])) {
      return true;
    }
  }
  return false;
};

export const saveLocalDeletedVideoIds = (keys: Array<string | undefined | null>) => {
  try {
    const current = getLocalDeletedVideoIdsMap();
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim();
      if (!k) continue;
      current[k] = true;
      if (!k.startsWith('http')) {
        const cleanId = k.replace(/^db-/, '');
        if (cleanId) {
          current[cleanId] = true;
          current[`db-${cleanId}`] = true;
        }
      } else {
        current[k.split('?')[0]] = true;
      }
    }
    localStorage.setItem(DELETED_VIDEO_IDS_STORAGE_KEY, JSON.stringify(current));

    try {
      const cachedFeedRaw = localStorage.getItem('@masti_media_videos_v3');
      if (cachedFeedRaw) {
        const parsed = JSON.parse(cachedFeedRaw);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter((item: any) => !isDeletedVideoRecord(item, current));
          localStorage.setItem('@masti_media_videos_v3', JSON.stringify(filtered));
        }
      }
    } catch {}

    return current;
  } catch {
    return getLocalDeletedVideoIdsMap();
  }
};

let lastDeletedIdsFetchAt = 0;

export const fetchServerDeletedVideoIds = async (): Promise<Record<string, boolean>> => {
  const localMap = getLocalDeletedVideoIdsMap();
  if (isNativeCapacitorApp()) return localMap;
  if (Date.now() - lastDeletedIdsFetchAt < 45_000) return localMap;
  lastDeletedIdsFetchAt = Date.now();
  try {
    const res = await fetch(`/api/videos/deleted?_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return localMap;
    const data = await res.json();
    const serverMap = data?.deletedIds;
    if (serverMap && typeof serverMap === 'object' && !Array.isArray(serverMap)) {
      const merged = { ...serverMap, ...localMap };
      try {
        localStorage.setItem(DELETED_VIDEO_IDS_STORAGE_KEY, JSON.stringify(merged));
      } catch {}
      return merged;
    }
  } catch {}
  return localMap;
};

const isNonVideoAsset = (item: any) => {
  const title = String(item?.title || '').trim().toLowerCase();
  const caption = String(item?.caption || item?.description || item?.desc || '').trim().toLowerCase();
  const tags = Array.isArray(item?.hashtags) ? item.hashtags.map((t: any) => String(t).toLowerCase()) : [];
  const rawUrl = String(item?.videoUrl || item?.url || item?.mediaUrl || '').split('?')[0].toLowerCase();
  const isImageUrl = /\.(jpe?g|png|webp|gif|bmp|svg|heic|heif)$/.test(rawUrl);
  const isHelperTag =
    /#(thumbnail|avatar|dp|profile)\b/.test(caption) ||
    tags.includes('thumbnail') ||
    tags.includes('avatar') ||
    tags.includes('dp') ||
    title === 'video thumbnail' ||
    title.startsWith('avatar -');
  if (item?.mediaType === 'image') return true;
  if (isHelperTag && (isImageUrl || !/\.(mp4|mov|m4v|webm|m3u8)$/.test(rawUrl))) return true;
  if (isImageUrl && !/\.(mp4|mov|m4v|webm|m3u8)$/.test(String(item?.streamUrl || '').toLowerCase())) return true;
  return false;
};

const raceWithLocalFallback = <T>(promise: Promise<T>, fallback: () => T, timeoutMs = 450): Promise<T> =>
  new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback());
    }, timeoutMs);
    promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback());
      });
  });

export const getCachedMastiBaseFeedSync = (): any[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const saved = localStorage.getItem('@masti_media_videos_v3');
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    const songMetaMap = getLocalVideoSongMetadataMap();
    const qualitiesMap = getLocalVideoQualitiesMap();
    const deletedMap = getLocalDeletedVideoIdsMap();
    const cleaned = parsed
      .filter((item: any) => !isNonVideoAsset(item) && !isDeletedVideoRecord(item, deletedMap))
      .map((item: any) => {
        const isAdminItem = isMasterCreatorAdminRecord(item);
        const cleanAvatar = normalizeMastiAvatarUrl(
          /images\.unsplash\.com\/photo-1534528741775/i.test(String(item?.profileImage || item?.profile?.avatarUrl || ''))
            ? ''
            : (item?.profileImage || item?.profile?.avatarUrl || ''),
          isAdminItem,
        );
        const resolvedAvatar = isAdminItem
          ? resolveMasterAdminAvatar(cleanAvatar)
          : cleanAvatar;
        const savedMeta = findSavedSongMetadataForItem(item, songMetaMap);
        const savedQualityMeta = findSavedVideoQualitiesForItem(item, qualitiesMap);
        const resolvedSong =
          (savedMeta?.song && isCustomOrAttachedSong(savedMeta.song, item.id) ? savedMeta.song : null) ||
          item?.song;
        const hasSongCover = isCustomOrAttachedSong(resolvedSong, item.id) && resolvedSong?.cover;
        return {
          ...item,
          ...(isAdminItem
            ? {
                name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
                user: MASTER_CREATOR_ADMIN_HANDLE,
                userId: MASTER_CREATOR_ADMIN_HANDLE,
                backendUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
                firebaseUid: item.firebaseUid || MASTER_CREATOR_ADMIN_FIREBASE_UID,
                ownerEmail: MASTER_CREATOR_ADMIN_EMAIL,
                isVerified: true,
              }
            : {}),
          profileImage: resolvedAvatar,
          song: resolvedSong || item?.song,
          musicCover: hasSongCover ? resolvedSong.cover : (item?.musicCover || resolvedAvatar || ''),
          musicVol: savedMeta?.musicVol ?? item?.musicVol,
          originalSoundVol: savedMeta?.originalSoundVol ?? item?.originalSoundVol,
          ...(savedQualityMeta
            ? {
                qualities: savedQualityMeta.qualities,
                renditions: savedQualityMeta.qualities,
                qualityUrls: {
                  ...(item?.qualityUrls || {}),
                  ...savedQualityMeta.qualityUrls,
                },
              }
            : {}),
          profile: item?.profile
            ? {
                ...item.profile,
                ...(isAdminItem
                  ? {
                      id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
                      email: MASTER_CREATOR_ADMIN_EMAIL,
                      name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
                      username: MASTER_CREATOR_ADMIN_USERNAME,
                      userId: MASTER_CREATOR_ADMIN_HANDLE,
                      isVerified: true,
                    }
                  : {}),
                avatarUrl: resolvedAvatar,
              }
            : item?.profile,
        };
      });
    return cleaned;
  } catch {
    return [];
  }
};

const fetchFeedWithTimeout = async (url: string, options: RequestInit = {}, timeoutMs = 15000): Promise<Response> => {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      cache: 'no-store',
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const checkMastiBaseReachable = async (): Promise<boolean> => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  let sawTimeout = false;
  try {
    const res = await fetchFeedWithTimeout(
      `${API_BASE}/api/videos/feed?page=1&limit=1&_t=${Date.now()}`,
      { headers: apiHeaders() },
      10000,
    );
    if (res && res.ok) return true;
  } catch (err: any) {
    if (err?.name === 'AbortError') sawTimeout = true;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  // If the request simply timed out on a slow connection (e.g. 2G/30KBps) while
  // the browser still has an active network link, treat it as slow-online rather than offline.
  if (sawTimeout) return true;

  try {
    await new Promise((resolve) => setTimeout(resolve, 450));
    const retryRes = await fetchFeedWithTimeout(
      `${API_BASE}/api/videos/feed?page=1&limit=1&_t=${Date.now()}`,
      { headers: apiHeaders() },
      10000,
    );
    if (retryRes && retryRes.ok) return true;
  } catch (err: any) {
    if (err?.name === 'AbortError' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      return true;
    }
  }
  return false;
};

export const getMastiBaseFeed = async (page = 1, limit = 20, viewerId?: string) => {
  const viewerParam = viewerId ? `&viewerId=${encodeURIComponent(String(viewerId).trim())}` : '';
  const serverMetaPromise = raceWithLocalFallback(
    fetchServerVideoSongMetadata().catch(() => getLocalVideoSongMetadataMap()),
    getLocalVideoSongMetadataMap,
  );
  const serverQualitiesPromise = raceWithLocalFallback(
    fetchServerVideoQualities().catch(() => getLocalVideoQualitiesMap()),
    getLocalVideoQualitiesMap,
  );
  const deletedMapPromise = raceWithLocalFallback(
    fetchServerDeletedVideoIds().catch(() => getLocalDeletedVideoIdsMap()),
    getLocalDeletedVideoIdsMap,
  );
  const serverSocialStatsPromise = raceWithLocalFallback(
    fetchServerVideoSocialStatsMap().catch(() => ({})),
    () => ({}),
  );
  const viewerKeyPromise = viewerId
    ? ensureMastiBaseApiKeyForUser([viewerId]).catch(() => resolveMastiBaseApiKeyForUser([viewerId]))
    : Promise.resolve('');
  const canTryRelativeProxy =
    typeof window !== 'undefined' &&
    !(window.location?.protocol === 'capacitor:' || (window.location?.hostname === 'localhost' && !window.location?.port));
  try {
    const resolvedViewerApiKey = await viewerKeyPromise;
    const isMasterAdminViewer = Boolean(viewerId && isMasterCreatorAdminIdentity(viewerId));
    const usedUserScopedUpstreamKey = Boolean(
      resolvedViewerApiKey &&
        resolvedViewerApiKey.startsWith('mb_live_') &&
        (resolvedViewerApiKey !== API_KEY || isMasterAdminViewer),
    );
    const upstreamFeedHeaders = {
      'x-api-key': resolvedViewerApiKey || API_KEY,
      'Content-Type': 'application/json',
    };
    let res: Response | null = null;
    const cacheBust = `&_t=${Date.now()}`;
    const remoteFeedUrl = `${API_BASE}/api/videos/feed?page=${page}&limit=${limit}${viewerParam}${cacheBust}`;
    try {
      res = await fetchFeedWithTimeout(remoteFeedUrl, { headers: upstreamFeedHeaders }, 18000);
    } catch {
      res = null;
    }

    if ((!res || !res.ok) && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        res = await fetchFeedWithTimeout(
          `${API_BASE}/api/videos/feed?page=${page}&limit=${limit}${viewerParam}&_t=${Date.now()}`,
          { headers: upstreamFeedHeaders },
          18000,
        );
      } catch {
        res = null;
      }
    }

    if ((!res || !res.ok) && canTryRelativeProxy) {
      try {
        res = await fetchFeedWithTimeout(
          `/api/videos/feed?page=${page}&limit=${limit}${viewerParam}&_t=${Date.now()}`,
          resolvedViewerApiKey ? { headers: { 'x-user-api-key': resolvedViewerApiKey } } : {},
          10000,
        ).catch(() => null);
      } catch {}
    }

    const [data, songMetaMap, qualitiesMap, deletedMap, serverSocialStatsMap] = await Promise.all([
      res && res.ok ? res.json() : Promise.resolve(null),
      serverMetaPromise,
      serverQualitiesPromise,
      deletedMapPromise,
      serverSocialStatsPromise,
    ]);
    const localInteractionsMap = readLocalVideoInteractionsMap();
    const viewerClean = String(viewerId || '').trim().toLowerCase();
    const viewerSocialCache = viewerClean ? getUserSocialCache(viewerClean) : null;
    const rawList = data?.data || data?.videos || data?.items || (Array.isArray(data) ? data : []);
    if (Array.isArray(rawList) && rawList.length > 0) {
      const mappedVideos = rawList
        .filter((item: any) => !isNonVideoAsset(item) && !isDeletedVideoRecord(item, deletedMap))
        .map((item: any) => {
          const videoUrl = item.videoUrl || item.url || item.mediaUrl || '';
          const thumbnailUrl = item.thumbnailUrl || item.thumbnail || videoUrl;
          const profile = item.profile || {};
          const social = item.social || {};
          const isAdminItem = isMasterCreatorAdminRecord(item);
          const cleanProfileAvatar = normalizeMastiAvatarUrl(
            /images\.unsplash\.com\/photo-1534528741775/i.test(String(profile.avatarUrl || ''))
              ? ''
              : profile.avatarUrl,
            isAdminItem,
          );
          const profileNameStr = String(profile.name || '').trim();
          const handleFromProfile =
            (profileNameStr.startsWith('@') ? profileNameStr : '') ||
            (profile.username && !/^user$/i.test(String(profile.username).trim()) ? profile.username : '') ||
            profileNameStr ||
            profile.username ||
            'creator';

          const savedMeta = findSavedSongMetadataForItem(item, songMetaMap);
          const musicAudioUrl = item.music?.audioUrl || item.music?.url || item.audioUrl || '';
          const hasRemoteMusicTrack =
            Boolean(musicAudioUrl) ||
            (Boolean(item.music?.title) && !isOriginalPlaceholderTitle(item.music?.title));
          const backendSong =
            isCustomOrAttachedSong(item.song, item.id)
              ? item.song
              : hasRemoteMusicTrack
                ? {
                    id: item.music?.id || item.songId || 'song_' + item.id,
                    title: !isOriginalPlaceholderTitle(item.music?.title)
                      ? item.music.title
                      : (item.songTitle || 'Music'),
                    artist: item.music?.artist || item.songArtist || profileNameStr || 'Masti Creator',
                    cover: item.music?.cover || item.songCover || cleanProfileAvatar,
                    audioUrl: musicAudioUrl || undefined,
                    trimStart: item.music?.trimStart,
                    trimEnd: item.music?.trimEnd,
                    audioMuxedInVideo: Boolean(item.music?.audioMuxedInVideo),
                  }
                : item.songTitle
                  ? {
                      id: item.songId || 'song_' + item.id,
                      title: item.songTitle,
                      artist: item.songArtist || profileNameStr || 'Masti Creator',
                      cover: item.songCover || cleanProfileAvatar,
                      audioUrl: item.audioUrl,
                    }
                  : null;
          const resolvedSong =
            (savedMeta?.song && isCustomOrAttachedSong(savedMeta.song, item.id) ? savedMeta.song : null) ||
            backendSong || {
              id: 'original_' + item.id,
              title: 'Original Audio',
              artist: profileNameStr || 'Masti Creator',
              cover: cleanProfileAvatar,
              isOriginal: true,
            };
          const resolvedMusicCover =
            isCustomOrAttachedSong(resolvedSong, item.id) && resolvedSong.cover
              ? resolvedSong.cover
              : (cleanProfileAvatar || resolvedSong.cover || '');

          const permanentAdmin = isAdminItem ? readMasterAdminPermanentProfile() : null;
          const resolvedAdminAvatar = isAdminItem
            ? (cleanProfileAvatar || resolveMasterAdminAvatar(permanentAdmin?.profileImage))
            : cleanProfileAvatar;
          const resolvedDisplayName = isAdminItem
            ? (profileNameStr || MASTER_CREATOR_ADMIN_DISPLAY_NAME)
            : (profileNameStr || 'Masti Creator');
          const resolvedHandle = isAdminItem
            ? MASTER_CREATOR_ADMIN_HANDLE
            : handleFromProfile;
          const resolvedUsername = isAdminItem
            ? MASTER_CREATOR_ADMIN_USERNAME
            : (handleFromProfile.replace(/^@+/, '') || 'creator');
          const resolvedVerified = isAdminItem
            ? true
            : parseMastiBaseVerifiedFlag(profile.isVerified ?? item.isVerified);
          const resolvedBio = isAdminItem
            ? (String(profile.bio || '').trim() || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO)
            : (profile.bio || '');
          const resolvedSocialLinks = isAdminItem
            ? { ...(permanentAdmin?.socialLinks || {}), ...(profile.socialLinks || {}) }
            : (profile.socialLinks || {});

          const rawItemId = String(item.id || '').trim();
          const cleanItemId = rawItemId.replace(/^db-/, '');
          const sStats =
            (cleanItemId && serverSocialStatsMap[cleanItemId]) ||
            (rawItemId && serverSocialStatsMap[rawItemId]) ||
            null;
          const localDoc =
            (cleanItemId && localInteractionsMap[`video_${cleanItemId}`]) ||
            (rawItemId && localInteractionsMap[`video_${rawItemId}`]) ||
            null;
          const sLikedUsers: string[] = Array.isArray(sStats?.likedUsers)
            ? sStats.likedUsers.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const sUnlikedUsers: string[] = Array.isArray(sStats?.unlikedUsers)
            ? sStats.unlikedUsers.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localLikedBy: string[] = Array.isArray(localDoc?.likedBy)
            ? localDoc.likedBy.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localUnlikedBy: string[] = Array.isArray(localDoc?.unlikedBy)
            ? localDoc.unlikedBy.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const upstreamLikes = Number(social.likes ?? item.likesCount ?? item.likes ?? 0) || 0;
          const upstreamSaves = Number(social.saves ?? item.savesCount ?? item.saves ?? 0) || 0;
          const upstreamShares = Number(social.shares ?? item.sharesCount ?? item.shares ?? 0) || 0;
          const upstreamComments = Number(social.comments ?? item.commentsCount ?? item.comments ?? 0) || 0;
          const sSavedUsers: string[] = Array.isArray(sStats?.savedUsers)
            ? sStats.savedUsers.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const sUnsavedUsers: string[] = Array.isArray(sStats?.unsavedUsers)
            ? sStats.unsavedUsers.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localSavedBy: string[] = Array.isArray(localDoc?.savedBy)
            ? localDoc.savedBy.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localUnsavedBy: string[] = Array.isArray(localDoc?.unsavedBy)
            ? localDoc.unsavedBy.map((u: any) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const hasServerLikeHistory = Boolean(
            sStats &&
              (sLikedUsers.length > 0 ||
                sUnlikedUsers.length > 0 ||
                Number(sStats.likes || 0) > 0),
          );
          const hasLocalInteractionLikes = Boolean(
            localDoc &&
              (localLikedBy.length > 0 ||
                localUnlikedBy.length > 0 ||
                Number(localDoc.likeCount || 0) > 0),
          );
          const hasServerSaveHistory = Boolean(
            sStats &&
              (sSavedUsers.length > 0 ||
                sUnsavedUsers.length > 0 ||
                Number(sStats.saves || 0) > 0),
          );
          const serverLikesCount = hasServerLikeHistory
            ? Math.max(Number(sStats.likes || 0), sLikedUsers.length)
            : upstreamLikes;
          const localLikesCount = hasLocalInteractionLikes
            ? Math.max(Number(localDoc.likeCount || 0), localLikedBy.length)
            : upstreamLikes;
          const cachedUserLiked =
            viewerSocialCache?.liked?.[rawItemId] ??
            viewerSocialCache?.liked?.[cleanItemId] ??
            viewerSocialCache?.liked?.[`db-${cleanItemId}`];
          const resolvedViewerIsLiked =
            typeof cachedUserLiked === 'boolean'
              ? cachedUserLiked
              : viewerClean && (sLikedUsers.includes(viewerClean) || localLikedBy.includes(viewerClean))
                ? true
                : viewerClean && (sUnlikedUsers.includes(viewerClean) || localUnlikedBy.includes(viewerClean))
                  ? false
                  : (usedUserScopedUpstreamKey || isMasterAdminViewer)
                    ? Boolean(social.isLiked || item.isLiked)
                    : false;
          const baseResolvedLikes = hasServerLikeHistory
            ? Math.max(serverLikesCount, localLikedBy.length)
            : hasLocalInteractionLikes
              ? (localLikedBy.length > 0 ? Math.max(upstreamLikes, localLikesCount) : localLikesCount)
              : upstreamLikes;
          const resolvedLikesCount = Math.max(baseResolvedLikes, resolvedViewerIsLiked ? 1 : 0);

          const cachedUserSaved =
            viewerSocialCache?.saved?.[rawItemId] ??
            viewerSocialCache?.saved?.[cleanItemId] ??
            viewerSocialCache?.saved?.[`db-${cleanItemId}`];
          const resolvedViewerIsSaved =
            typeof cachedUserSaved === 'boolean'
              ? cachedUserSaved
              : viewerClean && (sSavedUsers.includes(viewerClean) || localSavedBy.includes(viewerClean))
                ? true
                : viewerClean && (sUnsavedUsers.includes(viewerClean) || localUnsavedBy.includes(viewerClean))
                  ? false
                  : (usedUserScopedUpstreamKey || isMasterAdminViewer)
                    ? Boolean(social.isBookmarked || social.isSaved || item.isBookmarked || item.isSaved)
                    : false;
          const resolvedSavesCount = Math.max(
            hasServerSaveHistory ? Math.max(Number(sStats.saves || 0), sSavedUsers.length) : upstreamSaves,
            typeof localDoc?.saveCount === 'number' ? localDoc.saveCount : 0,
            localSavedBy.length,
            resolvedViewerIsSaved ? 1 : 0,
          );
          const resolvedSharesCount = Math.max(
            upstreamShares,
            Number(sStats?.shares || 0),
            Array.isArray(sStats?.sharedUsers) ? sStats.sharedUsers.length : 0,
            typeof localDoc?.shareCount === 'number' ? localDoc.shareCount : 0,
          );
          const resolvedCommentsCount = Math.max(
            upstreamComments,
            Number(sStats?.comments || 0),
            Array.isArray(localDoc?.comments) ? localDoc.comments.length : 0,
          );
          const resolvedIsFollowingCreator = viewerClean && (usedUserScopedUpstreamKey || isMasterAdminViewer)
            ? Boolean(social.isFollowingCreator || social.isFollowing || item.isFollowingCreator || item.isFollowing)
            : false;

          return {
            ...item,
            id: String(item.id || 'v_' + Math.random().toString(36).substring(2, 9)),
            url: videoUrl,
            videoUrl: videoUrl,
            thumbnailUrl: thumbnailUrl,
            title: item.title || item.caption || 'Masti Video',
            desc: item.caption || item.description || item.title || '',
            likes: resolvedLikesCount,
            likesCount: resolvedLikesCount,
            comments: resolvedCommentsCount,
            shares: resolvedSharesCount,
            saves: resolvedSavesCount,
            views: Number(social.views ?? item.viewsCount ?? item.views ?? 0),
            isLiked: resolvedViewerIsLiked,
            isSaved: resolvedViewerIsSaved,
            isBookmarked: resolvedViewerIsSaved,
            isFollowing: resolvedIsFollowingCreator,
            isFollowingCreator: resolvedIsFollowingCreator,
            user: resolvedHandle,
            userId: isAdminItem
              ? MASTER_CREATOR_ADMIN_HANDLE
              : (profile.id || profile.firebaseUid || item.userId || 'creator'),
            backendUserId: isAdminItem
              ? MASTER_CREATOR_ADMIN_MASTIBASE_ID
              : (item.userId || profile.id || undefined),
            firebaseUid: item.firebaseUid || profile.firebaseUid || (isAdminItem ? MASTER_CREATOR_ADMIN_FIREBASE_UID : undefined),
            ownerEmail: item.ownerEmail || profile.email || (isAdminItem ? MASTER_CREATOR_ADMIN_EMAIL : undefined),
            name: resolvedDisplayName,
            profileImage: resolvedAdminAvatar,
            bio: resolvedBio,
            isVerified: resolvedVerified,
            musicCover: isAdminItem && !isCustomOrAttachedSong(resolvedSong, item.id)
              ? resolvedAdminAvatar
              : resolvedMusicCover,
            musicVol: savedMeta?.musicVol ?? item.musicVol,
            originalSoundVol: savedMeta?.originalSoundVol ?? item.originalSoundVol,
            profile: {
              ...profile,
              id: isAdminItem ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : profile.id,
              email: isAdminItem ? MASTER_CREATOR_ADMIN_EMAIL : profile.email,
              avatarUrl: resolvedAdminAvatar,
              name: resolvedDisplayName,
              username: resolvedUsername,
              userId: resolvedHandle,
              bio: resolvedBio,
              socialLinks: resolvedSocialLinks,
              isVerified: resolvedVerified,
            },
            social: {
              ...social,
              likes: resolvedLikesCount,
              comments: resolvedCommentsCount,
              shares: resolvedSharesCount,
              saves: resolvedSavesCount,
              isLiked: resolvedViewerIsLiked,
              viewerLikedConfirmed: true,
              isSaved: resolvedViewerIsSaved,
              isBookmarked: resolvedViewerIsSaved,
              viewerSavedConfirmed: true,
              isFollowing: resolvedIsFollowingCreator,
              isFollowingCreator: resolvedIsFollowingCreator,
              viewerFollowingConfirmed: Boolean(viewerClean && usedUserScopedUpstreamKey),
            },
            song: resolvedSong,
            ...(() => {
              const savedQualityMeta = findSavedVideoQualitiesForItem(item, qualitiesMap);
              const mergedQualityUrls: Record<string, string> = {
                auto: videoUrl,
                ...(savedQualityMeta?.qualityUrls || {}),
                ...(item.qualityUrls && typeof item.qualityUrls === 'object' ? item.qualityUrls : {}),
              };
              const byQuality = new Map<string, any>();
              (savedQualityMeta?.qualities || []).forEach((q: any) => {
                const qKey = String(q?.quality || q?.id || '').trim();
                if (qKey) byQuality.set(qKey, q);
              });
              (Array.isArray(item.qualities) ? item.qualities : Array.isArray(item.renditions) ? item.renditions : []).forEach((q: any) => {
                const qKey = String(q?.quality || q?.id || '').trim();
                if (qKey && q?.url) {
                  byQuality.set(qKey, q);
                  if (!mergedQualityUrls[qKey]) mergedQualityUrls[qKey] = String(q.url);
                }
              });
              (['260p', '360p', '460p', '720p', '1080p'] as const).forEach((qKey) => {
                const u = mergedQualityUrls[qKey];
                if (u && !byQuality.has(qKey)) {
                  byQuality.set(qKey, { id: qKey, quality: qKey, label: qKey, url: u });
                }
              });
              const mergedList = Array.from(byQuality.values());
              return {
                qualities: mergedList,
                renditions: mergedList,
                qualityUrls: mergedQualityUrls,
              };
            })(),
            createdAt: item.createdAt || new Date().toISOString(),
          };
        });

      try {
        localStorage.setItem('@masti_media_videos_v3', JSON.stringify(mappedVideos));
      } catch {}

      const result: any = mappedVideos;
      result.videos = mappedVideos;
      result.page = page;
      result.hasMore = mappedVideos.length >= limit;
      result.fromLiveNetwork = true;
      result.fromCache = false;
      return result;
    }
    if (res && res.ok) {
      if (page === 1) {
        try {
          localStorage.setItem('@masti_media_videos_v3', '[]');
        } catch {}
      }
      const emptyLive: any = [];
      emptyLive.videos = emptyLive;
      emptyLive.page = page;
      emptyLive.hasMore = false;
      emptyLive.fromLiveNetwork = true;
      emptyLive.fromCache = false;
      return emptyLive;
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch live feed, using cache:', err);
  }

  try {
    const saved = localStorage.getItem('@masti_media_videos_v3');
    if (saved) {
      const parsed = JSON.parse(saved);
      const songMetaMap = getLocalVideoSongMetadataMap();
      const qualitiesMap = getLocalVideoQualitiesMap();
      const deletedMap = getLocalDeletedVideoIdsMap();
      if (Array.isArray(parsed) && parsed.length > 0) {
        const cleaned = parsed
          .filter((item: any) => !isNonVideoAsset(item) && !isDeletedVideoRecord(item, deletedMap))
          .map((item: any) => {
            const cleanAvatar = normalizeMastiAvatarUrl(
              /images\.unsplash\.com\/photo-1534528741775/i.test(String(item?.profileImage || item?.profile?.avatarUrl || ''))
                ? ''
                : (item?.profileImage || item?.profile?.avatarUrl || ''),
            );
            const savedMeta = findSavedSongMetadataForItem(item, songMetaMap);
            const savedQualityMeta = findSavedVideoQualitiesForItem(item, qualitiesMap);
            const resolvedSong =
              (savedMeta?.song && isCustomOrAttachedSong(savedMeta.song, item.id) ? savedMeta.song : null) ||
              item?.song;
            const hasSongCover = isCustomOrAttachedSong(resolvedSong, item.id) && resolvedSong?.cover;
            return {
              ...item,
              profileImage: cleanAvatar,
              song: resolvedSong || item?.song,
              musicCover: hasSongCover ? resolvedSong.cover : (item?.musicCover || cleanAvatar || ''),
              musicVol: savedMeta?.musicVol ?? item?.musicVol,
              originalSoundVol: savedMeta?.originalSoundVol ?? item?.originalSoundVol,
              ...(savedQualityMeta
                ? {
                    qualities: savedQualityMeta.qualities,
                    renditions: savedQualityMeta.qualities,
                    qualityUrls: {
                      ...(item?.qualityUrls || {}),
                      ...savedQualityMeta.qualityUrls,
                    },
                  }
                : {}),
              profile: item?.profile
                ? { ...item.profile, avatarUrl: cleanAvatar }
                : item?.profile,
            };
          });
        try {
          if (cleaned.length !== parsed.length) {
            localStorage.setItem('@masti_media_videos_v3', JSON.stringify(cleaned));
          }
        } catch {}
        if (cleaned.length > 0) {
          const result: any = cleaned;
          result.videos = cleaned;
          result.page = page;
          result.hasMore = false;
          result.fromLiveNetwork = false;
          result.fromCache = true;
          return result;
        }
      }
    }
  } catch {}

  const fallback: any = [];
  fallback.videos = fallback;
  fallback.page = page;
  fallback.hasMore = false;
  fallback.fromLiveNetwork = false;
  fallback.fromCache = true;
  return fallback;
};

export const formatCommentTime = (rawTime: any): string => {
  if (!rawTime) return 'now';
  const str = String(rawTime).trim();
  if (!str || str === 'Just now' || str === 'just now') return 'now';
  if (/^\d+[smhdw]$|^now$/i.test(str)) return str;
  const parsedMs = Date.parse(str);
  if (!Number.isFinite(parsedMs)) return str;
  const diffSec = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const diffWeek = Math.floor(diffDay / 7);
  return `${diffWeek}w`;
};

const extractCommentAuthorKeys = (c: any): string[] => {
  const raw = [
    c?.userId,
    c?.email,
    c?.userEmail,
    c?.username,
    c?.userName,
    c?.name,
    c?.displayName,
    c?.user?.id,
    c?.user?.email,
    c?.user?.username,
    c?.profile?.id,
    c?.profile?.username,
  ];
  const keys: string[] = [];
  for (const val of raw) {
    if (!val) continue;
    const s = String(val).trim().replace(/^@+/, '').toLowerCase();
    if (!s) continue;
    keys.push(s);
    if (s.includes('@')) {
      const prefix = s.split('@')[0];
      if (prefix) keys.push(prefix);
    }
  }
  return Array.from(new Set(keys));
};

export const deduplicateComments = (list: any[]): any[] => {
  if (!Array.isArray(list)) return [];
  const result: any[] = [];
  const idIndexMap = new Map<string, number>();
  const textIndexMap = new Map<string, number[]>();

  const mergeRichFields = (existing: any, incoming: any) => {
    const pickAvatar = (obj: any) => {
      const raw =
        obj?.profilePic ||
        obj?.userAvatar ||
        obj?.avatar ||
        obj?.profileImage ||
        obj?.avatarUrl ||
        '';
      return raw && !String(raw).includes('IMG_20261104_231552_36f534da') ? String(raw) : '';
    };
    const mergedAvatar = pickAvatar(existing) || pickAvatar(incoming);
    const mergedName =
      existing?.userName ||
      existing?.username ||
      existing?.name ||
      incoming?.userName ||
      incoming?.username ||
      incoming?.name ||
      '';
    const mergedText = String(
      existing?.comment || existing?.text || incoming?.comment || incoming?.text || '',
    ).trim();
    return {
      ...incoming,
      ...existing,
      id: existing?.id || incoming?.id,
      ...(mergedName ? { username: mergedName, userName: mergedName, name: mergedName } : {}),
      ...(mergedAvatar
        ? {
            profilePic: mergedAvatar,
            userAvatar: mergedAvatar,
            avatar: mergedAvatar,
            profileImage: mergedAvatar,
            avatarUrl: mergedAvatar,
          }
        : {}),
      ...(mergedText ? { comment: mergedText, text: mergedText } : {}),
      isVerified: Boolean(existing?.isVerified || incoming?.isVerified),
    };
  };

  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    const cid = String(c.id ?? '').trim();
    const text = String(c.comment || c.text || c.message || c.content || '').trim().toLowerCase();
    const authorKeys = extractCommentAuthorKeys(c);

    // 1. Direct ID match
    if (cid && idIndexMap.has(cid)) {
      const idx = idIndexMap.get(cid)!;
      result[idx] = mergeRichFields(result[idx], c);
      continue;
    }

    // 2. Overlapping author + exact same text
    let matchedIdx = -1;
    if (text && authorKeys.length > 0 && textIndexMap.has(text)) {
      const candidates = textIndexMap.get(text)!;
      for (const idx of candidates) {
        const existingKeys = extractCommentAuthorKeys(result[idx]);
        if (authorKeys.some((k) => existingKeys.includes(k))) {
          matchedIdx = idx;
          break;
        }
      }
    }

    if (matchedIdx !== -1) {
      result[matchedIdx] = mergeRichFields(result[matchedIdx], c);
      if (cid) idIndexMap.set(cid, matchedIdx);
      continue;
    }

    const nextIdx = result.length;
    result.push(c);
    if (cid) idIndexMap.set(cid, nextIdx);
    if (text) {
      const arr = textIndexMap.get(text) || [];
      arr.push(nextIdx);
      textIndexMap.set(text, arr);
    }
  }
  return result;
};

export const getMastiBaseComments = async (videoId: string) => {
  const cleanId = String(videoId || '').replace(/^db-/, '');
  if (!cleanId) return [];

  const candidateComments: any[] = [];

  // 1. Fetch from local persistent Express server
  try {
    const localRes = await fetch(`/api/comments/${encodeURIComponent(cleanId)}`, {
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (localRes.ok) {
      const localData = await localRes.json();
      if (Array.isArray(localData?.comments)) {
        candidateComments.push(...localData.comments);
      }
    }
  } catch {}

  // 2. Fetch from upstream MastiBase API
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/comments/${encodeURIComponent(cleanId)}`, {
      headers: apiHeaders(),
    });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.comments)) {
      candidateComments.push(...data.comments);
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch comments from upstream:', err);
  }

  // 3. Load from client localStorage
  try {
    const raw = localStorage.getItem(`@masti_comments_${cleanId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        candidateComments.push(...parsed);
      }
    }
  } catch {}

  const mapped = candidateComments.map((comment: any) => {
    const isAdminComment = isMasterCreatorAdminRecord(comment);
    const permanentAdmin = isAdminComment ? readMasterAdminPermanentProfile() : null;

    const authorKeys = [
      comment?.userId,
      comment?.username,
      comment?.userName,
      comment?.name,
      comment?.email,
      ...(comment?.userId && String(comment.userId).includes('@')
        ? [String(comment.userId).split('@')[0]]
        : []),
    ]
      .filter(Boolean)
      .map((k) => String(k).replace(/^@+/, '').toLowerCase());

    let dynamicAuthorAvatar = '';
    for (const k of authorKeys) {
      try {
        const hit = localStorage.getItem(`@masti_profile_dp_${k}`);
        if (hit && !hit.includes('IMG_20261104_231552_36f534da')) {
          dynamicAuthorAvatar = hit;
          break;
        }
      } catch {}
    }

    const rawAvatar = isAdminComment
      ? resolveMasterAdminAvatar(
          comment?.avatar,
          comment?.userAvatar,
          comment?.profilePic,
          permanentAdmin?.profileImage,
        )
      : normalizeMastiAvatarUrl(
          dynamicAuthorAvatar ||
            comment?.profilePic ||
            comment?.userAvatar ||
            comment?.avatar ||
            comment?.profileImage ||
            comment?.avatarUrl ||
            comment?.user?.avatarUrl ||
            comment?.user?.profileImage ||
            comment?.profile?.avatarUrl ||
            '',
        );
    const cleanAvatar =
      rawAvatar && !rawAvatar.includes('IMG_20261104_231552_36f534da') ? rawAvatar : '';
    const cName = isAdminComment
      ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
      : comment?.userName ||
        comment?.username ||
        comment?.name ||
        (comment?.userId && String(comment.userId).includes('@')
          ? String(comment.userId).split('@')[0]
          : comment?.userId) ||
        'User';
    const cText = String(comment?.comment || comment?.text || comment?.message || '').trim();
    return {
      ...comment,
      name: cName,
      userName: cName,
      username: cName,
      avatar: cleanAvatar,
      userAvatar: cleanAvatar,
      profilePic: cleanAvatar,
      profileImage: cleanAvatar,
      avatarUrl: cleanAvatar,
      comment: cText,
      text: cText,
      time: formatCommentTime(comment?.time || comment?.createdAt),
      isVerified: isAdminComment
        ? true
        : parseMastiBaseVerifiedFlag(
            comment?.isVerified ?? comment?.user?.isVerified ?? comment?.profile?.isVerified,
          ),
    };
  });

  const deduplicated = deduplicateComments(mapped);
  if (deduplicated.length > 0) {
    try {
      localStorage.setItem(`@masti_comments_${cleanId}`, JSON.stringify(deduplicated));
    } catch {}
  }
  return deduplicated;
};

export const getUserSocialCache = (userId: string) => {
  try {
    const raw = localStorage.getItem(`@masti_social_${userId}`);
    return raw ? JSON.parse(raw) : { liked: {}, saved: {}, following: {}, shares: {} };
  } catch {
    return { liked: {}, saved: {}, following: {}, shares: {} };
  }
};

export const saveUserSocialCache = (userId: string, data: any) => {
  try {
    localStorage.setItem(`@masti_social_${userId}`, JSON.stringify(data));
  } catch {}
};

export const commentOnMastiBaseVideo = async (videoIdOrPayload: any, commentArg?: string, userArg?: any) => {
  const isObj = typeof videoIdOrPayload === 'object' && videoIdOrPayload !== null;
  const mediaId = String(isObj ? (videoIdOrPayload.mediaId || videoIdOrPayload.videoId || videoIdOrPayload.id) : videoIdOrPayload).replace(/^db-/, '');
  const comment = isObj ? (videoIdOrPayload.comment || videoIdOrPayload.text || '') : (commentArg || '');
  const userId = String(isObj ? (videoIdOrPayload.userId || videoIdOrPayload.email || '') : (userArg?.email || userArg?.userId || userArg?.accountId || '')).trim();
  const userName = String(isObj ? (videoIdOrPayload.userName || videoIdOrPayload.name || videoIdOrPayload.username || '') : (userArg?.name || userArg?.username || '')).trim();
  const userAvatar = isObj ? (videoIdOrPayload.userAvatar || videoIdOrPayload.avatarUrl || videoIdOrPayload.profilePic || videoIdOrPayload.profileImage || '') : (userArg?.profileImage || userArg?.profilePic || '');
  const cleanAvatar = userAvatar && !userAvatar.includes('IMG_20261104_231552_36f534da') ? userAvatar : '';
  const finalName = userName || (userId.includes('@') ? userId.split('@')[0] : userId) || 'User';

  if (!userId || !mediaId) {
    return { success: false, error: 'Sign in required to comment.' };
  }

  const newComment = {
    id: 'c_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
    videoId: mediaId,
    userId,
    userName: finalName,
    username: finalName,
    name: finalName,
    userAvatar: cleanAvatar,
    profilePic: cleanAvatar,
    avatar: cleanAvatar,
    profileImage: cleanAvatar,
    avatarUrl: cleanAvatar,
    text: comment,
    comment,
    likes: 0,
    createdAt: 'Just now',
    time: 'now',
  };

  try {
    const existing = JSON.parse(localStorage.getItem(`@masti_comments_${mediaId}`) || '[]');
    const deduplicated = deduplicateComments([...existing, newComment]);
    localStorage.setItem(`@masti_comments_${mediaId}`, JSON.stringify(deduplicated));
  } catch {}

  const actorHints = [
    userId,
    isObj ? videoIdOrPayload.email : userArg?.email,
    isObj ? videoIdOrPayload.uid : userArg?.uid,
    isObj ? videoIdOrPayload.mastiBaseUserId : userArg?.mastiBaseUserId,
  ].filter(Boolean) as string[];
  const userApiKey = await ensureMastiBaseApiKeyForUser(actorHints).catch(() =>
    resolveMastiBaseApiKeyForUser(actorHints),
  );

  // 1. Post to local Express server for immediate persistence
  if (!isNativeCapacitorApp()) {
    try {
      await fetch('/api/comments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(userApiKey ? { 'x-user-api-key': userApiKey } : {}),
        },
        body: JSON.stringify({
          videoId: mediaId,
          userId,
          userName: newComment.userName,
          userAvatar: cleanAvatar,
          comment,
        }),
      });
    } catch (localErr) {
      console.warn('[Local Comments] Post error:', localErr);
    }
  }

  // 2. Post to upstream MastiBase under this user's own API key
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/comment`, {
      method: 'POST',
      headers: {
        'x-api-key': userApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mediaId,
        userId,
        userName: newComment.userName,
        ...(cleanAvatar ? { userAvatar: cleanAvatar } : {}),
        comment,
      }),
    });
    const data = await res.json();
    if (data && data.success) {
      return normalizeMastiBaseActionResponse(data);
    }
  } catch (err) {
    console.warn('[MastiBase API] Comment sync failed:', err);
  }

  return { success: true, comment: newComment };
};

export const likeMastiBaseVideo = async (videoIdOrPayload: any, likeArg?: boolean, user?: any) => {
  const isObj = typeof videoIdOrPayload === 'object' && videoIdOrPayload !== null;
  const rawMediaId = String(isObj ? (videoIdOrPayload.mediaId || videoIdOrPayload.videoId || videoIdOrPayload.id) : videoIdOrPayload).trim();
  const mediaId = rawMediaId.replace(/^db-/, '');
  const rawUserId = String(isObj ? (videoIdOrPayload.userId || videoIdOrPayload.email || '') : (user?.email || user?.userId || user?.accountId || '')).trim();
  const userId = rawUserId.includes('@') ? rawUserId.toLowerCase() : rawUserId;
  const rawName = String(isObj ? (videoIdOrPayload.userName || videoIdOrPayload.name || '') : (user?.name || user?.username || '')).trim();
  const userName = rawName || (userId.includes('@') ? userId.split('@')[0] : userId);
  const userAvatar = isObj ? (videoIdOrPayload.userAvatar || videoIdOrPayload.avatarUrl || '') : (user?.profileImage || '');
  const isLike = isObj ? (typeof videoIdOrPayload.like === 'boolean' ? videoIdOrPayload.like : true) : (typeof likeArg === 'boolean' ? likeArg : true);
  const baselineLikes =
    isObj && typeof videoIdOrPayload.baselineLikes === 'number' && Number.isFinite(videoIdOrPayload.baselineLikes)
      ? Math.max(0, videoIdOrPayload.baselineLikes)
      : undefined;
  const wasBaselineLiked = isObj && videoIdOrPayload.wasBaselineLiked === true;

  if (!userId || !mediaId) {
    return { success: false, mediaId, videoId: mediaId, isLiked: isLike, fromFallback: true };
  }

  const updateLocalLikeCache = (likedVal: boolean) => {
    const cache = getUserSocialCache(userId);
    cache.liked = cache.liked || {};
    cache.liked[mediaId] = likedVal;
    cache.liked[`db-${mediaId}`] = likedVal;
    if (rawMediaId) cache.liked[rawMediaId] = likedVal;
    saveUserSocialCache(userId, cache);
  };
  updateLocalLikeCache(isLike);

  const actorHints = [
    userId,
    isObj ? videoIdOrPayload.email : user?.email,
    isObj ? videoIdOrPayload.uid : user?.uid,
    isObj ? videoIdOrPayload.mastiBaseUserId : user?.mastiBaseUserId,
  ].filter(Boolean) as string[];
  const userApiKey = await ensureMastiBaseApiKeyForUser(actorHints).catch(() =>
    resolveMastiBaseApiKeyForUser(actorHints),
  );

  // Sync authoritative multi-user Express server mirror first (when available)
  let serverLikesCount: number | undefined;
  if (!isNativeCapacitorApp()) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      try {
        const localRes = await fetch('/api/social/like', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(userApiKey ? { 'x-user-api-key': userApiKey } : {}),
          },
          ...(controller ? { signal: controller.signal } : {}),
          body: JSON.stringify({
            videoId: mediaId,
            userId,
            like: isLike,
            ...(baselineLikes !== undefined ? { baselineLikes } : {}),
            ...(wasBaselineLiked ? { wasBaselineLiked: true } : {}),
            skipUpstream: true,
          }),
        });
        if (localRes.ok) {
          const localData = await localRes.json().catch(() => null);
          if (localData?.success && typeof localData.likesCount === 'number' && Number.isFinite(localData.likesCount)) {
            serverLikesCount = Math.max(0, localData.likesCount, isLike ? 1 : 0);
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {}
  }

  // Sync upstream MastiBase under this user's own API key so upstream saves it for this user
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/like`, {
      method: 'POST',
      headers: {
        'x-api-key': userApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mediaId,
        userId,
        userName,
        ...(userAvatar ? { userAvatar } : {}),
        like: isLike,
      }),
    });
    const data = await res.json();
    if (data && data.success) {
      const normalized = normalizeMastiBaseActionResponse(data);
      const upstreamLiked = normalized.isLiked;
      const upstreamCount =
        typeof normalized.likesCount === 'number' && Number.isFinite(normalized.likesCount)
          ? Math.max(0, normalized.likesCount)
          : undefined;
      const safeLikesCount =
        serverLikesCount !== undefined
          ? serverLikesCount
          : upstreamLiked === isLike && upstreamCount !== undefined && (!isLike || upstreamCount >= 1)
            ? upstreamCount
            : undefined;
      return {
        ...normalized,
        mediaId,
        videoId: mediaId,
        isLiked: isLike,
        ...(safeLikesCount !== undefined ? { likesCount: safeLikesCount } : { likesCount: undefined }),
        fromFallback: safeLikesCount === undefined,
      };
    }
  } catch (err) {
    console.warn('[MastiBase API] Like sync failed:', err);
  }
  return {
    success: true,
    mediaId,
    videoId: mediaId,
    isLiked: isLike,
    ...(serverLikesCount !== undefined ? { likesCount: serverLikesCount, fromFallback: false } : { fromFallback: true }),
  };
};

export const bookmarkMastiBaseVideo = async (videoIdOrPayload: any, bookmarkArg?: boolean, user?: any) => {
  const isObj = typeof videoIdOrPayload === 'object' && videoIdOrPayload !== null;
  const rawMediaId = String(isObj ? (videoIdOrPayload.mediaId || videoIdOrPayload.videoId || videoIdOrPayload.id) : videoIdOrPayload).trim();
  const mediaId = rawMediaId.replace(/^db-/, '');
  const rawUserId = String(isObj ? (videoIdOrPayload.userId || videoIdOrPayload.email || '') : (user?.email || user?.userId || user?.accountId || '')).trim();
  const userId = rawUserId.includes('@') ? rawUserId.toLowerCase() : rawUserId;
  const userName = isObj ? (videoIdOrPayload.userName || videoIdOrPayload.name) : (user?.name || user?.username);
  const userAvatar = isObj ? (videoIdOrPayload.userAvatar || videoIdOrPayload.avatarUrl || '') : (user?.profileImage || '');
  const isBookmark = isObj ? (typeof videoIdOrPayload.bookmark === 'boolean' ? videoIdOrPayload.bookmark : true) : (typeof bookmarkArg === 'boolean' ? bookmarkArg : true);
  const baselineSaves =
    isObj && typeof videoIdOrPayload.baselineSaves === 'number' && Number.isFinite(videoIdOrPayload.baselineSaves)
      ? Math.max(0, videoIdOrPayload.baselineSaves)
      : undefined;
  const wasBaselineSaved = isObj && videoIdOrPayload.wasBaselineSaved === true;

  if (!userId || !mediaId) {
    return { success: false, mediaId, videoId: mediaId, isBookmarked: isBookmark, fromFallback: true };
  }

  const cache = getUserSocialCache(userId);
  cache.saved = cache.saved || {};
  cache.saved[mediaId] = isBookmark;
  cache.saved[`db-${mediaId}`] = isBookmark;
  if (rawMediaId) cache.saved[rawMediaId] = isBookmark;
  saveUserSocialCache(userId, cache);

  const actorHints = [
    userId,
    isObj ? videoIdOrPayload.email : user?.email,
    isObj ? videoIdOrPayload.uid : user?.uid,
    isObj ? videoIdOrPayload.mastiBaseUserId : user?.mastiBaseUserId,
  ].filter(Boolean) as string[];
  const userApiKey = await ensureMastiBaseApiKeyForUser(actorHints).catch(() =>
    resolveMastiBaseApiKeyForUser(actorHints),
  );

  let serverSavesCount: number | undefined;
  if (!isNativeCapacitorApp()) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      try {
        const localRes = await fetch('/api/social/bookmark', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(userApiKey ? { 'x-user-api-key': userApiKey } : {}),
          },
          ...(controller ? { signal: controller.signal } : {}),
          body: JSON.stringify({
            videoId: mediaId,
            userId,
            isBookmark,
            ...(baselineSaves !== undefined ? { baselineSaves } : {}),
            ...(wasBaselineSaved ? { wasBaselineSaved: true } : {}),
            skipUpstream: true,
          }),
        });
        if (localRes.ok) {
          const localData = await localRes.json().catch(() => null);
          if (localData?.success && typeof localData.savesCount === 'number' && Number.isFinite(localData.savesCount)) {
            serverSavesCount = Math.max(0, localData.savesCount, isBookmark ? 1 : 0);
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {}
  }

  try {
    const res = await fetch(`${API_BASE}/api/v1/social/bookmark`, {
      method: 'POST',
      headers: {
        'x-api-key': userApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mediaId,
        userId,
        ...(userName ? { userName } : {}),
        ...(userAvatar ? { userAvatar } : {}),
        isBookmark,
      }),
    });
    const data = await res.json();
    if (data && data.success) {
      const normalized = normalizeMastiBaseActionResponse(data);
      const upstreamSaved = normalized.isBookmarked;
      const upstreamCount =
        typeof normalized.savesCount === 'number' && Number.isFinite(normalized.savesCount)
          ? Math.max(0, normalized.savesCount)
          : undefined;
      const safeSavesCount =
        serverSavesCount !== undefined
          ? serverSavesCount
          : upstreamSaved === isBookmark && upstreamCount !== undefined && (!isBookmark || upstreamCount >= 1)
            ? upstreamCount
            : undefined;
      return {
        ...normalized,
        mediaId,
        videoId: mediaId,
        isBookmarked: isBookmark,
        ...(safeSavesCount !== undefined ? { savesCount: safeSavesCount } : { savesCount: undefined }),
        fromFallback: safeSavesCount === undefined,
      };
    }
  } catch (err) {
    console.warn('[MastiBase API] Bookmark sync failed:', err);
  }
  return {
    success: true,
    mediaId,
    videoId: mediaId,
    isBookmarked: isBookmark,
    ...(serverSavesCount !== undefined ? { savesCount: serverSavesCount, fromFallback: false } : { fromFallback: true }),
  };
};

export const shareMastiBaseVideo = async (videoIdOrPayload: any, platformArg = 'direct', user?: any) => {
  const isObj = typeof videoIdOrPayload === 'object' && videoIdOrPayload !== null;
  const rawMediaId = String(isObj ? (videoIdOrPayload.mediaId || videoIdOrPayload.videoId || videoIdOrPayload.id) : videoIdOrPayload).trim();
  const mediaId = rawMediaId.replace(/^db-/, '');
  const rawUserId = String(isObj ? (videoIdOrPayload.userId || videoIdOrPayload.email || '') : (user?.email || user?.userId || user?.accountId || '')).trim();
  const userId = rawUserId.includes('@') ? rawUserId.toLowerCase() : rawUserId;
  const userName = isObj ? (videoIdOrPayload.userName || videoIdOrPayload.name || '') : (user?.name || user?.username || '');
  const userAvatar = isObj ? (videoIdOrPayload.userAvatar || videoIdOrPayload.avatarUrl || '') : (user?.profileImage || '');
  const platform = isObj ? (videoIdOrPayload.platform || 'direct') : platformArg;
  const baselineShares =
    isObj && typeof videoIdOrPayload.baselineShares === 'number' && Number.isFinite(videoIdOrPayload.baselineShares)
      ? Math.max(0, videoIdOrPayload.baselineShares)
      : undefined;

  if (!userId || !mediaId) {
    return { success: false, mediaId, videoId: mediaId, fromFallback: true };
  }

  const cache = getUserSocialCache(userId);
  cache.shares = cache.shares || {};
  cache.shares[mediaId] = (cache.shares[mediaId] || 0) + 1;
  saveUserSocialCache(userId, cache);

  const actorHints = [
    userId,
    isObj ? videoIdOrPayload.email : user?.email,
    isObj ? videoIdOrPayload.uid : user?.uid,
    isObj ? videoIdOrPayload.mastiBaseUserId : user?.mastiBaseUserId,
  ].filter(Boolean) as string[];
  const userApiKey = await ensureMastiBaseApiKeyForUser(actorHints).catch(() =>
    resolveMastiBaseApiKeyForUser(actorHints),
  );

  let serverSharesCount: number | undefined;
  if (!isNativeCapacitorApp()) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
      try {
        const localRes = await fetch('/api/social/share', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(userApiKey ? { 'x-user-api-key': userApiKey } : {}),
          },
          ...(controller ? { signal: controller.signal } : {}),
          body: JSON.stringify({
            videoId: mediaId,
            userId,
            platform,
            ...(baselineShares !== undefined ? { baselineShares } : {}),
            skipUpstream: true,
          }),
        });
        if (localRes.ok) {
          const localData = await localRes.json().catch(() => null);
          if (localData?.success && typeof localData.sharesCount === 'number' && Number.isFinite(localData.sharesCount)) {
            serverSharesCount = Math.max(1, localData.sharesCount);
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {}
  }

  try {
    const res = await fetch(`${API_BASE}/api/v1/social/share`, {
      method: 'POST',
      headers: {
        'x-api-key': userApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mediaId,
        userId,
        ...(userName ? { userName } : {}),
        ...(userAvatar ? { userAvatar } : {}),
        platform,
      }),
    });
    const data = await res.json();
    if (data && data.success) {
      const normalized = normalizeMastiBaseActionResponse(data);
      const upstreamShares =
        typeof normalized.sharesCount === 'number' && Number.isFinite(normalized.sharesCount)
          ? Math.max(0, normalized.sharesCount)
          : undefined;
      const resolvedShares =
        serverSharesCount !== undefined && upstreamShares !== undefined
          ? Math.max(serverSharesCount, upstreamShares)
          : (serverSharesCount ?? upstreamShares);
      return {
        ...normalized,
        success: true,
        mediaId,
        videoId: mediaId,
        ...(resolvedShares !== undefined ? { sharesCount: resolvedShares } : {}),
        fromFallback: false,
      };
    }
  } catch (err) {
    console.warn('[MastiBase API] Share sync failed:', err);
  }
  return {
    success: true,
    mediaId,
    videoId: mediaId,
    ...(serverSharesCount !== undefined ? { sharesCount: serverSharesCount, fromFallback: false } : { fromFallback: true }),
  };
};

export const deleteMastiBaseVideo = async (
  videoId: string,
  options?: { userId?: string | null; userEmail?: string | null; videoUrl?: string | null },
) => {
  const rawId = String(videoId || '').trim();
  const cleanId = rawId.replace(/^db-/, '');
  saveLocalDeletedVideoIds([rawId, cleanId, cleanId ? `db-${cleanId}` : '', options?.videoUrl]);

  let serverMastiBaseDeleted = false;
  try {
    const serverRes = await fetch('/api/videos/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: cleanId || rawId,
        mediaId: cleanId || rawId,
        videoUrl: options?.videoUrl || undefined,
        userId: options?.userId || undefined,
        userEmail: options?.userEmail || undefined,
      }),
    });
    const serverData = await serverRes.json().catch(() => null);
    serverMastiBaseDeleted = Boolean(serverData?.mastiBaseDeleted);
  } catch (err) {
    console.warn('[MastiBase API] Server delete proxy warning:', err);
  }

  let clientMastiBaseDeleted = serverMastiBaseDeleted;
  if (cleanId && !serverMastiBaseDeleted) {
    const queryParts: string[] = [];
    if (options?.userId) queryParts.push(`userId=${encodeURIComponent(options.userId)}`);
    if (options?.userEmail) queryParts.push(`userEmail=${encodeURIComponent(options.userEmail)}`);
    const qs = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
    const body = JSON.stringify({
      id: cleanId,
      mediaId: cleanId,
      videoId: cleanId,
      ...(options?.userId ? { userId: options.userId } : {}),
      ...(options?.userEmail ? { userEmail: options.userEmail } : {}),
    });
    const directEndpoints = [
      `${API_BASE}/api/v1/media/${encodeURIComponent(cleanId)}${qs}`,
      `${API_BASE}/api/videos/${encodeURIComponent(cleanId)}${qs}`,
      `${API_BASE}/api/v1/videos/${encodeURIComponent(cleanId)}${qs}`,
    ];
    try {
      const results = await Promise.all(
        directEndpoints.map(async (ep) => {
          try {
            const res = await fetch(ep, {
              method: 'DELETE',
              headers: apiHeadersForUser([options?.userEmail, options?.userId]),
              body,
            });
            return res.ok;
          } catch {
            return false;
          }
        }),
      );
      clientMastiBaseDeleted = results.some(Boolean);
    } catch {}
  }

  return {
    success: true,
    videoId: cleanId || rawId,
    mastiBaseDeleted: clientMastiBaseDeleted,
  };
};

export const getMastiBaseBookmarks = async (emailOrId: string) => {
  const cleanUser = String(emailOrId || '').trim();
  if (!cleanUser) return [];
  const combinedMap = new Map<string, any>();
  const addBookmarkItem = (item: any) => {
    const rawId = String(item?.id || item?.mediaId || item?.videoId || '').trim();
    const cleanId = rawId.replace(/^db-/, '');
    if (!cleanId) return;
    if (!combinedMap.has(cleanId)) {
      combinedMap.set(cleanId, { ...item, id: rawId || cleanId });
    }
  };
  try {
    const userApiKey = await ensureMastiBaseApiKeyForUser([cleanUser]).catch(() =>
      resolveMastiBaseApiKeyForUser([cleanUser]),
    );
    const res = await fetch(`${API_BASE}/api/v1/social/bookmarks/${encodeURIComponent(cleanUser)}?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'x-api-key': userApiKey,
        'Content-Type': 'application/json',
      },
    });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.bookmarks)) {
      data.bookmarks.forEach(addBookmarkItem);
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch bookmarks:', err);
  }
  if (!isNativeCapacitorApp()) {
    try {
      const localRes = await fetch(`/api/social/bookmarks/${encodeURIComponent(cleanUser.toLowerCase())}?_t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (localRes.ok) {
        const localData = await localRes.json().catch(() => null);
        if (localData?.success && Array.isArray(localData.bookmarks)) {
          localData.bookmarks.forEach(addBookmarkItem);
        }
      }
    } catch {}
  }
  return Array.from(combinedMap.values());
};

const ADMOB_CONFIG_STORAGE_KEY = '@masti_admob_config_v1';
const MASTIBASE_DEFAULT_ADMOB_APP_ID = 'ca-app-pub-2157984710551814~4141673875';
const MASTIBASE_DEFAULT_BANNER_UNIT_ID = 'ca-app-pub-2157984710551814/9226479590';
const MASTIBASE_DEFAULT_INTERSTITIAL_UNIT_ID = 'ca-app-pub-2157984710551814/5965891433';
const MASTIBASE_DEFAULT_REWARDED_UNIT_ID = 'ca-app-pub-2157984710551814/9602204914';
const MASTIBASE_DEFAULT_NATIVE_UNIT_ID = 'ca-app-pub-2157984710551814/8253464229';
const GOOGLE_TEST_ADMOB_APP_ID = 'ca-app-pub-3940256099942544~3347511713';
const GOOGLE_TEST_BANNER_UNIT_ID = 'ca-app-pub-3940256099942544/6300978111';
const GOOGLE_TEST_INTERSTITIAL_UNIT_ID = 'ca-app-pub-3940256099942544/1033173712';
const GOOGLE_TEST_REWARDED_UNIT_ID = 'ca-app-pub-3940256099942544/5224354917';
const GOOGLE_TEST_NATIVE_UNIT_ID = 'ca-app-pub-3940256099942544/2247696110';

export const isGoogleTestAdUnitId = (value?: string | null): boolean =>
  /^ca-app-pub-3940256099942544(\/|$|~)/.test(String(value || '').trim());

const normalizeMastiBaseAdsConfig = (raw: any): MastiBaseAdsConfig => {
  const payload = raw?.data && typeof raw.data === 'object' ? raw.data : raw || {};
  const globalAdsEnabled = Boolean(
    payload.isAdMobEnabled ?? payload.globalAdsEnabled ?? payload.enabled ?? true,
  );
  const rawTestFlag = Boolean(
    payload.rawTestMode ?? payload.testMode ?? payload.testAdsEnabled ?? false,
  );
  const parsedFreq = Number(
    payload.adFrequency ?? payload.interstitialFrequency ?? payload.reelsAdFrequency ?? 4,
  );
  const adFrequency = Number.isFinite(parsedFreq) && parsedFreq >= 1 ? Math.floor(parsedFreq) : 4;
  const parsedBannerFreq = Number(payload.bannerFrequency ?? adFrequency);
  const bannerFrequency =
    Number.isFinite(parsedBannerFreq) && parsedBannerFreq >= 1
      ? Math.floor(parsedBannerFreq)
      : adFrequency;

  const cleanUnit = (value: any, testFallback: string) => {
    const str = typeof value === 'string' ? value.trim() : '';
    if (str) return str;
    return rawTestFlag ? testFallback : '';
  };

  const appId = cleanUnit(payload.appId, GOOGLE_TEST_ADMOB_APP_ID);
  const bannerAdUnitId = cleanUnit(payload.bannerAdUnitId, GOOGLE_TEST_BANNER_UNIT_ID);
  const interstitialAdUnitId = cleanUnit(payload.interstitialAdUnitId, GOOGLE_TEST_INTERSTITIAL_UNIT_ID);
  const rewardedAdUnitId = cleanUnit(payload.rewardedAdUnitId, GOOGLE_TEST_REWARDED_UNIT_ID);
  const nativeAdUnitId = cleanUnit(payload.nativeAdUnitId, GOOGLE_TEST_NATIVE_UNIT_ID);

  // Whenever MastiBase provides real publisher AdMob unit IDs (not Google's 3940256099942544 sample IDs),
  // request the real live units first; rawTestMode preserves whether MastiBase permits test fallback on No Fill.
  const hasRealLiveUnits = [
    nativeAdUnitId,
    interstitialAdUnitId,
    bannerAdUnitId,
    rewardedAdUnitId,
  ].some((id) => Boolean(id) && !isGoogleTestAdUnitId(id));
  const testAdsEnabled = hasRealLiveUnits ? false : rawTestFlag;

  const rawTheme = payload.theme && typeof payload.theme === 'object' ? payload.theme : undefined;
  const theme: MastiBaseRemoteTheme | undefined = rawTheme
    ? {
        iconStyle: typeof rawTheme.iconStyle === 'string' ? rawTheme.iconStyle : undefined,
        fontFamily: typeof rawTheme.fontFamily === 'string' ? rawTheme.fontFamily : undefined,
        isDarkMode: typeof rawTheme.isDarkMode === 'boolean' ? rawTheme.isDarkMode : undefined,
        layoutType: typeof rawTheme.layoutType === 'string' ? rawTheme.layoutType : undefined,
        borderRadius: Number.isFinite(Number(rawTheme.borderRadius))
          ? Number(rawTheme.borderRadius)
          : undefined,
        cameraEngine: typeof rawTheme.cameraEngine === 'string' ? rawTheme.cameraEngine : undefined,
        primaryColor: typeof rawTheme.primaryColor === 'string' ? rawTheme.primaryColor : undefined,
        secondaryColor:
          typeof rawTheme.secondaryColor === 'string' ? rawTheme.secondaryColor : undefined,
      }
    : undefined;

  return {
    enabled: globalAdsEnabled,
    globalAdsEnabled,
    testAdsEnabled,
    rawTestMode: rawTestFlag,
    appId,
    bannerAdUnitId,
    interstitialAdUnitId,
    rewardedAdUnitId,
    nativeAdUnitId,
    adFrequency,
    bannerFrequency,
    interstitialFrequency: adFrequency,
    isUploadAllowed: payload.isUploadAllowed !== false,
    isMaintenanceMode: Boolean(payload.isMaintenanceMode),
    isVerificationEnabled: payload.isVerificationEnabled !== false,
    isMonetizationEnabled: payload.isMonetizationEnabled !== false,
    isVirtualGiftingEnabled: Boolean(payload.isVirtualGiftingEnabled),
    isSubscriptionsEnabled: Boolean(payload.isSubscriptionsEnabled),
    isBadgesEnabled: Boolean(payload.isBadgesEnabled),
    minWithdrawalAmount: Number.isFinite(Number(payload.minWithdrawalAmount))
      ? Number(payload.minWithdrawalAmount)
      : undefined,
    earningRatePer1000Views: Number.isFinite(Number(payload.earningRatePer1000Views))
      ? Number(payload.earningRatePer1000Views)
      : undefined,
    announcementText:
      typeof payload.announcementText === 'string' ? payload.announcementText.trim() : '',
    theme,
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : undefined,
  };
};

export const getMastiBaseAdsConfig = async (): Promise<MastiBaseAdsConfig> => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/admob`, {
      headers: apiHeaders(),
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      if (data) {
        const normalized = normalizeMastiBaseAdsConfig(data);
        try {
          localStorage.setItem(ADMOB_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
        } catch {}
        return normalized;
      }
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch AdMob config:', err);
  }

  try {
    const cachedRaw = localStorage.getItem(ADMOB_CONFIG_STORAGE_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (cached && typeof cached === 'object') {
        return normalizeMastiBaseAdsConfig(cached);
      }
    }
  } catch {}

  return normalizeMastiBaseAdsConfig({
    isAdMobEnabled: true,
    isVerificationEnabled: true,
    isMonetizationEnabled: true,
    testMode: false,
    adFrequency: 4,
    appId: MASTIBASE_DEFAULT_ADMOB_APP_ID,
    bannerAdUnitId: MASTIBASE_DEFAULT_BANNER_UNIT_ID,
    interstitialAdUnitId: MASTIBASE_DEFAULT_INTERSTITIAL_UNIT_ID,
    rewardedAdUnitId: MASTIBASE_DEFAULT_REWARDED_UNIT_ID,
    nativeAdUnitId: MASTIBASE_DEFAULT_NATIVE_UNIT_ID,
  });
};

export const getMastiBaseMonetization = async (emailOrCandidates: string | string[]) => {
  const candidates = Array.from(
    new Set(
      (Array.isArray(emailOrCandidates) ? emailOrCandidates : [emailOrCandidates])
        .map((value) => String(value ?? '').trim())
        .filter((value) => Boolean(value) && !/^(newuser|user|usr_anonymous|anonymous)$/i.test(value.replace(/^@+/, ''))),
    ),
  );

  for (const identifier of candidates) {
    try {
      const res = await fetch(`${API_BASE}/api/v1/social/monetization/${encodeURIComponent(identifier)}`, {
        headers: apiHeaders(),
        cache: 'no-store',
      });
      if (!res.ok) continue;
      const raw = await res.json().catch(() => null);
      if (!raw || raw.success === false) continue;

      const nested = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : {};
      const monObj = raw.monetization && typeof raw.monetization === 'object' ? raw.monetization : {};
      const merged = { ...monObj, ...nested, ...raw };
      const parsedEnabled = parseMastiBaseMonetizationFlag(merged);
      const isEnabled = parsedEnabled === true;
      const walletBalance = Number(
        merged.availableBalance ??
          merged.available ??
          merged.walletBalance ??
          merged.balance ??
          0,
      ) || 0;
      const totalEarnings = Number(
        merged.totalEarnings ??
          merged.totalEarned ??
          merged.lifetimeEarnings ??
          merged.total ??
          0,
      ) || 0;
      const pendingBalance = Number(merged.pendingBalance ?? merged.pending ?? 0) || 0;
      const rpm = Number(merged.rpm ?? merged.ratePerThousandViews ?? 0) || 0;
      const monetizationStatus = String(
        merged.monetizationStatus ??
          merged.appSyncStatus ??
          (isEnabled ? 'active' : 'disabled'),
      ).trim().toLowerCase();

      return {
        ...merged,
        data: raw.data ?? merged,
        monetization: raw.monetization ?? monObj,
        success: true,
        isEnabled,
        monetizationEnabled: isEnabled,
        monetizationStatus,
        appSyncStatus: merged.appSyncStatus ?? (isEnabled ? 'MONETIZED_ACTIVE' : 'MONETIZED_DISABLED'),
        statusMessage: String(merged.statusMessage || '').trim(),
        isAdMobOnly: Boolean(merged.isAdMobOnly ?? !isEnabled),
        viewfundEnabled: isEnabled,
        eligibleForPayout: isEnabled,
        coins: Math.round(walletBalance * 10),
        diamonds: Math.round(walletBalance / 2),
        estimatedEarningsInr: walletBalance,
        walletBalance,
        availableBalance: walletBalance,
        pendingBalance,
        minPayoutAmount: Number(merged.minWithdrawalAmount ?? merged.minPayoutAmount ?? 500) || 500,
        totalEarnings,
        rpm,
        totalViews: Number(merged.totalViews ?? 0) || 0,
        monetizedViews: Number(merged.monetizedViews ?? 0) || 0,
        currency: String(merged.currency || 'INR'),
      };
    } catch (err) {
      console.warn('[MastiBase API] Could not load monetization:', err);
    }
  }

  return {
    success: false,
    isEnabled: false,
    monetizationEnabled: false,
    monetizationStatus: 'disabled',
    appSyncStatus: 'MONETIZED_DISABLED',
    statusMessage: '',
    isAdMobOnly: true,
    viewfundEnabled: false,
    coins: 0,
    diamonds: 0,
    estimatedEarningsInr: 0,
    walletBalance: 0,
    availableBalance: 0,
    pendingBalance: 0,
    eligibleForPayout: false,
    minPayoutAmount: 500,
    totalEarnings: 0,
    rpm: 0,
    totalViews: 0,
    monetizedViews: 0,
    currency: 'INR',
  };
};

export const requestMastiBasePayout = async (accountIdOrPayload: any, amount?: number, details?: any) => {
  const isObj = typeof accountIdOrPayload === 'object' && accountIdOrPayload !== null;
  const accountId = isObj ? (accountIdOrPayload.userId || accountIdOrPayload.email) : accountIdOrPayload;
  const payoutAmount = isObj ? (accountIdOrPayload.amount ?? 0) : (amount ?? 0);
  const payoutDetails = isObj ? accountIdOrPayload : details;
  const method = payoutDetails?.accountNumber ? 'bank' : 'upi';
  const accountInfo = method === 'bank' ? JSON.stringify(payoutDetails) : (payoutDetails?.upiId || payoutDetails?.accountNumber || 'user@ybl');

  const res = await fetch(`${API_BASE}/api/v1/social/monetization/payout`, {
    method: 'POST',
    headers: apiHeaders(),
    body: JSON.stringify({ userId: accountId, amount: payoutAmount, method, accountInfo, ...(isObj ? accountIdOrPayload : {}) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    throw new Error(
      data?.error ||
        data?.message ||
        `Payout request rejected by MastiBase (HTTP ${res.status}).`,
    );
  }
  return data;
};

const DEFAULT_INBOX_NOTIFICATIONS: any[] = [];

const READ_NOTIF_IDS_STORAGE_KEY = '@masti_read_notif_ids_v1';

export const getLocalReadNotificationIds = (): Set<string> => {
  try {
    const raw = localStorage.getItem(READ_NOTIF_IDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
};

export const markLocalReadNotificationIds = (ids: string[]) => {
  if (!Array.isArray(ids) || ids.length === 0) return;
  try {
    const existing = getLocalReadNotificationIds();
    ids.forEach((id) => {
      const s = String(id || '').trim();
      if (s) existing.add(s);
    });
    const trimmed = Array.from(existing).slice(-1000);
    localStorage.setItem(READ_NOTIF_IDS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
};

const DISMISSED_NOTIF_IDS_STORAGE_KEY = '@masti_dismissed_notif_ids_v1';
const DISMISSED_NOTIF_SIGS_STORAGE_KEY = '@masti_dismissed_notif_sigs_v1';

export interface DismissedNotifSignature {
  type: string;
  videoId: string;
  comment: string;
  actors: string[];
  recipients?: string[];
  dismissedAt?: number;
  title?: string;
  message?: string;
}

const normalizeMbNotifKey = (val: unknown): string =>
  String(val ?? '').trim().replace(/^@+/, '').toLowerCase();

const SOCIAL_MB_NOTIF_TYPES = new Set(['like', 'comment', 'share', 'save', 'follow']);

const normalizeMbNotifType = (rawItem: any): string => {
  const t = String(rawItem?.type || rawItem?.notificationType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (t === 'bookmark' || t === 'bookmarks' || t === 'saves' || t === 'saved') return 'save';
  if (t === 'comments' || t === 'commented') return 'comment';
  if (t === 'likes' || t === 'liked') return 'like';
  if (t === 'follows' || t === 'followed') return 'follow';
  if (t === 'shares' || t === 'shared') return 'share';
  return t || 'activity';
};

const normalizeMbNotifVideoId = (val: unknown): string =>
  String(val ?? '').trim().replace(/^db-/i, '').toLowerCase();

const isVideoAssetUrl = (url: string): boolean =>
  /\.(mp4|webm|mov|m4v|m3u8)(\?|$)/i.test(String(url || '').trim());

const extractCommentTextFromMastiBaseMessage = (message: any, explicitComment?: any): string => {
  const direct = String(explicitComment || '').trim();
  if (direct) return direct;
  const msg = String(message || '').trim();
  if (!msg) return '';
  const colonIdx = msg.indexOf(':');
  const candidate = colonIdx !== -1 ? msg.slice(colonIdx + 1).trim() : msg;
  return candidate.replace(/^["'“”]|["'“”]$/g, '').trim() || msg;
};

const FAKE_ACTOR_KEY_SET = new Set([
  'all',
  'local_user',
  'user',
  'newuser',
  'new user',
  'creator',
  'you',
  'usr_anonymous',
  'anonymous',
  'masti user',
  'masti_user',
  'mastiuser',
  'masti creator',
  'masticreator',
  'someone',
  'a fan',
  'afan',
  'guest',
  'unknown',
  'default',
  'user@masti.in',
]);

export const isPlaceholderActorValue = (val: unknown): boolean => {
  const norm = String(val ?? '')
    .trim()
    .replace(/^@+(?=[^@]+$)/, '')
    .replace(/^@+/, '')
    .toLowerCase();
  if (!norm) return true;
  if (FAKE_ACTOR_KEY_SET.has(norm)) return true;
  if (/^usr_anonymous\b/.test(norm)) return true;
  return false;
};

const extractMbNotifRecipients = (rawItem: any): string[] => {
  if (!rawItem || typeof rawItem !== 'object') return [];
  const rawTokens = [
    rawItem.recipientId,
    rawItem.videoOwnerId,
    ...(Array.isArray(rawItem.recipientAliases) ? rawItem.recipientAliases : []),
  ]
    .map(normalizeMbNotifKey)
    .filter((k) => Boolean(k) && k !== 'all' && !isPlaceholderActorValue(k));
  const out = new Set<string>(rawTokens);
  rawTokens.forEach((tok) => {
    if (tok.includes('@')) {
      const local = tok.split('@')[0]?.trim();
      if (local && !isPlaceholderActorValue(local)) out.add(local);
    }
  });
  return Array.from(out);
};

const extractMbNotifActors = (rawItem: any): string[] => {
  if (!rawItem || typeof rawItem !== 'object') return [];
  const recipientSet = new Set(extractMbNotifRecipients(rawItem));
  const rawTokens = [
    rawItem.actorId,
    rawItem.senderId,
    rawItem.fromUserId,
    ...(Array.isArray(rawItem.senderAliases) ? rawItem.senderAliases : []),
    rawItem.username,
    rawItem.actorName,
    rawItem.senderName,
    rawItem.fromUserName,
    rawItem.userName,
  ]
    .map(normalizeMbNotifKey)
    .filter((k) => Boolean(k) && !isPlaceholderActorValue(k) && !/^notification-/i.test(k) && !recipientSet.has(k));

  const out = new Set<string>(rawTokens);
  rawTokens.forEach((tok) => {
    if (tok.includes('@')) {
      const local = tok.split('@')[0]?.trim();
      if (local && !isPlaceholderActorValue(local) && !recipientSet.has(local)) out.add(local);
    }
  });
  try {
    getCachedMastiBaseAliases(Array.from(out)).forEach((alias) => {
      const norm = normalizeMbNotifKey(alias);
      if (norm && !isPlaceholderActorValue(norm) && !recipientSet.has(norm)) {
        out.add(norm);
      }
    });
  } catch {}
  return Array.from(out);
};

export const buildMastiBaseNotifSignature = (rawItem: any): DismissedNotifSignature | null => {
  if (!rawItem || typeof rawItem !== 'object') return null;
  const type = normalizeMbNotifType(rawItem);
  if (type === 'chat' || type === 'direct_chat_message') return null;
  const videoId = type === 'follow' ? '' : normalizeMbNotifVideoId(rawItem.videoId || rawItem.mediaId);
  const comment = type === 'comment'
    ? extractCommentTextFromMastiBaseMessage(rawItem.message, rawItem.comment)
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    : '';
  const actors = extractMbNotifActors(rawItem);
  const recipients = extractMbNotifRecipients(rawItem);
  const title = String(rawItem.title || '').trim().toLowerCase();
  const message = String(rawItem.message || '').trim().toLowerCase();
  const isNonSocial = !SOCIAL_MB_NOTIF_TYPES.has(type);
  if (actors.length === 0 && !title && !message && !comment) return null;
  return {
    type,
    videoId,
    comment,
    actors,
    ...(recipients.length > 0 ? { recipients } : {}),
    ...(isNonSocial ? { title, message } : {}),
  };
};

export const getLocalDismissedNotificationIds = (): Set<string> => {
  try {
    const raw = localStorage.getItem(DISMISSED_NOTIF_IDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.map((v) => String(v || '').trim().replace(/^fs_/, '')).filter(Boolean))
      : new Set();
  } catch {
    return new Set();
  }
};

export const markLocalDismissedNotificationIds = (ids: string[]) => {
  if (!Array.isArray(ids) || ids.length === 0) return;
  try {
    const existing = getLocalDismissedNotificationIds();
    ids.forEach((id) => {
      const raw = String(id || '').trim();
      const s = raw.replace(/^fs_/, '');
      if (s) existing.add(s);
    });
    const trimmed = Array.from(existing).slice(-2000);
    localStorage.setItem(DISMISSED_NOTIF_IDS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
};

export const getLocalDismissedNotificationSignatures = (): DismissedNotifSignature[] => {
  try {
    const raw = localStorage.getItem(DISMISSED_NOTIF_SIGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s === 'object') : [];
  } catch {
    return [];
  }
};

export const markLocalDismissedNotificationSignatures = (items: any[]) => {
  if (!Array.isArray(items) || items.length === 0) return;
  try {
    const existing = getLocalDismissedNotificationSignatures();
    const dismissedAtNow = Date.now();
    for (const item of items) {
      const sig = buildMastiBaseNotifSignature(item);
      if (!sig) continue;
      const dup = existing.find((e) => {
        if (e.type !== sig.type) return false;
        if (sig.type !== 'follow' && e.videoId !== sig.videoId) return false;
        if (sig.type === 'comment' && e.comment !== sig.comment) return false;
        if (sig.title !== undefined && (e.title !== sig.title || e.message !== sig.message)) return false;
        if (
          Array.isArray(e.recipients) &&
          e.recipients.length > 0 &&
          Array.isArray(sig.recipients) &&
          sig.recipients.length > 0 &&
          !sig.recipients.some((r) => e.recipients!.includes(r))
        ) {
          return false;
        }
        if (sig.actors.length === 0 || !Array.isArray(e.actors) || e.actors.length === 0) {
          return sig.actors.length === 0 && (!e.actors || e.actors.length === 0);
        }
        return sig.actors.some((a) => e.actors.includes(a));
      });
      if (dup) {
        dup.actors = Array.from(new Set([...(dup.actors || []), ...sig.actors]));
        if (Array.isArray(sig.recipients) && sig.recipients.length > 0) {
          dup.recipients = Array.from(new Set([...(dup.recipients || []), ...sig.recipients]));
        }
        dup.dismissedAt = dismissedAtNow;
      } else {
        existing.push({ ...sig, dismissedAt: dismissedAtNow });
      }
    }
    localStorage.setItem(DISMISSED_NOTIF_SIGS_STORAGE_KEY, JSON.stringify(existing.slice(-2000)));
  } catch {}
};

export const isMastiBaseNotificationDismissed = (
  rawItem: any,
  dismissedIdsSet?: Set<string>,
  dismissedSigs?: DismissedNotifSignature[],
): boolean => {
  if (!rawItem || typeof rawItem !== 'object') return false;
  const ids = dismissedIdsSet || getLocalDismissedNotificationIds();
  const candidateIds = [
    rawItem.notificationId,
    rawItem.id,
    rawItem._id,
    ...(Array.isArray(rawItem._mergedIds) ? rawItem._mergedIds : []),
  ]
    .map((v) => String(v || '').trim().replace(/^fs_/, ''))
    .filter((v) => Boolean(v) && v !== 'undefined' && v !== 'null');
  if (candidateIds.some((id) => ids.has(id))) return true;

  const sig = buildMastiBaseNotifSignature(rawItem);
  if (!sig) return false;
  const sigs = dismissedSigs || getLocalDismissedNotificationSignatures();
  const isNonSocial = !SOCIAL_MB_NOTIF_TYPES.has(sig.type);
  const createdAtMs = Date.parse(String(rawItem.createdAt || '')) || 0;
  return sigs.some((s) => {
    if (!s || s.type !== sig.type) return false;
    if (typeof s.dismissedAt === 'number' && createdAtMs > s.dismissedAt + 1500) {
      return false;
    }
    if (isNonSocial) {
      if (sig.title || sig.message) {
        return s.title === sig.title && s.message === sig.message;
      }
      if (sig.comment && s.comment !== sig.comment) return false;
      return sig.actors.length > 0 && Array.isArray(s.actors) && sig.actors.some((a) => s.actors.includes(a));
    }
    if (sig.type !== 'follow' && s.videoId !== sig.videoId) return false;
    if (sig.type === 'comment' && s.comment !== sig.comment) return false;
    if (
      Array.isArray(s.recipients) &&
      s.recipients.length > 0 &&
      Array.isArray(sig.recipients) &&
      sig.recipients.length > 0 &&
      !sig.recipients.some((r) => s.recipients!.includes(r))
    ) {
      return false;
    }
    if (sig.actors.length === 0 || !Array.isArray(s.actors) || s.actors.length === 0) return false;
    return sig.actors.some((a) => s.actors.includes(a));
  });
};

export const preserveMastiBaseNotificationsLocally = (
  ownerAliases: string[],
  items: any[],
) => {
  if (typeof localStorage === 'undefined' || !Array.isArray(ownerAliases) || !Array.isArray(items)) return;
  const dismissedIds = getLocalDismissedNotificationIds();
  const dismissedSigs = getLocalDismissedNotificationSignatures();
  const safeItems = items.filter((item) => item && !isMastiBaseNotificationDismissed(item, dismissedIds, dismissedSigs));
  if (safeItems.length === 0) return;
  ownerAliases.forEach((alias) => {
    const clean = normalizeMbNotifKey(alias);
    if (!clean || isPlaceholderActorValue(clean)) return;
    try {
      const key = `@masti_notifs_${clean}`;
      const existingRaw = localStorage.getItem(key);
      const existing: any[] = existingRaw ? JSON.parse(existingRaw) : [];
      const mergedMap = new Map<string, any>();
      (Array.isArray(existing) ? existing : []).forEach((it) => {
        if (!it || isMastiBaseNotificationDismissed(it, dismissedIds, dismissedSigs)) return;
        const id = String(it.notificationId || it.id || '').trim().replace(/^fs_/, '');
        if (id) mergedMap.set(id, { ...it, id, notificationId: id });
      });
      safeItems.forEach((it) => {
        const id = String(it.notificationId || it.id || '').trim().replace(/^fs_/, '');
        if (id) mergedMap.set(id, { ...it, id, notificationId: id });
      });
      localStorage.setItem(key, JSON.stringify(Array.from(mergedMap.values()).slice(0, 100)));
    } catch {}
  });
};

export const getMastiBaseNotifications = async (ownerId?: string) => {
  const rawQueryId = String(ownerId || '').trim().replace(/^@+/, '');
  const cleanId = rawQueryId.toLowerCase();
  if (!cleanId) return [];

  const list: any[] = [];
  const seenIds = new Set<string>();
  const localReadIds = getLocalReadNotificationIds();
  const localDismissedIds = getLocalDismissedNotificationIds();
  const localDismissedSigs = getLocalDismissedNotificationSignatures();

  const normalizeKey = (v: any) => String(v || '').trim().toLowerCase().replace(/^@+/, '');

  const upsertItem = (raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    const rawType = String(raw.type || '').trim().toLowerCase();
    // Direct chat notifications belong in the chat conversations list, not activity rows
    if (rawType === 'chat' || rawType === 'direct_chat_message') return;

    const normalizedType = rawType === 'bookmark' ? 'save' : (rawType || 'activity');
    const nestedActorObj =
      (raw.actor && typeof raw.actor === 'object' ? raw.actor : null) ||
      (raw.sender && typeof raw.sender === 'object' ? raw.sender : null) ||
      (raw.fromUser && typeof raw.fromUser === 'object' ? raw.fromUser : null);

    const actorIdCandidates = [
      raw.actorId,
      raw.senderId,
      raw.fromUserId,
      raw.actorUsername,
      raw.senderUsername,
      raw.actorEmail,
      raw.senderEmail,
      raw.username,
      raw.userName,
      nestedActorObj?.id,
      nestedActorObj?.mastiBaseUserId,
      nestedActorObj?.email,
      nestedActorObj?.username,
      nestedActorObj?.userName,
      nestedActorObj?.userId,
      ...(Array.isArray(raw.senderAliases) ? raw.senderAliases : []),
    ]
      .map((v) => String(v || '').trim())
      .filter((v) => v && !isPlaceholderActorValue(v));

    const actorIdRaw = actorIdCandidates[0] || '';
    const normActor = normalizeKey(actorIdRaw);
    const rawActorNameCandidate = String(
      raw.actorName ||
        raw.senderName ||
        raw.fromUserName ||
        raw.actorUsername ||
        raw.senderUsername ||
        raw.username ||
        raw.userName ||
        nestedActorObj?.name ||
        nestedActorObj?.username ||
        nestedActorObj?.userName ||
        '',
    ).trim();
    const actorNameRaw = !isPlaceholderActorValue(rawActorNameCandidate) ? rawActorNameCandidate : '';

    // Strict real-user check: drop usr_anonymous / Masti User / Someone / A Fan / unattributed fake rows
    if (!actorIdRaw && !actorNameRaw) return;
    if (normActor && normActor === cleanId) return;

    const rawId = String(raw.notificationId || raw.id || raw._id || '').trim().replace(/^fs_/, '');
    const id =
      rawId ||
      `mb_${normalizedType}_${normActor || normalizeKey(actorNameRaw)}_${String(raw.mediaId || raw.videoId || '').trim()}_${String(raw.createdAt || '').trim()}`;
    if (!id || seenIds.has(id) || isMastiBaseNotificationDismissed({ ...raw, id, notificationId: id }, localDismissedIds, localDismissedSigs)) return;

    const fallbackHandleFromId = actorIdRaw.includes('@')
      ? `@${actorIdRaw.split('@')[0]}`
      : (actorIdRaw.startsWith('@') ? actorIdRaw : `@${actorIdRaw}`);
    const displayFromId = actorIdRaw
      ? (actorIdRaw.includes('@') && actorNameRaw
          ? (actorNameRaw.startsWith('@') ? actorNameRaw : `@${actorNameRaw}`)
          : fallbackHandleFromId)
      : (actorNameRaw.startsWith('@') ? actorNameRaw : `@${actorNameRaw}`);

    const cleanAvatar = normalizeMastiAvatarUrl(
      raw.actorAvatar ||
        raw.senderAvatar ||
        raw.fromProfilePic ||
        raw.avatar ||
        raw.profilePic ||
        nestedActorObj?.avatarUrl ||
        nestedActorObj?.profileImage ||
        nestedActorObj?.avatar ||
        '',
    );
    const rawThumb = String(raw.mediaThumbnail || raw.videoThumbnail || '').trim();
    const videoThumbnail = rawThumb && !isVideoAssetUrl(rawThumb) ? rawThumb : '';
    const recipientVal = normalizeKey(raw.recipientId || raw.userId || raw.videoOwnerId) || cleanId;
    const recipientAliases = Array.from(
      new Set(
        [
          recipientVal,
          cleanId,
          normalizeKey(raw.userId),
          normalizeKey(raw.videoOwnerId),
          ...(Array.isArray(raw.recipientAliases) ? raw.recipientAliases.map(normalizeKey) : []),
        ].filter(Boolean),
      ),
    );
    const senderAliases = Array.from(
      new Set(
        [
          normActor,
          normalizeKey(actorNameRaw),
          ...actorIdCandidates.map(normalizeKey),
        ].filter((k) => Boolean(k) && !isPlaceholderActorValue(k)),
      ),
    );
    if (senderAliases.length === 0) return;

    const commentVal =
      normalizedType === 'comment'
        ? extractCommentTextFromMastiBaseMessage(raw.message, raw.comment)
        : String(raw.comment || '');
    const isRead = Boolean(raw.isRead || raw.read || localReadIds.has(id));

    const isAdminActor = isMasterCreatorAdminIdentity(
      actorIdRaw,
      actorNameRaw,
      ...actorIdCandidates,
    );
    const finalActorName = isAdminActor
      ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
      : (actorNameRaw || displayFromId);
    const finalActorHandle = isAdminActor
      ? MASTER_CREATOR_ADMIN_HANDLE
      : displayFromId;
    const finalActorAvatar = isAdminActor
      ? resolveMasterAdminAvatar(cleanAvatar)
      : cleanAvatar;

    seenIds.add(id);
    const { userId: _rawRecipientUserId, ...rawWithoutRecipientUserId } = raw;
    list.push({
      ...rawWithoutRecipientUserId,
      notificationId: id,
      id,
      type: normalizedType,
      recipientId: recipientVal,
      recipientAliases,
      videoOwnerId: raw.videoOwnerId ? String(raw.videoOwnerId) : recipientVal,
      actorId: isAdminActor ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : (actorIdRaw || normActor || senderAliases[0]),
      actorName: finalActorName,
      senderId: isAdminActor ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : (normActor || senderAliases[0]),
      senderAliases: isAdminActor
        ? Array.from(new Set([...senderAliases, ...MASTER_CREATOR_ADMIN_LEGACY_ALIASES.map((v) => v.replace(/^@+/, '').toLowerCase())]))
        : senderAliases,
      senderName: finalActorName,
      senderAvatar: finalActorAvatar,
      fromUserId: finalActorHandle,
      fromUserName: finalActorName,
      fromProfilePic: finalActorAvatar,
      avatar: finalActorAvatar,
      profilePic: finalActorAvatar,
      ...(isAdminActor ? { isVerified: true } : {}),
      videoId: String(raw.mediaId || raw.videoId || ''),
      videoThumbnail,
      comment: commentVal,
      title: String(raw.title || ''),
      message: String(raw.message || ''),
      isRead,
      read: isRead,
      createdAt: String(raw.createdAt || new Date().toISOString()),
    });
  };

  // 1. Fetch live notifications from MastiBase Cloud API (fast timeout so Inbox stays snappy)
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 3500) : null;
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/notifications/${encodeURIComponent(rawQueryId)}`, {
      headers: apiHeadersForUser([rawQueryId]),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const remoteList = Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.notifications)
          ? data.notifications
          : Array.isArray(data?.data?.notifications)
            ? data.data.notifications
            : [];
      remoteList.forEach(upsertItem);
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch remote notifications:', err);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  // 2. Merge with localStorage per-user cache (and strip fake/dismissed cached rows)
  try {
    const userKey = `@masti_notifs_${cleanId}`;
    const rawUser = localStorage.getItem(userKey);
    if (rawUser) {
      const userNotifs = JSON.parse(rawUser);
      if (Array.isArray(userNotifs)) {
        const cleanedCached = userNotifs.filter(
          (item) => item && !isMastiBaseNotificationDismissed(item, localDismissedIds, localDismissedSigs),
        );
        if (cleanedCached.length !== userNotifs.length) {
          localStorage.setItem(userKey, JSON.stringify(cleanedCached));
        }
        cleanedCached.forEach(upsertItem);
      }
    }
  } catch {}

  list.sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));

  const expandActorSet = (item: any): string[] => {
    const out = new Set<string>();
    const raw = [
      item.actorId,
      item.senderId,
      item.fromUserId,
      item.fromUserName,
      item.actorName,
      item.senderName,
      ...(Array.isArray(item.senderAliases) ? item.senderAliases : []),
    ];
    raw.forEach((v) => {
      const k = normalizeKey(v);
      if (!k || isPlaceholderActorValue(k)) return;
      out.add(k);
      if (k.includes('@')) {
        const local = k.split('@')[0]?.trim();
        if (local && !isPlaceholderActorValue(local)) out.add(local);
      }
    });
    return Array.from(out);
  };

  const deduped: Array<{
    item: any;
    type: string;
    videoId: string;
    comment: string;
    actors: Set<string>;
    mergedIds: Set<string>;
  }> = [];

  for (const item of list) {
    const t = String(item.type || '').trim().toLowerCase();
    const semType = t === 'bookmark' ? 'save' : (t === 'comments' ? 'comment' : t);
    const vid = semType === 'follow' ? '' : String(item.videoId || '').trim().replace(/^db-/i, '').toLowerCase();
    const cmt = semType === 'comment'
      ? String(item.comment || '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
      : '';
    const actors = expandActorSet(item);
    const itemId = String(item.notificationId || item.id || '').trim();

    const match = deduped.find((g) => {
      if (g.type !== semType) return false;
      if (semType !== 'follow' && g.videoId !== vid) return false;
      if (semType === 'comment' && g.comment !== cmt) return false;
      return actors.some((a) => g.actors.has(a));
    });

    if (!match) {
      deduped.push({
        item: { ...item, ...(itemId ? { _mergedIds: [itemId] } : {}) },
        type: semType,
        videoId: vid,
        comment: cmt,
        actors: new Set(actors),
        mergedIds: new Set(itemId ? [itemId] : []),
      });
    } else {
      actors.forEach((a) => match.actors.add(a));
      if (itemId) match.mergedIds.add(itemId);
      const mergedRead = Boolean(match.item.read || match.item.isRead || item.read || item.isRead);
      match.item = {
        ...match.item,
        read: mergedRead,
        isRead: mergedRead,
        videoThumbnail: match.item.videoThumbnail || item.videoThumbnail || '',
        fromProfilePic: match.item.fromProfilePic || item.fromProfilePic || '',
        senderAvatar: match.item.senderAvatar || item.senderAvatar || '',
        avatar: match.item.avatar || item.avatar || '',
        profilePic: match.item.profilePic || item.profilePic || '',
        _mergedIds: Array.from(match.mergedIds),
      };
    }
  }

  return deduped.map((g) => g.item);
};

export const markMastiBaseNotificationRead = async (id: string, ownerId?: string) => {
  if (id) {
    markLocalReadNotificationIds([id]);
  }
  try {
    if (ownerId) {
      const cleanKey = `@masti_notifs_${String(ownerId).toLowerCase().replace(/^@+/, '')}`;
      const rawUser = localStorage.getItem(cleanKey);
      if (rawUser) {
        const userNotifs = JSON.parse(rawUser);
        if (Array.isArray(userNotifs)) {
          userNotifs.forEach((n: any) => {
            if (!id || n.id === id || n.notificationId === id) {
              n.read = true;
              n.isRead = true;
            }
          });
          localStorage.setItem(cleanKey, JSON.stringify(userNotifs));
        }
      }
    }
  } catch {}
  return { success: true };
};

export const deleteMastiBaseNotifications = async (
  ownerIds: string[],
  notificationIds: string[],
  dismissedItems: any[] = [],
  remainingNotifications: any[] = [],
): Promise<{ success: boolean; deletedAliases: string[] }> => {
  const cleanIds = Array.from(
    new Set(
      [
        ...(Array.isArray(notificationIds) ? notificationIds : []),
        ...dismissedItems.flatMap((it) => [
          it?.notificationId,
          it?.id,
          it?._id,
          ...(Array.isArray(it?._mergedIds) ? it._mergedIds : []),
        ]),
      ]
        .map((id) => String(id || '').trim().replace(/^fs_/, ''))
        .filter((id) => Boolean(id) && id !== 'undefined' && id !== 'null'),
    ),
  );

  if (cleanIds.length > 0) {
    markLocalDismissedNotificationIds(cleanIds);
  }
  if (dismissedItems.length > 0) {
    markLocalDismissedNotificationSignatures(dismissedItems);
  }

  const dismissedIdsSet = getLocalDismissedNotificationIds();
  const dismissedSigs = getLocalDismissedNotificationSignatures();

  const itemRecipientAliases = dismissedItems.flatMap((it) => [
    it?.recipientId,
    it?.videoOwnerId,
    ...(Array.isArray(it?.recipientAliases) ? it.recipientAliases : []),
  ]);

  const rawAliases = Array.from(
    new Set(
      [
        ...(Array.isArray(ownerIds) ? ownerIds : []),
        ...itemRecipientAliases,
        ...getCachedMastiBaseAliases([...(ownerIds || []), ...itemRecipientAliases]),
      ]
        .map((v) => String(v || '').trim().replace(/^@+(?=[^@]+$)/, ''))
        .filter((v) => Boolean(v) && !isPlaceholderActorValue(v)),
    ),
  );

  // Strip dismissed items from every @masti_notifs_* localStorage cache
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith('@masti_notifs_')) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const filtered = parsed.filter(
              (item) => item && !isMastiBaseNotificationDismissed(item, dismissedIdsSet, dismissedSigs),
            );
            if (filtered.length !== parsed.length) {
              localStorage.setItem(key, JSON.stringify(filtered));
            }
          }
        } catch {}
      }
    }
  } catch {}

  const resolvedMore = await resolveMastiBaseOwnerAliases(rawAliases).catch(() => rawAliases);
  const allDeleteCandidates = Array.from(
    new Set(
      [...rawAliases, ...resolvedMore]
        .map((v) => String(v || '').trim().replace(/^@+/, ''))
        .filter((v) => Boolean(v) && !isPlaceholderActorValue(v)),
    ),
  ).sort((a, b) => {
    const rank = (v: string) => (v.startsWith('usr_') ? 0 : v.includes('@') ? 1 : v.length >= 20 ? 2 : 3);
    return rank(a) - rank(b);
  });

  // Preserve any non-dismissed notifications locally before clearing MastiBase user inbox
  if (Array.isArray(remainingNotifications) && remainingNotifications.length > 0) {
    preserveMastiBaseNotificationsLocally(allDeleteCandidates, remainingNotifications);
  }

  const deletedAliases: string[] = [];
  const idsToDelete = cleanIds.slice(0, 15);

  if (idsToDelete.length > 0) {
    await Promise.allSettled(
      allDeleteCandidates
        .filter((a) => !/^user_[a-z0-9]{6,}$/i.test(a) || a.startsWith('usr_'))
        .slice(0, 10)
        .map(async (alias) => {
          let anyOk = false;
          for (const targetId of idsToDelete) {
            try {
              const qs = `?notificationId=${encodeURIComponent(targetId)}`;
              const res = await fetch(
                `${API_BASE}/api/v1/social/notifications/${encodeURIComponent(alias)}${qs}`,
                {
                  method: 'DELETE',
                  headers: apiHeadersForUser([alias, ...allDeleteCandidates]),
                  body: JSON.stringify({
                    notificationId: targetId,
                    id: targetId,
                    notificationIds: cleanIds,
                  }),
                },
              );
              if (res.ok) {
                anyOk = true;
              }
            } catch {}
          }
          if (anyOk) {
            deletedAliases.push(alias);
          }
        }),
    );
  }

  return { success: deletedAliases.length > 0, deletedAliases };
};

export const createMastiBaseNotification = async (targetIdOrPayload: any, notificationArg?: any) => {
  const isObj = typeof targetIdOrPayload === 'object' && targetIdOrPayload !== null;
  const payload = isObj ? targetIdOrPayload : (notificationArg || {});
  const targetId = String(isObj ? (payload.recipientId || payload.userId || payload.targetId) : targetIdOrPayload).trim();
  const cleanTarget = targetId.toLowerCase().replace(/^@+/, '');

  const fromUserId = String(payload.senderId || payload.fromUserId || payload.userId || '@user').trim();
  const cleanSender = fromUserId.toLowerCase().replace(/^@+/, '');

  // 1. Never notify oneself
  if (!cleanTarget || !cleanSender || cleanTarget === cleanSender) {
    return { success: true, skipped: true };
  }

  const notifId = payload.notificationId || payload.id || 'notif_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
  const fromUserName = payload.senderName || payload.fromUserName || payload.userName || fromUserId;
  const fromProfilePic = payload.senderAvatar || payload.fromProfilePic || payload.profilePic || payload.avatar || '';

  const newNotif = {
    notificationId: notifId,
    id: notifId,
    type: payload.type || 'activity',
    title: payload.title || '',
    message: payload.message || '',
    senderId: cleanSender,
    senderName: fromUserName,
    senderAvatar: fromProfilePic,
    fromUserId: `@${cleanSender}`,
    fromUserName,
    fromProfilePic,
    avatar: fromProfilePic,
    profilePic: fromProfilePic,
    videoId: payload.videoId ? String(payload.videoId) : '',
    videoOwnerId: cleanTarget,
    recipientId: cleanTarget,
    recipientAliases: [cleanTarget],
    comment: payload.comment || '',
    isRead: false,
    read: false,
    createdAt: payload.createdAt || new Date().toISOString(),
  };

  try {
    const cleanKey = `@masti_notifs_${cleanTarget}`;
    const rawUser = localStorage.getItem(cleanKey);
    const userNotifs: any[] = rawUser ? JSON.parse(rawUser) : [];
    const isUserDuplicate = userNotifs.some((n: any) =>
      n.type === newNotif.type &&
      String(n.videoId || '') === String(newNotif.videoId || '') &&
      String(n.senderId || n.fromUserId || '').toLowerCase().replace(/^@+/, '') === cleanSender &&
      (newNotif.type !== 'comment' || n.comment === newNotif.comment) &&
      (!n.isRead && !n.read)
    );
    if (!isUserDuplicate) {
      userNotifs.unshift(newNotif);
      localStorage.setItem(cleanKey, JSON.stringify(userNotifs.slice(0, 50)));
    }
  } catch {}

  return { success: true, notification: newNotif };
};

const MASTI_UID_MAP_PREFIX = '@masti_uid_map_';
const MASTI_ALIAS_MAP_PREFIX = '@masti_alias_map_';
const MASTI_PLACEHOLDER_ALIAS_SET = new Set([
  'all',
  'local_user',
  'user',
  'newuser',
  'creator',
  'you',
  'usr_anonymous',
  'anonymous',
  'masti creator',
]);

const normalizeMastiAliasKey = (val: unknown): string =>
  String(val ?? '').trim().replace(/^@+/, '').toLowerCase();

export const saveMastiBaseUidMapping = (
  aliases: Array<string | null | undefined>,
  resolvedProfile?: {
    id?: string | null;
    mastiBaseUserId?: string | null;
    email?: string | null;
    username?: string | null;
    userId?: string | null;
  },
) => {
  try {
    if (typeof localStorage === 'undefined') return;
    const allAliases = Array.from(
      new Set(
        [
          ...aliases,
          resolvedProfile?.id,
          resolvedProfile?.mastiBaseUserId,
          resolvedProfile?.email,
          resolvedProfile?.username,
          resolvedProfile?.userId,
        ]
          .map(normalizeMastiAliasKey)
          .filter((k) => Boolean(k) && !MASTI_PLACEHOLDER_ALIAS_SET.has(k)),
      ),
    );
    if (allAliases.length === 0) return;

    const canonicalMbId = [resolvedProfile?.mastiBaseUserId, resolvedProfile?.id, ...allAliases]
      .map(normalizeMastiAliasKey)
      .find((k) => k.startsWith('usr_') && k !== 'usr_anonymous');

    const targetRealEmail = [resolvedProfile?.email, ...aliases]
      .map(normalizeMastiAliasKey)
      .find(
        (k) =>
          k.includes('@') &&
          !k.endsWith('@masti.in') &&
          !k.endsWith('@mastiapp.io') &&
          !k.endsWith('@phone.firebase.masti.in'),
      );

    const mergedSet = new Set<string>(allAliases);
    allAliases.forEach((alias) => {
      try {
        const raw = localStorage.getItem(`${MASTI_ALIAS_MAP_PREFIX}${alias}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const parsedKeys = parsed.map(normalizeMastiAliasKey).filter(Boolean);
            const conflictEmail = targetRealEmail
              ? parsedKeys.find(
                  (k) =>
                    k.includes('@') &&
                    !k.endsWith('@masti.in') &&
                    !k.endsWith('@mastiapp.io') &&
                    !k.endsWith('@phone.firebase.masti.in') &&
                    k !== targetRealEmail,
                )
              : undefined;
            const conflictUsrId = canonicalMbId
              ? parsedKeys.find(
                  (k) => k.startsWith('usr_') && k !== 'usr_anonymous' && k !== canonicalMbId,
                )
              : undefined;
            if (!conflictEmail && !conflictUsrId) {
              parsedKeys.forEach((k) => mergedSet.add(k));
            }
          }
        }
      } catch {}
    });

    const finalAliases = Array.from(mergedSet);
    finalAliases.forEach((alias) => {
      try {
        localStorage.setItem(`${MASTI_ALIAS_MAP_PREFIX}${alias}`, JSON.stringify(finalAliases));
        if (canonicalMbId) {
          localStorage.setItem(`${MASTI_UID_MAP_PREFIX}${alias}`, canonicalMbId);
        }
      } catch {}
    });
  } catch {}
};

export const getCachedMastiBaseAliases = (aliases: Array<string | null | undefined>): string[] => {
  const result = new Set<string>();
  const seed = aliases
    .map(normalizeMastiAliasKey)
    .filter((k) => Boolean(k) && !MASTI_PLACEHOLDER_ALIAS_SET.has(k));

  seed.forEach((k) => {
    result.add(k);
    try {
      if (typeof localStorage === 'undefined') return;
      const mappedUid = normalizeMastiAliasKey(localStorage.getItem(`${MASTI_UID_MAP_PREFIX}${k}`));
      if (mappedUid && !MASTI_PLACEHOLDER_ALIAS_SET.has(mappedUid)) {
        result.add(mappedUid);
      }
      const rawGroup = localStorage.getItem(`${MASTI_ALIAS_MAP_PREFIX}${k}`);
      if (rawGroup) {
        const parsed = JSON.parse(rawGroup);
        if (Array.isArray(parsed)) {
          parsed
            .map(normalizeMastiAliasKey)
            .filter((x) => Boolean(x) && !MASTI_PLACEHOLDER_ALIAS_SET.has(x))
            .forEach((x) => result.add(x));
        }
      }
    } catch {}
  });

  return Array.from(result);
};

export const resolveMastiBaseOwnerAliases = async (
  aliases: Array<string | null | undefined>,
): Promise<string[]> => {
  const cached = getCachedMastiBaseAliases(aliases);
  if (cached.length === 0) return [];
  const hasRealMastiBaseId = cached.some((a) => a.startsWith('usr_') && a !== 'usr_anonymous');
  if (hasRealMastiBaseId) return cached;

  const lookupCandidates = cached
    .filter((a) => a.includes('@') || (!/^user_[a-z0-9]{6,}$/i.test(a) && a.length >= 3))
    .sort((a, b) => (a.includes('@') ? 0 : 1) - (b.includes('@') ? 0 : 1))
    .slice(0, 2);

  await Promise.all(
    lookupCandidates.map(async (cand) => {
      try {
        const profile = await getMastiBaseProfile(cand);
        if (profile) {
          saveMastiBaseUidMapping([cand, ...cached], {
            id: profile.id,
            mastiBaseUserId: profile.mastiBaseUserId,
            email: profile.email,
            username: profile.username,
            userId: profile.userId,
          });
        }
      } catch {}
    }),
  );

  return getCachedMastiBaseAliases([...cached, ...aliases]);
};

export const followMastiBaseCreator = async (followerIdOrPayload: any, followingIdArg?: string) => {
  const isObj = typeof followerIdOrPayload === 'object' && followerIdOrPayload !== null;
  const followerId = isObj ? (followerIdOrPayload.followerId || followerIdOrPayload.userId) : followerIdOrPayload;
  const followingId = isObj ? (followerIdOrPayload.followingId || followerIdOrPayload.creatorId || followerIdOrPayload.targetId) : followingIdArg;
  const followerName = isObj ? (followerIdOrPayload.followerName || followerIdOrPayload.userName || followerIdOrPayload.name || '') : '';
  const followerAvatar = isObj ? (followerIdOrPayload.followerAvatar || followerIdOrPayload.userAvatar || followerIdOrPayload.avatarUrl || '') : '';
  const followerHints = [
    followerId,
    isObj ? followerIdOrPayload.followerEmail : undefined,
    isObj ? followerIdOrPayload.followerUid : undefined,
    isObj ? followerIdOrPayload.followerUserId : undefined,
  ].filter(Boolean) as string[];

  const action = isObj ? (followerIdOrPayload.action || (followerIdOrPayload.isFollowing === false ? 'unfollow' : 'follow')) : 'follow';

  if (followerId) {
    const cache = getUserSocialCache(followerId);
    cache.following = cache.following || {};
    if (action === 'unfollow') {
      delete cache.following[followingId];
    } else {
      cache.following[followingId] = true;
    }
    saveUserSocialCache(followerId, cache);
  }

  try {
    const followerApiKey = await ensureMastiBaseApiKeyForUser(followerHints).catch(() =>
      resolveMastiBaseApiKeyForUser(followerHints),
    );
    const res = await fetch(`${API_BASE}/api/v1/social/follow`, {
      method: 'POST',
      headers: {
        'x-api-key': followerApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        followerId,
        followingId,
        action,
        isFollowing: action !== 'unfollow',
        ...(followerName ? { followerName, userName: followerName } : {}),
        ...(followerAvatar ? { followerAvatar, userAvatar: followerAvatar } : {}),
      }),
    });
    const data = await res.json();
    if (data && data.success) {
      return {
        ...normalizeMastiBaseActionResponse(data),
        fromFallback: false,
      };
    }
  } catch (err) {
    console.warn('[MastiBase API] Follow sync failed:', err);
  }
  return {
    success: true,
    isFollowing: action !== 'unfollow',
    followersCount: undefined,
    followingCount: undefined,
    followerId,
    followingId,
    fromFallback: true,
  };
};

export const getMastiBaseProfile = async (emailOrId: string) => {
  const cleanIdentifier = String(emailOrId || '').trim().replace(/^@+(?=[^@]+$)/, '');
  const isIdentifierAdmin = isMasterCreatorAdminIdentity(cleanIdentifier);
  const queryIdentifier = isIdentifierAdmin ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : cleanIdentifier;
  if (!cleanIdentifier) {
    return {
      id: '',
      mastiBaseUserId: undefined,
      email: undefined,
      userId: '',
      username: '',
      name: 'Masti Creator',
      bio: '',
      followersCount: 0,
      followingCount: 0,
      likesCount: 0,
      isVerified: false,
      avatarUrl: '',
      profileImage: '',
      avatar: '',
      socialLinks: {},
      monetization: null,
      monetizationEnabled: undefined,
    };
  }
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/user/${encodeURIComponent(queryIdentifier)}/synced-profile?_t=${Date.now()}`, {
      headers: apiHeadersForUser([queryIdentifier, cleanIdentifier]),
      cache: 'no-store',
    });
    const data = await res.json();
    if (data && data.success !== false) {
      const rootData = data.data && typeof data.data === 'object' ? data.data : {};
      const userObj = data.user || rootData.user || {};
      const profileObj = data.profile || rootData.profile || {};
      const resolvedId = String(userObj.id || profileObj.id || rootData.mastiBaseUserId || data.mastiBaseUserId || '').trim();
      const resolvedEmail = String(userObj.email || profileObj.email || rootData.email || data.email || (cleanIdentifier.includes('@') ? cleanIdentifier : '')).trim();
      const rawName = String(userObj.name || profileObj.name || rootData.name || data.name || '').trim();
      const rawUsername = String(
        userObj.username ||
        profileObj.username ||
        rootData.username ||
        data.username ||
        (rawName.startsWith('@') ? rawName.replace(/^@+/, '') : '') ||
        (resolvedEmail ? resolvedEmail.split('@')[0] : cleanIdentifier.replace(/^@+/, ''))
      ).trim();
      const isAdminProfile = isIdentifierAdmin || isMasterCreatorAdminIdentity(resolvedId, resolvedEmail, rawName, rawUsername);
      const cleanAvatar = normalizeMastiAvatarUrl(
        userObj.avatarUrl ||
        profileObj.avatarUrl ||
        rootData.avatarUrl ||
        data.avatarUrl ||
        data.profileImage ||
        '',
        isAdminProfile,
      );
      const permanentAdmin = isAdminProfile ? readMasterAdminPermanentProfile() : null;
      const resolvedVerified = isAdminProfile
        ? true
        : [
            userObj.isVerified,
            rootData.user?.isVerified,
            profileObj.isVerified,
            rootData.profile?.isVerified,
            rootData.isVerified,
            data.isVerified,
            userObj.verified,
            profileObj.verified,
            data.verified,
            userObj.isBlueTick,
            profileObj.isBlueTick,
            data.isBlueTick,
          ].some(parseMastiBaseVerifiedFlag);
      const rawMonetization = rootData.monetization || data.monetization || userObj.monetization || profileObj.monetization || null;
      const monetizationEnabled = parseMastiBaseMonetizationFlag(rawMonetization || rootData || data);

      const finalAvatar = isAdminProfile
        ? (cleanAvatar || resolveMasterAdminAvatar(permanentAdmin?.profileImage))
        : cleanAvatar;
      const remoteSocial = userObj.socialLinks || profileObj.socialLinks || rootData.socialLinks || data.socialLinks || {};
      const finalSocialLinks = isAdminProfile
        ? { ...(permanentAdmin?.socialLinks || {}), ...remoteSocial }
        : remoteSocial;
      const remoteBio = String(userObj.bio ?? profileObj.bio ?? rootData.bio ?? data.bio ?? '').trim();
      const finalBio = isAdminProfile
        ? (remoteBio || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO)
        : remoteBio;

      const ownerHandle = isAdminProfile
        ? MASTER_CREATOR_ADMIN_HANDLE
        : (rawUsername ? `@${rawUsername.replace(/^@+/, '')}` : (resolvedEmail || cleanIdentifier));
      const ownerId = isAdminProfile ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : (resolvedId || resolvedEmail || cleanIdentifier);
      const ownerName = isAdminProfile ? (rawName || MASTER_CREATOR_ADMIN_DISPLAY_NAME) : (rawName || 'Masti Creator');
      const ownerEmail = isAdminProfile ? MASTER_CREATOR_ADMIN_EMAIL : (resolvedEmail || undefined);
      const ownerAliases = Array.from(
        new Set(
          [
            ownerId,
            resolvedId,
            ownerHandle,
            rawUsername,
            ownerEmail,
            cleanIdentifier,
            ...(isAdminProfile ? MASTER_CREATOR_ADMIN_LEGACY_ALIASES : []),
          ]
            .map((v) => String(v ?? '').trim().replace(/^@+/, '').toLowerCase())
            .filter(Boolean),
        ),
      );

      const isGenericFollowLabel = (val: any) => {
        const s = String(val ?? '').trim().replace(/^@+/, '').toLowerCase();
        return (
          !s ||
          s === 'usr_anonymous' ||
          s === 'anonymous' ||
          s === 'guest' ||
          s === 'user' ||
          s === 'creator' ||
          s === 'someone' ||
          s === 'unknown' ||
          s === 'masti user' ||
          s === 'masti creator' ||
          s === 'new user' ||
          s === 'newuser'
        );
      };

      const normalizeFollowActor = (raw: any, side: 'follower' | 'followee') => {
        if (!raw || typeof raw !== 'object') return null;
        const prefix = side === 'follower' ? 'follower' : 'following';
        const altPrefix = side === 'follower' ? 'follower' : 'followee';
        const rawActorId = String(
          raw[`${prefix}Id`] ??
            raw[`${altPrefix}Id`] ??
            raw[`${altPrefix}UserId`] ??
            raw[`${altPrefix}BackendId`] ??
            raw.actorId ??
            raw.senderId ??
            raw.fromUserId ??
            raw.userId ??
            '',
        ).trim();
        const rawUsernameField = String(
          raw[`${prefix}Username`] ??
            raw[`${altPrefix}Username`] ??
            raw[`${prefix}Handle`] ??
            raw[`${altPrefix}Handle`] ??
            raw.actorUsername ??
            raw.username ??
            '',
        ).trim();
        const rawEmailField = String(
          raw[`${prefix}Email`] ??
            raw[`${altPrefix}Email`] ??
            raw.actorEmail ??
            raw.email ??
            '',
        )
          .trim()
          .toLowerCase();
        const rawActorName = String(
          raw[`${prefix}Name`] ??
            raw[`${altPrefix}Name`] ??
            raw.actorName ??
            raw.senderName ??
            raw.fromUserName ??
            raw.name ??
            '',
        ).trim();
        const rawPic = normalizeMastiAvatarUrl(
          raw[`${prefix}Avatar`] ??
            raw[`${altPrefix}Avatar`] ??
            raw[`${altPrefix}Pic`] ??
            raw[`${prefix}Pic`] ??
            raw.actorAvatar ??
            raw.senderAvatar ??
            raw.avatarUrl ??
            raw.profileImage ??
            '',
        );
        const actorVerified = parseMastiBaseVerifiedFlag(
          raw[`${prefix}Verified`] ?? raw[`${altPrefix}Verified`] ?? raw.isVerified,
        );

        const anonActorId = isGenericFollowLabel(rawActorId);
        const validHandleSource =
          (!isGenericFollowLabel(rawUsernameField) && rawUsernameField) ||
          (!anonActorId && !rawActorId.startsWith('usr_') && rawActorId.length <= 32 && rawActorId) ||
          (!isGenericFollowLabel(rawActorName) && !/\s/.test(rawActorName) && rawActorName) ||
          (!isGenericFollowLabel(rawActorName) && rawActorName.replace(/\s+/g, '')) ||
          '';

        let canonicalHandle = '';
        if (validHandleSource) {
          canonicalHandle = validHandleSource.includes('@') && validHandleSource.includes('.')
            ? validHandleSource
            : `@${validHandleSource.replace(/^@+/, '')}`;
        } else if (rawEmailField && !rawEmailField.endsWith('@mastiapp.io')) {
          canonicalHandle = rawEmailField;
        } else if (!anonActorId) {
          canonicalHandle = rawActorId;
        }

        if (!canonicalHandle) return null;

        const actorBackendUid =
          !anonActorId && (rawActorId.startsWith('usr_') || rawActorId.length >= 20)
            ? rawActorId
            : String(raw[`${altPrefix}Uid`] || raw[`${prefix}Uid`] || '').trim() || undefined;

        const actorAliases = Array.from(
          new Set(
            [
              canonicalHandle,
              rawUsernameField,
              rawEmailField,
              actorBackendUid,
              !anonActorId ? rawActorId : '',
              !isGenericFollowLabel(rawActorName) && !/\s/.test(rawActorName) ? rawActorName : '',
            ]
              .map((v) => String(v ?? '').trim().replace(/^@+/, '').toLowerCase())
              .filter((k) => Boolean(k) && !isGenericFollowLabel(k)),
          ),
        );

        // Guard against self-follow records
        if (actorAliases.some((k) => ownerAliases.includes(k))) return null;

        const displayName = !isGenericFollowLabel(rawActorName)
          ? rawActorName
          : canonicalHandle.replace(/^@+/, '');

        return {
          canonicalHandle,
          displayName,
          avatar: rawPic,
          email: rawEmailField || undefined,
          uid: actorBackendUid,
          verified: actorVerified,
          aliases: actorAliases.length > 0 ? actorAliases : [canonicalHandle.replace(/^@+/, '').toLowerCase()],
          rowId: String(raw.id || '').trim(),
          createdAt: String(raw.createdAt || new Date().toISOString()),
          updatedAt: String(raw.updatedAt || raw.createdAt || new Date().toISOString()),
        };
      };

      const rawFollowersArr = Array.isArray(rootData.followers)
        ? rootData.followers
        : Array.isArray(data.followers)
          ? data.followers
          : Array.isArray(userObj.followers)
            ? userObj.followers
            : Array.isArray(profileObj.followers)
              ? profileObj.followers
              : null;
      const rawFollowingArr = Array.isArray(rootData.following)
        ? rootData.following
        : Array.isArray(data.following)
          ? data.following
          : Array.isArray(userObj.following)
            ? userObj.following
            : Array.isArray(profileObj.following)
              ? profileObj.following
              : null;
      const hasFollowLists = Boolean(rawFollowersArr !== null || rawFollowingArr !== null);

      const rawFollowersCount = Number(
        userObj.followersCount ?? profileObj.followersCount ?? rootData.followersCount ?? data.followersCount ?? 0,
      );
      const rawFollowingCount = Number(
        userObj.followingCount ?? profileObj.followingCount ?? rootData.followingCount ?? data.followingCount ?? 0,
      );
      const isFakePlaceholderCount = (c: number) => [1420, 1421, 156, 1422, 1423].includes(c);
      const rawParsedFollowers = isFakePlaceholderCount(rawFollowersCount) ? 0 : rawFollowersCount;
      const rawParsedFollowing = isFakePlaceholderCount(rawFollowingCount) ? 0 : rawFollowingCount;

      const followerSeedList: any[] = Array.isArray(rawFollowersArr) ? rawFollowersArr : [];

      const normalizedFollowers = followerSeedList
        .map((item: any) => {
          const actor = normalizeFollowActor(item, 'follower');
          if (!actor) return null;
          return {
            id: actor.rowId || `${actor.aliases[0]}__${ownerAliases[0] || ownerHandle.replace(/^@+/, '').toLowerCase()}`,
            followerId: actor.canonicalHandle,
            followerUserId: actor.canonicalHandle,
            followerName: actor.displayName,
            followerPic: actor.avatar,
            followerEmail: actor.email,
            followerUid: actor.uid,
            followerVerified: actor.verified,
            followerAliases: actor.aliases,
            followeeId: ownerHandle,
            followeeBackendId: resolvedId || undefined,
            followeeEmail: ownerEmail,
            followeeName: ownerName,
            followeePic: finalAvatar,
            followeeVerified: resolvedVerified,
            followeeAliases: ownerAliases,
            createdAt: actor.createdAt,
            updatedAt: actor.updatedAt,
            source: 'mastibase',
          };
        })
        .filter(Boolean);

      const normalizedFollowing = (Array.isArray(rawFollowingArr) ? rawFollowingArr : [])
        .map((item: any) => {
          const target = normalizeFollowActor(item, 'followee');
          if (!target) return null;
          return {
            id: target.rowId || `${ownerAliases[0] || ownerHandle.replace(/^@+/, '').toLowerCase()}__${target.aliases[0]}`,
            followerId: ownerHandle,
            followerUserId: ownerHandle,
            followerName: ownerName,
            followerPic: finalAvatar,
            followerEmail: ownerEmail,
            followerUid: resolvedId || undefined,
            followerVerified: resolvedVerified,
            followerAliases: ownerAliases,
            followeeId: target.canonicalHandle,
            followeeBackendId: target.uid,
            followeeEmail: target.email,
            followeeName: target.displayName,
            followeePic: target.avatar,
            followeeVerified: target.verified,
            followeeAliases: target.aliases,
            createdAt: target.createdAt,
            updatedAt: target.updatedAt,
            source: 'mastibase',
          };
        })
        .filter(Boolean);

      const parsedFollowersCount = hasFollowLists ? normalizedFollowers.length : rawParsedFollowers;
      const parsedFollowingCount = hasFollowLists ? normalizedFollowing.length : rawParsedFollowing;

      const uploadedMediaList = Array.isArray(rootData.uploadedMedia)
        ? rootData.uploadedMedia
        : Array.isArray(data.uploadedMedia)
          ? data.uploadedMedia
          : [];
      const rawPostsCount = Number(
        userObj.postsCount ?? profileObj.postsCount ?? rootData.postsCount ?? data.postsCount ?? 0,
      );
      const videoPostsCount = uploadedMediaList.length > 0
        ? uploadedMediaList.filter(
            (m: any) =>
              m &&
              m.mediaType !== 'image' &&
              String(m.title || '').trim() !== 'Video Thumbnail',
          ).length
        : rawPostsCount;

      const rawProfileApiKey = String(
        userObj.apiKey || profileObj.apiKey || rootData.apiKey || data.apiKey || '',
      ).trim();
      const validProfileApiKey =
        rawProfileApiKey && rawProfileApiKey.startsWith('mb_live_')
          ? isAdminProfile
            ? rawProfileApiKey
            : rawProfileApiKey !== API_KEY
              ? rawProfileApiKey
              : ''
          : '';
      if (validProfileApiKey) {
        saveMastiBaseUserApiKey(
          [
            isAdminProfile ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : resolvedId,
            ownerEmail,
            ownerHandle,
            cleanIdentifier,
          ],
          validProfileApiKey,
        );
      }

      const resolvedProfile = {
        id: isAdminProfile ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : (resolvedId || resolvedEmail || cleanIdentifier),
        mastiBaseUserId: isAdminProfile ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : (resolvedId || undefined),
        email: isAdminProfile ? MASTER_CREATOR_ADMIN_EMAIL : (resolvedEmail || undefined),
        userId: ownerHandle,
        username: isAdminProfile ? MASTER_CREATOR_ADMIN_USERNAME : rawUsername,
        userName: isAdminProfile
          ? MASTER_CREATOR_ADMIN_HANDLE
          : (rawUsername ? `@${rawUsername.replace(/^@+/, '')}` : ''),
        name: ownerName,
        bio: finalBio,
        followersCount: parsedFollowersCount,
        followingCount: parsedFollowingCount,
        followers: normalizedFollowers,
        following: normalizedFollowing,
        hasFollowLists,
        postsCount: rawPostsCount,
        videoPostsCount,
        uploadedMedia: uploadedMediaList,
        likesCount: Number(userObj.totalLikesReceived ?? profileObj.totalLikesReceived ?? rootData.totalLikes ?? data.totalLikes ?? 0),
        totalUploads: Number(userObj.totalUploads ?? profileObj.totalUploads ?? rootData.totalUploads ?? data.totalUploads ?? 0),
        likedMediaIds: Array.isArray(data.likedMediaIds)
          ? data.likedMediaIds.map((v: any) => String(v || '').trim()).filter(Boolean)
          : Array.isArray(rootData.likedMediaIds)
            ? rootData.likedMediaIds.map((v: any) => String(v || '').trim()).filter(Boolean)
            : [],
        isVerified: resolvedVerified,
        avatarUrl: finalAvatar,
        profileImage: finalAvatar,
        avatar: finalAvatar,
        socialLinks: finalSocialLinks,
        monetization: rawMonetization,
        monetizationEnabled,
        ...(validProfileApiKey ? { apiKey: validProfileApiKey } : {}),
        isSyntheticStub: isAdminProfile
          ? false
          : Boolean(
              resolvedEmail &&
              resolvedEmail.endsWith('@mastiapp.io') &&
              !cleanIdentifier.endsWith('@mastiapp.io') &&
              !resolvedId.startsWith('usr_')
            ),
      };
      if (isAdminProfile) {
        saveMasterAdminPermanentProfile({
          bio: finalBio,
          profileImage: finalAvatar,
          ...(isCustomMasterAdminAvatar(finalAvatar) ? { hasCustomDp: true } : {}),
          socialLinks: finalSocialLinks,
          followersCount: resolvedProfile.followersCount,
          followingCount: resolvedProfile.followingCount,
        });
        saveMastiBaseUidMapping(MASTER_CREATOR_ADMIN_LEGACY_ALIASES, resolvedProfile);
      } else if ((resolvedId || resolvedEmail) && !resolvedProfile.isSyntheticStub) {
        saveMastiBaseUidMapping([cleanIdentifier], resolvedProfile);
      }
      return resolvedProfile;
    }
  } catch (err) {
    console.warn('[MastiBase API] Could not fetch synced profile:', err);
  }

  if (isIdentifierAdmin) {
    const fallbackAdmin = readMasterAdminPermanentProfile();
    saveMastiBaseUidMapping(MASTER_CREATOR_ADMIN_LEGACY_ALIASES, fallbackAdmin);
    return {
      ...fallbackAdmin,
      followersCount: Number(fallbackAdmin.followersCount ?? 0),
      followingCount: Number(fallbackAdmin.followingCount ?? 0),
      followers: [],
      following: [],
      hasFollowLists: false,
      likesCount: Number(fallbackAdmin.likesCount ?? 0),
      monetization: null,
      monetizationEnabled: true,
      lookupFailed: false,
    };
  }

  return {
    id: cleanIdentifier,
    email: cleanIdentifier.includes('@') ? cleanIdentifier : undefined,
    userId: cleanIdentifier,
    username: cleanIdentifier.includes('@') ? cleanIdentifier.split('@')[0] : cleanIdentifier.replace(/^@+/, ''),
    name: 'Masti Creator',
    bio: '',
    followersCount: 0,
    followingCount: 0,
    followers: [],
    following: [],
    hasFollowLists: false,
    likesCount: 0,
    isVerified: false,
    avatarUrl: '',
    profileImage: '',
    avatar: '',
    socialLinks: {},
    monetization: null,
    monetizationEnabled: undefined,
    lookupFailed: true,
  };
};

export const resolveOwnMastiBaseProfile = async (identity: {
  mastiBaseUserId?: string | null;
  email?: string | null;
  firebaseUid?: string | null;
  userId?: string | null;
  username?: string | null;
}) => {
  const cachedAliases = getCachedMastiBaseAliases([
    identity.mastiBaseUserId,
    identity.email,
    identity.firebaseUid,
    identity.userId,
    identity.username,
  ]);
  const cachedUsrId = cachedAliases.find((a) => a.startsWith('usr_') && a !== 'usr_anonymous');
  const rawEmail = String(identity.email || '').trim().toLowerCase();
  const isSyntheticAuthEmail =
    !rawEmail || rawEmail.endsWith('@masti.in') || rawEmail.endsWith('@phone.firebase.masti.in');
  const rawHandle = String(identity.username || identity.userId || '').trim().replace(/^@+/, '');
  const isPlaceholderHandle =
    !rawHandle || /^(user|newuser|masti user|masti creator|creator)$/i.test(rawHandle) || /^user_[a-z0-9]+$/i.test(rawHandle);

  const isAdminLookup = isMasterCreatorAdminIdentity(
    identity.mastiBaseUserId,
    identity.email,
    identity.firebaseUid,
    identity.userId,
    identity.username,
  );
  const rawCandidates = [
    ...(isAdminLookup ? [MASTER_CREATOR_ADMIN_MASTIBASE_ID, MASTER_CREATOR_ADMIN_EMAIL] : []),
    identity.mastiBaseUserId,
    cachedUsrId,
    !isSyntheticAuthEmail ? rawEmail : '',
    identity.firebaseUid,
    isSyntheticAuthEmail ? rawEmail : '',
    !isPlaceholderHandle ? rawHandle : '',
  ]
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);

  const candidates = Array.from(new Set(rawCandidates));
  if (candidates.length === 0) return null;

  const matchesOwnIdentity = (profile: any) => {
    if (!profile || profile.lookupFailed) return false;
    if (!isAdminLookup && isMasterCreatorAdminRecord(profile)) {
      return false;
    }
    const profileEmail = String(profile.email || '').trim().toLowerCase();
    const hasRealProfileEmail =
      Boolean(profileEmail) &&
      !profileEmail.endsWith('@mastiapp.io') &&
      !profileEmail.endsWith('@masti.in') &&
      !profileEmail.endsWith('@phone.firebase.masti.in');
    if (!isAdminLookup && rawEmail && !isSyntheticAuthEmail && hasRealProfileEmail && profileEmail !== rawEmail) {
      return false;
    }
    return true;
  };

  const isRealProfile = (profile: any) => {
    if (!matchesOwnIdentity(profile)) return false;
    const hasRealUsrId = Boolean(profile.mastiBaseUserId && String(profile.mastiBaseUserId).startsWith('usr_'));
    return Boolean(!profile.isSyntheticStub && (hasRealUsrId || profile.isVerified || (profile.email && !String(profile.email).endsWith('@mastiapp.io'))));
  };

  const primaryId = isAdminLookup
    ? MASTER_CREATOR_ADMIN_MASTIBASE_ID
    : (identity.mastiBaseUserId || cachedUsrId || '');
  if (primaryId) {
    const primaryProfile: any = await getMastiBaseProfile(String(primaryId).trim()).catch(() => null);
    if (isRealProfile(primaryProfile)) {
      return primaryProfile;
    }
  }

  const remaining = candidates.filter((c) => c !== primaryId);
  if (remaining.length === 0) return null;

  const results = await Promise.all(
    remaining.map((cand) => getMastiBaseProfile(cand).catch(() => null)),
  );
  let fallbackProfile: any = null;
  for (const profile of results) {
    if (!matchesOwnIdentity(profile)) continue;
    if (!fallbackProfile) fallbackProfile = profile;
    if (isRealProfile(profile)) {
      return profile;
    }
  }
  return fallbackProfile;
};

export const lookupMastiBaseUser = async (identifier: string) => {
  return getMastiBaseProfile(identifier);
};

export const syncMastiBaseUser = async (profileData: {
  email: string;
  name?: string;
  userName?: string;
  username?: string;
  userId?: string;
  mastiBaseUserId?: string;
  avatarUrl?: string;
  profileImage?: string;
  bio?: string;
  firebaseUid?: string;
  phoneNumber?: string;
  socialLinks?: Record<string, string>;
}) => {
  const isAdminSync = isMasterCreatorAdminRecord(profileData);
  const permanentAdmin = isAdminSync ? readMasterAdminPermanentProfile() : null;
  const email = isAdminSync
    ? MASTER_CREATOR_ADMIN_EMAIL
    : String(profileData.email || '').trim().toLowerCase();
  const rawHandle = isAdminSync
    ? MASTER_CREATOR_ADMIN_USERNAME
    : String(
        profileData.userId || profileData.userName || profileData.username || ''
      ).trim();
  const cleanHandle = rawHandle.replace(/^@+/, '').trim();
  const isGenericHandle = !cleanHandle || /^(user|newuser)$/i.test(cleanHandle);
  const handleWithAt = !isGenericHandle ? `@${cleanHandle}` : '';
  const displayName = isAdminSync
    ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
    : String(profileData.name || '').trim();
  const cleanAvatar = normalizeMastiAvatarUrl(
    profileData.avatarUrl ||
      profileData.profileImage ||
      (isAdminSync && permanentAdmin?.hasCustomDp ? permanentAdmin.profileImage : ''),
    isAdminSync,
  );
  const validRemoteAvatar = cleanAvatar && /^https?:\/\//i.test(cleanAvatar) && !/images\.unsplash\.com\/photo-1534528741775/i.test(cleanAvatar)
    ? cleanAvatar
    : '';
  // MastiBash's mutable display/handle field is user.name (updated via userName in social/user/sync
  // and name in email-sync). For the master admin account we always preserve "Masti Video Official".
  const mastiBashUserLabel = isAdminSync
    ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
    : (handleWithAt || displayName || (email ? email.split('@')[0] : 'Masti Creator'));

  let resolvedMastiBaseId = isAdminSync
    ? MASTER_CREATOR_ADMIN_MASTIBASE_ID
    : String(profileData.mastiBaseUserId || '').trim();
  let resolvedUser: any = null;
  let detectedVerified = isAdminSync;

  try {
    const hasRealEmail =
      Boolean(email) &&
      !email.endsWith('@masti.in') &&
      !email.endsWith('@mastiapp.io') &&
      !email.endsWith('@phone.firebase.masti.in');

    let resolvedUserApiKey = isAdminSync
      ? API_KEY
      : resolveMastiBaseApiKeyForUser([
          profileData.firebaseUid,
          email,
          resolvedMastiBaseId,
          cleanHandle,
        ]);

    // 1. Ensure user exists and capture permanent mastiBaseUserId + personal apiKey if not yet resolved
    if (profileData.firebaseUid && !resolvedMastiBaseId) {
      const loginPayload: Record<string, any> = {
        firebaseUid: profileData.firebaseUid,
        email,
        name: mastiBashUserLabel,
        username: cleanHandle || (email ? email.split('@')[0] : undefined),
        bio: profileData.bio ?? '',
      };
      if (validRemoteAvatar) {
        loginPayload.avatarUrl = validRemoteAvatar;
      }
      const res = await fetch(`${API_BASE}/api/auth/firebase-login`, {
        method: 'POST',
        headers: {
          'x-api-key': resolvedUserApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(loginPayload),
      });
      const loginData = await res.json().catch(() => null);
      if (loginData) {
        const returnedLoginEmail = String(loginData.user?.email || '').trim().toLowerCase();
        if (isAdminSync || !hasRealEmail || !returnedLoginEmail || returnedLoginEmail === email) {
          resolvedMastiBaseId = String(
            loginData.mastiBaseUserId || loginData.user?.id || resolvedMastiBaseId || ''
          ).trim();
          resolvedUser = loginData.user || loginData;
          const loginKey = String(loginData.user?.apiKey || loginData.apiKey || '').trim();
          if (loginKey && loginKey.startsWith('mb_live_') && (isAdminSync || loginKey !== API_KEY)) {
            resolvedUserApiKey = loginKey;
            saveMastiBaseUserApiKey(
              [profileData.firebaseUid, email, resolvedMastiBaseId, cleanHandle],
              loginKey,
            );
          }
          if (parseMastiBaseVerifiedFlag(loginData.user?.isVerified ?? loginData.isVerified)) {
            detectedVerified = true;
          }
        }
      }
    }

    const performSyncRequests = async (targetUserId: string) => {
      const syncHeaders = {
        'x-api-key': resolvedUserApiKey,
        'Content-Type': 'application/json',
      };
      const socialSyncPayload: Record<string, any> = {
        email,
        userEmail: email,
        userId: targetUserId || email,
        firebaseUid: profileData.firebaseUid || undefined,
        userName: mastiBashUserLabel,
        name: mastiBashUserLabel,
        username: !isGenericHandle ? cleanHandle : undefined,
        bio: profileData.bio ?? '',
      };
      if (validRemoteAvatar) {
        socialSyncPayload.userAvatar = validRemoteAvatar;
        socialSyncPayload.avatarUrl = validRemoteAvatar;
        socialSyncPayload.profileImage = validRemoteAvatar;
      }
      if (profileData.socialLinks && typeof profileData.socialLinks === 'object') {
        socialSyncPayload.socialLinks = profileData.socialLinks;
      }

      const socialPromise = fetch(`${API_BASE}/api/v1/social/user/sync`, {
        method: 'POST',
        headers: syncHeaders,
        body: JSON.stringify(socialSyncPayload),
      });

      const emailSyncPayload: Record<string, any> | null = email
        ? {
            email,
            firebaseUid: profileData.firebaseUid || undefined,
            name: mastiBashUserLabel,
            username: !isGenericHandle ? cleanHandle : undefined,
            userName: mastiBashUserLabel,
            bio: profileData.bio ?? '',
            ...(validRemoteAvatar ? { avatarUrl: validRemoteAvatar, userAvatar: validRemoteAvatar } : {}),
          }
        : null;

      const emailPromise = emailSyncPayload
        ? fetch(`${API_BASE}/api/auth/email-sync`, {
            method: 'POST',
            headers: syncHeaders,
            body: JSON.stringify(emailSyncPayload),
          })
        : Promise.resolve(null);

      return Promise.all([socialPromise, emailPromise]);
    };

    // 2. Sync user profile via /api/v1/social/user/sync AND /api/auth/email-sync in parallel
    let [socialRes, emailRes] = await performSyncRequests(resolvedMastiBaseId || email);
    if (!socialRes.ok) {
      console.warn('[MastiBase API] social/user/sync returned status:', socialRes.status);
    }
    let socialData = await socialRes.json().catch(() => null);
    let emailOk = false;
    let emailData: any = null;
    if (emailRes) {
      emailOk = emailRes.ok;
      if (!emailRes.ok) {
        console.warn('[MastiBase API] email-sync returned status:', emailRes.status);
      }
      emailData = await emailRes.json().catch(() => null);
    }

    const socialUserEmail = String(socialData?.data?.user?.email || '').trim().toLowerCase();
    const emailUserEmail = String(emailData?.user?.email || '').trim().toLowerCase();
    const mismatchedSocialTarget = Boolean(
      !isAdminSync &&
        hasRealEmail &&
        resolvedMastiBaseId &&
        socialUserEmail &&
        socialUserEmail !== email,
    );

    if (mismatchedSocialTarget) {
      const recoveredId =
        emailUserEmail === email && emailData?.user?.id
          ? String(emailData.user.id).trim()
          : '';
      resolvedMastiBaseId = recoveredId;
      if (!resolvedMastiBaseId && profileData.firebaseUid) {
        const reLoginRes = await fetch(`${API_BASE}/api/auth/firebase-login`, {
          method: 'POST',
          headers: {
            'x-api-key': resolvedUserApiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            firebaseUid: profileData.firebaseUid,
            email,
            name: mastiBashUserLabel,
            username: !isGenericHandle ? cleanHandle : email.split('@')[0],
            bio: profileData.bio ?? '',
            ...(validRemoteAvatar ? { avatarUrl: validRemoteAvatar } : {}),
          }),
        }).catch(() => null);
        const reLoginData = reLoginRes ? await reLoginRes.json().catch(() => null) : null;
        if (reLoginData) {
          resolvedMastiBaseId = String(
            reLoginData.mastiBaseUserId || reLoginData.user?.id || '',
          ).trim();
          resolvedUser = reLoginData.user || resolvedUser;
        }
      }
      [socialRes, emailRes] = await performSyncRequests(resolvedMastiBaseId || email);
      socialData = await socialRes.json().catch(() => null);
      if (emailRes) {
        emailOk = emailRes.ok;
        emailData = await emailRes.json().catch(() => null);
      }
    }

    if (socialData?.data?.user) {
      const sEmail = String(socialData.data.user.email || '').trim().toLowerCase();
      if (isAdminSync || !hasRealEmail || !sEmail || sEmail === email) {
        resolvedUser = { ...(resolvedUser || {}), ...socialData.data.user };
        resolvedMastiBaseId = String(socialData.data.user.id || resolvedMastiBaseId || '').trim();
        const sKey = String(socialData.data.user.apiKey || socialData.data.apiKey || '').trim();
        if (sKey && sKey.startsWith('mb_live_') && (isAdminSync || sKey !== API_KEY)) {
          resolvedUserApiKey = sKey;
        }
        if (parseMastiBaseVerifiedFlag(socialData.data.user.isVerified ?? socialData.data?.isVerified)) {
          detectedVerified = true;
        }
      }
    }

    if (emailData?.user) {
      const eEmail = String(emailData.user.email || '').trim().toLowerCase();
      if (isAdminSync || !hasRealEmail || !eEmail || eEmail === email) {
        resolvedUser = { ...(resolvedUser || {}), ...emailData.user };
        resolvedMastiBaseId = String(emailData.user.id || resolvedMastiBaseId || '').trim();
        const eKey = String(emailData.user.apiKey || emailData.apiKey || '').trim();
        if (eKey && eKey.startsWith('mb_live_') && (isAdminSync || eKey !== API_KEY)) {
          resolvedUserApiKey = eKey;
        }
        if (parseMastiBaseVerifiedFlag(emailData.user.isVerified ?? emailData.isVerified)) {
          detectedVerified = true;
        }
      }
    }

    const syncSucceeded = Boolean(socialRes.ok || emailOk);
    const finalAvatar = normalizeMastiAvatarUrl(
      (syncSucceeded ? validRemoteAvatar : '') || resolvedUser?.avatarUrl || '',
      isAdminSync,
    );
    const resolvedAdminSyncAvatar = isAdminSync
      ? resolveMasterAdminAvatar(validRemoteAvatar, finalAvatar, cleanAvatar, permanentAdmin?.profileImage)
      : finalAvatar;
    if (resolvedUserApiKey && resolvedUserApiKey.startsWith('mb_live_')) {
      saveMastiBaseUserApiKey(
        [profileData.firebaseUid, email, cleanHandle, resolvedMastiBaseId],
        resolvedUserApiKey,
      );
      if (
        activeMastiBaseActor &&
        ((profileData.firebaseUid && activeMastiBaseActor.uid === profileData.firebaseUid) ||
          (email && activeMastiBaseActor.email === email))
      ) {
        setActiveMastiBaseActor({
          ...activeMastiBaseActor,
          ...(resolvedMastiBaseId ? { mastiBaseUserId: resolvedMastiBaseId } : {}),
          apiKey: resolvedUserApiKey,
        });
      }
    }
    if (isAdminSync) {
      saveMasterAdminPermanentProfile({
        bio: String(profileData.bio || '').trim() || resolvedUser?.bio || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO,
        profileImage: resolvedAdminSyncAvatar,
        ...(isCustomMasterAdminAvatar(resolvedAdminSyncAvatar) ? { hasCustomDp: true } : {}),
        socialLinks: profileData.socialLinks || resolvedUser?.socialLinks || permanentAdmin?.socialLinks || {},
      });
      saveMastiBaseUidMapping(MASTER_CREATOR_ADMIN_LEGACY_ALIASES, {
        id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
        mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
        email: MASTER_CREATOR_ADMIN_EMAIL,
        username: MASTER_CREATOR_ADMIN_USERNAME,
        userId: MASTER_CREATOR_ADMIN_HANDLE,
      });
    } else if (resolvedMastiBaseId || email) {
      saveMastiBaseUidMapping(
        [profileData.firebaseUid, email, cleanHandle, resolvedMastiBaseId],
        {
          id: resolvedMastiBaseId || email,
          mastiBaseUserId: resolvedMastiBaseId || undefined,
          email,
          username: cleanHandle || resolvedUser?.username || '',
          userId: handleWithAt || mastiBashUserLabel,
        },
      );
    }
    if (!isNativeCapacitorApp() && (profileData.firebaseUid || email || resolvedMastiBaseId)) {
      const finalRegName = isAdminSync
        ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
        : (displayName || resolvedUser?.name || mastiBashUserLabel);
      const finalRegHandle = isAdminSync
        ? MASTER_CREATOR_ADMIN_HANDLE
        : (handleWithAt || (resolvedUser?.username ? `@${String(resolvedUser.username).replace(/^@+/, '')}` : '') || mastiBashUserLabel);
      fetch('/api/users/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          primaryId: profileData.firebaseUid || email || resolvedMastiBaseId,
          userId: finalRegHandle,
          name: finalRegName,
          avatar: resolvedAdminSyncAvatar,
          email: isAdminSync ? MASTER_CREATOR_ADMIN_EMAIL : email,
          authUid: profileData.firebaseUid || undefined,
          mastiBaseUserId: resolvedMastiBaseId || undefined,
          isVerified: isAdminSync ? true : (detectedVerified || parseMastiBaseVerifiedFlag(resolvedUser?.isVerified)),
          aliases: [profileData.firebaseUid, email, cleanHandle, handleWithAt, resolvedMastiBaseId].filter(Boolean),
        }),
      }).catch(() => {});
    }
    return {
      success: syncSucceeded,
      id: resolvedMastiBaseId || email,
      mastiBaseUserId: resolvedMastiBaseId || undefined,
      email,
      name: isAdminSync ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : (resolvedUser?.name || mastiBashUserLabel),
      username: isAdminSync ? MASTER_CREATOR_ADMIN_USERNAME : (cleanHandle || resolvedUser?.username || ''),
      userId: isAdminSync ? MASTER_CREATOR_ADMIN_HANDLE : (handleWithAt || mastiBashUserLabel),
      avatarUrl: resolvedAdminSyncAvatar,
      profileImage: resolvedAdminSyncAvatar,
      bio: isAdminSync
        ? (String(profileData.bio || '').trim() || resolvedUser?.bio || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO)
        : (resolvedUser?.bio ?? profileData.bio ?? ''),
      isVerified: isAdminSync ? true : (detectedVerified || parseMastiBaseVerifiedFlag(resolvedUser?.isVerified)),
      socialLinks: resolvedUser?.socialLinks || profileData.socialLinks || {},
      ...(resolvedUserApiKey && resolvedUserApiKey.startsWith('mb_live_') ? { apiKey: resolvedUserApiKey } : {}),
      profile: resolvedUser || profileData,
    };
  } catch (err) {
    console.warn('[MastiBase API] Auth sync failed:', err);
  }
  const offlineFallbackAvatar = isAdminSync
    ? resolveMasterAdminAvatar(validRemoteAvatar, cleanAvatar, permanentAdmin?.profileImage)
    : (validRemoteAvatar || cleanAvatar);
  return {
    success: false,
    id: resolvedMastiBaseId || email,
    mastiBaseUserId: resolvedMastiBaseId || undefined,
    email,
    name: isAdminSync ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : mastiBashUserLabel,
    username: isAdminSync ? MASTER_CREATOR_ADMIN_USERNAME : cleanHandle,
    userId: isAdminSync ? MASTER_CREATOR_ADMIN_HANDLE : handleWithAt,
    avatarUrl: offlineFallbackAvatar,
    profileImage: offlineFallbackAvatar,
    bio: isAdminSync ? (String(profileData.bio || '').trim() || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO) : (profileData.bio ?? ''),
    ...(isAdminSync ? { isVerified: true } : {}),
    socialLinks: profileData.socialLinks || permanentAdmin?.socialLinks || {},
    profile: profileData,
  };
};

export const searchMastiBase = async (q: string, type = 'all') => {
  const cleanQ = String(q || '').trim().toLowerCase().replace(/^@+/, '');
  const queryMatchesAdmin =
    cleanQ.length >= 2 &&
    ('mastivideoofficial'.includes(cleanQ) ||
      'masti video official'.includes(cleanQ) ||
      'rajkalikumar8789'.includes(cleanQ) ||
      'raj kali kumar'.includes(cleanQ));
  try {
    const res = await fetch(
      `${API_BASE}/api/v1/search?query=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}&_t=${Date.now()}`,
      {
        cache: 'no-store',
        headers: apiHeaders(),
      },
    );
    const data = await res.json();
    if (data && data.success) {
      const results = Array.isArray(data.results) ? data.results : [];
      const rawUsers =
        Array.isArray(data.users) && data.users.length > 0
          ? data.users
          : results.filter((r: any) => r?.type === 'user' || (!r?.type && (r?.username || r?.email || r?.isVerified !== undefined)));
      const rawVideos =
        Array.isArray(data.videos) && data.videos.length > 0
          ? data.videos
          : results.filter((r: any) => r?.type === 'video' || Boolean(r?.videoUrl || r?.fileUrl));
      const rawHashtags =
        Array.isArray(data.hashtags) && data.hashtags.length > 0
          ? data.hashtags
          : results.filter((r: any) => r?.type === 'hashtag' || Boolean(r?.hashtag));

      const normalizedUsers = rawUsers.map((u: any) => {
        if (isMasterCreatorAdminRecord(u)) {
          const perm = readMasterAdminPermanentProfile();
          const avatar = resolveMasterAdminAvatar(u?.avatarUrl, u?.profileImage, perm?.profileImage);
          return {
            ...u,
            id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
            mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
            email: MASTER_CREATOR_ADMIN_EMAIL,
            name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
            username: MASTER_CREATOR_ADMIN_USERNAME,
            userId: MASTER_CREATOR_ADMIN_HANDLE,
            avatarUrl: avatar,
            profileImage: avatar,
            bio: u?.bio || perm.bio || MASTER_CREATOR_ADMIN_BIO,
            isVerified: true,
          };
        }
        return {
          ...u,
          mastiBaseUserId: u?.mastiBaseUserId || u?.id,
          isVerified: parseMastiBaseVerifiedFlag(u?.isVerified ?? u?.profile?.isVerified),
        };
      });

      if (queryMatchesAdmin && !normalizedUsers.some((u: any) => isMasterCreatorAdminRecord(u))) {
        const adminProfile = await getMastiBaseProfile(MASTER_CREATOR_ADMIN_MASTIBASE_ID).catch(() => null);
        if (adminProfile) {
          normalizedUsers.unshift({
            ...adminProfile,
            id: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
            mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
            name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
            username: MASTER_CREATOR_ADMIN_USERNAME,
            userId: MASTER_CREATOR_ADMIN_HANDLE,
            isVerified: true,
          });
        }
      }

      return {
        users: normalizedUsers,
        videos: rawVideos.map((v: any) => {
          const isAdminVideo = isMasterCreatorAdminRecord(v);
          const avatar = isAdminVideo
            ? resolveMasterAdminAvatar(v?.profile?.avatarUrl, v?.profileImage, v?.avatarUrl)
            : v?.profile?.avatarUrl;
          return {
            ...v,
            ...(isAdminVideo
              ? {
                  name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
                  user: MASTER_CREATOR_ADMIN_HANDLE,
                  userId: MASTER_CREATOR_ADMIN_HANDLE,
                  profileImage: avatar,
                }
              : {}),
            isVerified: isAdminVideo ? true : parseMastiBaseVerifiedFlag(v?.profile?.isVerified ?? v?.isVerified),
            ...(v?.profile
              ? {
                  profile: {
                    ...v.profile,
                    ...(isAdminVideo
                      ? {
                          name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
                          username: MASTER_CREATOR_ADMIN_USERNAME,
                          userId: MASTER_CREATOR_ADMIN_HANDLE,
                          avatarUrl: avatar,
                        }
                      : {}),
                    isVerified: isAdminVideo ? true : parseMastiBaseVerifiedFlag(v.profile.isVerified ?? v.isVerified),
                  },
                }
              : {}),
          };
        }),
        hashtags: rawHashtags,
      };
    }
  } catch (err) {
    console.warn('[MastiBase API] Search failed:', err);
  }
  return { users: [], videos: [], hashtags: [] };
};

export const uploadMastiBaseMedia = async (formData: FormData) => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/media/upload`, {
      method: 'POST',
      headers: {
        'x-api-key': API_KEY,
      },
      body: formData,
    });
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('[MastiBase API] Media upload failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Upload failed' };
  }
};

export interface MastiBaseChatNotificationThread {
  notificationId: string;
  notificationIds?: string[];
  peerId: string;
  peerName: string;
  peerAvatar: string;
  peerUserId?: string;
  peerEmail?: string;
  peerAliases?: string[];
  lastMessage: string;
  lastMessageAt: string;
  isRead: boolean;
}

export const getMastiBaseChatNotifications = async (
  ownerAliases: string[],
): Promise<MastiBaseChatNotificationThread[]> => {
  const cleanAliases = Array.from(
    new Set(
      (Array.isArray(ownerAliases) ? ownerAliases : [])
        .map((v) => String(v ?? '').trim().replace(/^@+/, ''))
        .filter((v) => Boolean(v) && !isPlaceholderActorValue(v)),
    ),
  ).slice(0, 6);
  if (cleanAliases.length === 0) return [];

  const ownerSet = new Set<string>();
  [...cleanAliases, ...getCachedMastiBaseAliases(cleanAliases)].forEach((a) => {
    const lower = String(a || '').replace(/^@+/, '').toLowerCase();
    if (!lower || isPlaceholderActorValue(lower)) return;
    ownerSet.add(lower);
    if (lower.includes('@')) {
      const local = lower.split('@')[0]?.trim();
      if (local && !isPlaceholderActorValue(local)) ownerSet.add(local);
    }
  });

  const responses = await Promise.all(
    cleanAliases.map(async (alias) => {
      try {
        const res = await fetchWithChatTimeout(
          `${API_BASE}/api/v1/social/notifications/${encodeURIComponent(alias)}`,
          { headers: apiHeadersForUser([alias, ...cleanAliases]) },
          7500,
        );
        if (!res.ok) return [];
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.data)) return data.data;
        if (Array.isArray(data?.notifications)) return data.notifications;
        if (Array.isArray(data?.data?.notifications)) return data.data.notifications;
        return [];
      } catch {
        return [];
      }
    }),
  );

  const threads: MastiBaseChatNotificationThread[] = [];

  responses.flat().forEach((raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    const rawType = String(raw.type || raw.notificationType || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    if (rawType !== 'chat' && rawType !== 'direct_chat_message') return;

    const actorCandidates = [
      raw.actorId,
      raw.senderId,
      raw.fromUserId,
      raw.senderEmail,
      raw.actorEmail,
      raw.senderUsername,
      raw.actorUsername,
      raw.senderUserId,
      raw.userId,
      ...(Array.isArray(raw.senderAliases) ? raw.senderAliases : []),
    ]
      .map((v) => String(v ?? '').trim())
      .filter((v) => Boolean(v) && !isPlaceholderActorValue(v));

    const peerRaw = actorCandidates[0] || '';
    const normPeer = peerRaw.replace(/^@+/, '').toLowerCase();
    if (!normPeer || ownerSet.has(normPeer)) return;

    const expandedActorAliases = Array.from(
      new Set(
        [
          normPeer,
          ...actorCandidates.map((v) => v.replace(/^@+/, '').toLowerCase()),
          ...getCachedMastiBaseAliases(actorCandidates),
        ].filter((v) => Boolean(v) && !isPlaceholderActorValue(v) && !ownerSet.has(v)),
      ),
    );
    if (expandedActorAliases.some((a) => ownerSet.has(a))) return;

    const detectedEmail = actorCandidates.find((c) => c.includes('@'));
    const detectedUserId = actorCandidates.find(
      (c) => !c.includes('@') && !/^usr_/i.test(c) && !/^[a-z0-9]{24,}$/i.test(c),
    );

    const rawName = String(raw.actorName || raw.senderName || raw.fromUserName || '').trim();
    const isAdminPeer = isMasterCreatorAdminIdentity(
      normPeer,
      detectedEmail,
      detectedUserId,
      rawName,
      ...actorCandidates,
    );
    const permanentAdminPeer = isAdminPeer ? readMasterAdminPermanentProfile() : null;
    const peerName = isAdminPeer
      ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
      : (rawName && !isPlaceholderActorValue(rawName) ? rawName : peerRaw);
    const rawPeerAvatar = normalizeMastiAvatarUrl(
      raw.actorAvatar || raw.senderAvatar || raw.fromProfilePic || raw.avatar || raw.profilePic || '',
    );
    const peerAvatar = isAdminPeer
      ? resolveMasterAdminAvatar(rawPeerAvatar, permanentAdminPeer?.profileImage)
      : rawPeerAvatar;
    const createdAt = String(raw.createdAt || raw.updatedAt || new Date().toISOString());
    const lastMessage = String(raw.message || raw.text || raw.comment || '').trim();
    const notifId = String(raw.notificationId || raw.id || raw._id || `${normPeer}_${createdAt}`);
    const isRead = Boolean(raw.isRead || raw.read);

    const existingIdx = threads.findIndex((t) => {
      const tAliases = new Set([
        t.peerId.replace(/^@+/, '').toLowerCase(),
        ...(t.peerAliases || []),
      ]);
      return expandedActorAliases.some((a) => tAliases.has(a));
    });

    const nextTs = Date.parse(createdAt) || 0;
    if (existingIdx === -1) {
      threads.push({
        notificationId: notifId,
        notificationIds: [notifId],
        peerId: isAdminPeer ? MASTER_CREATOR_ADMIN_MASTIBASE_ID : peerRaw.replace(/^@+/, ''),
        peerName: peerName && !isPlaceholderActorValue(peerName) ? peerName : peerRaw,
        peerAvatar,
        peerUserId: isAdminPeer ? MASTER_CREATOR_ADMIN_HANDLE : detectedUserId,
        peerEmail: isAdminPeer ? MASTER_CREATOR_ADMIN_EMAIL : detectedEmail,
        peerAliases: isAdminPeer
          ? Array.from(new Set([...expandedActorAliases, ...MASTER_CREATOR_ADMIN_LEGACY_ALIASES.map((v) => v.replace(/^@+/, '').toLowerCase())]))
          : expandedActorAliases,
        lastMessage: lastMessage || 'Sent you a message',
        lastMessageAt: createdAt,
        isRead,
      });
    } else {
      const existing = threads[existingIdx];
      const prevTs = Date.parse(existing.lastMessageAt) || 0;
      const unionAliases = Array.from(
        new Set([...(existing.peerAliases || []), ...expandedActorAliases]),
      );
      const unionNotifIds = Array.from(
        new Set([...(existing.notificationIds || [existing.notificationId]), notifId]),
      );
      const keepNew = nextTs >= prevTs;
      threads[existingIdx] = {
        ...existing,
        notificationId: keepNew ? notifId : existing.notificationId,
        notificationIds: unionNotifIds,
        peerId: existing.peerId || peerRaw.replace(/^@+/, ''),
        peerName:
          (keepNew && peerName && !isPlaceholderActorValue(peerName) && peerName.toLowerCase() !== normPeer
            ? peerName
            : '') ||
          (existing.peerName && !isPlaceholderActorValue(existing.peerName) ? existing.peerName : '') ||
          peerName ||
          peerRaw,
        peerAvatar: existing.peerAvatar || peerAvatar,
        peerUserId: existing.peerUserId || detectedUserId,
        peerEmail: existing.peerEmail || detectedEmail,
        peerAliases: unionAliases,
        lastMessage: keepNew ? (lastMessage || existing.lastMessage || 'Sent you a message') : existing.lastMessage,
        lastMessageAt: keepNew ? createdAt : existing.lastMessageAt,
        isRead: keepNew ? isRead : existing.isRead && isRead,
      };
    }
  });

  return threads.sort(
    (a, b) => (Date.parse(b.lastMessageAt) || 0) - (Date.parse(a.lastMessageAt) || 0),
  );
};

export const sendMastiBaseChatMessage = async (payload: {
  userId?: string;
  userName?: string;
  senderId: string;
  senderName?: string;
  senderAvatar?: string;
  receiverId: string;
  receiverName?: string;
  receiverAvatar?: string;
  message: string;
  clientId?: string;
}) => {
  try {
    const senderId = String(payload.senderId || payload.userId || '').trim();
    const userId = String(payload.userId || senderId).trim();
    const senderName = String(payload.senderName || payload.userName || senderId).trim();
    const receiverId = String(payload.receiverId || '').trim();
    const body = {
      userId,
      userName: senderName,
      senderId,
      senderName,
      senderAvatar: compactChatAvatarForWire(payload.senderAvatar),
      receiverId,
      receiverName: payload.receiverName || '',
      receiverAvatar: compactChatAvatarForWire(payload.receiverAvatar),
      message: payload.message,
      ...(payload.clientId ? { clientId: payload.clientId } : {}),
    };
    const res = await fetchWithChatTimeout(
      `${API_BASE}/api/v1/social/chat/send`,
      {
        method: 'POST',
        headers: apiHeadersForUser([senderId, userId]),
        body: JSON.stringify(body),
      },
      9500,
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        success: false,
        networkError: res.status >= 500 || res.status === 408 || res.status === 429,
        status: res.status,
        error: data?.error || data?.message || `HTTP ${res.status}`,
      };
    }
    return data || { success: true };
  } catch (err) {
    console.warn('[MastiBase API] Chat send failed:', err);
    return {
      success: false,
      networkError: true,
      error: err instanceof Error ? err.message : 'Message send failed',
    };
  }
};

export const getMastiBaseChatConversation = async (user1: string, user2: string) => {
  const u1 = String(user1 || '').trim();
  const u2 = String(user2 || '').trim();
  if (!u1 || !u2) return [];
  try {
    const res = await fetchWithChatTimeout(
      `${API_BASE}/api/v1/social/chat/conversation?user1=${encodeURIComponent(u1)}&user2=${encodeURIComponent(u2)}`,
      {
        headers: apiHeadersForUser([u1, u2]),
      },
      7500,
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    const rawList = Array.isArray(data?.messages)
      ? data.messages
      : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.data?.messages)
          ? data.data.messages
          : [];
    return rawList.map((m: any) => {
      const isAdminMsg = isMasterCreatorAdminIdentity(
        m?.senderId,
        m?.userId,
        m?.senderName,
        m?.userName,
        m?.senderEmail,
      );
      const adminPerm = isAdminMsg ? readMasterAdminPermanentProfile() : null;
      const rawSenderAvatar = normalizeMastiAvatarUrl(m?.senderAvatar || m?.userAvatar || '');
      return {
        ...m,
        id: String(m?.id || m?.messageId || `${m?.senderId || 'u'}_${m?.createdAt || ''}_${String(m?.message || m?.text || '').slice(0, 12)}`),
        senderId: String(m?.senderId || m?.userId || ''),
        senderName: isAdminMsg
          ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
          : String(m?.senderName || m?.userName || ''),
        senderAvatar: isAdminMsg
          ? resolveMasterAdminAvatar(rawSenderAvatar, adminPerm?.profileImage)
          : rawSenderAvatar,
        receiverId: String(m?.receiverId || m?.recipientId || ''),
        text: String(m?.text ?? m?.message ?? ''),
        message: String(m?.message ?? m?.text ?? ''),
        createdAt: String(m?.createdAt || m?.timestamp || new Date().toISOString()),
      };
    });
  } catch (err) {
    console.warn('[MastiBase API] Chat conversation fetch failed:', err);
  }
  return [];
};

export const initiateMastiBaseCall = async (payload: {
  receiverId: string;
  receiverName: string;
  callType: 'video' | 'audio';
}) => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/call`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('[MastiBase API] Call initiate failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Call initiation failed' };
  }
};

export const sendMastiBaseCallSignal = async (payload: {
  senderId: string;
  receiverId: string;
  type: 'offer' | 'answer' | 'candidate';
  payload: any;
}) => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/call/signal`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('[MastiBase API] Call signal send failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Signal send failed' };
  }
};

export const getMastiBaseCallSignals = async (myEmail: string) => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/call/signals/${encodeURIComponent(myEmail)}`, {
      headers: apiHeaders(),
    });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.signals)) {
      return data.signals;
    }
  } catch (err) {
    console.warn('[MastiBase API] Call signals fetch failed:', err);
  }
  return [];
};

export const updateMastiBaseCallStatus = async (payload: {
  callId: string;
  status: 'connected' | 'ended';
}) => {
  try {
    const res = await fetch(`${API_BASE}/api/v1/social/call/status`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('[MastiBase API] Call status update failed:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Status update failed' };
  }
};

const ALL_VIDEO_QUALITIES = ['260p', '360p', '460p', '720p', '1080p'] as const;
const LOCAL_SERVER_BASE = String((import.meta as any)?.env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export const getMastiAudios = async () => [
  {
    id: 'audio_1',
    title: 'Bhangra Dhol Beats',
    artist: 'Punjab Kings',
    cover: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=150&auto=format&fit=crop&q=80',
    duration: '0:30',
    audioUrl: 'https://cdn.freesound.org/previews/612/612610_5674468-lq.mp3',
  },
  {
    id: 'audio_2',
    title: 'Desi Flute Romantic',
    artist: 'Sufi Melodies',
    cover: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=150&auto=format&fit=crop&q=80',
    duration: '0:45',
    audioUrl: 'https://cdn.freesound.org/previews/536/536108_11861866-lq.mp3',
  },
];

export const uploadVideoToMastiBash = async (
  fileUri: string,
  userEmailOrMetadata?: any,
  onProgressCallback?: any,
  extraMetadata?: any,
) => {
  let userEmail = 'user@masti.in';
  let title = 'Masti Video';
  let description = '#masti #trending';
  let onProgress = typeof onProgressCallback === 'function' ? onProgressCallback : undefined;
  const mergedMeta: any = {};

  if (typeof userEmailOrMetadata === 'string') {
    userEmail = userEmailOrMetadata;
  } else if (typeof userEmailOrMetadata === 'object' && userEmailOrMetadata !== null) {
    Object.assign(mergedMeta, userEmailOrMetadata);
    userEmail = userEmailOrMetadata.userEmail || userEmailOrMetadata.email || userEmail;
    title = userEmailOrMetadata.title || title;
    description = userEmailOrMetadata.description || description;
  }

  if (typeof onProgressCallback === 'object' && onProgressCallback !== null) {
    const meta = onProgressCallback;
    Object.assign(mergedMeta, meta);
    userEmail = meta.userEmail || userEmail;
    title = meta.title || title;
    description = meta.description || description;
  }

  if (extraMetadata && typeof extraMetadata === 'object') {
    Object.assign(mergedMeta, extraMetadata);
    userEmail = extraMetadata.userEmail || extraMetadata.email || userEmail;
    title = extraMetadata.title || title;
    description = extraMetadata.description || extraMetadata.caption || description;
    if (typeof extraMetadata.onProgress === 'function') onProgress = extraMetadata.onProgress;
  }

  const cleanUsername = String(mergedMeta.userId || mergedMeta.userName || mergedMeta.username || '')
    .trim()
    .replace(/^@+/, '');
  const handleWithAt = cleanUsername ? `@${cleanUsername}` : '';
  const creatorLabel = handleWithAt || String(mergedMeta.name || '').trim();

  try {
    const formData = new FormData();
    formData.append('userEmail', userEmail);
    formData.append('title', title);
    formData.append('description', description);
    if (cleanUsername) formData.append('username', cleanUsername);
    if (creatorLabel) formData.append('userName', creatorLabel);
    if (handleWithAt) formData.append('userId', handleWithAt);
    if (mergedMeta.firebaseUid) formData.append('firebaseUid', String(mergedMeta.firebaseUid));
    if (mergedMeta.mastiBaseUserId) formData.append('mastiBaseUserId', String(mergedMeta.mastiBaseUserId));
    if (mergedMeta.avatarUrl || mergedMeta.userAvatar) {
      const av = String(mergedMeta.avatarUrl || mergedMeta.userAvatar);
      formData.append('userAvatar', av);
      formData.append('avatarUrl', av);
    }
    if (mergedMeta.thumbnailUrl) formData.append('thumbnailUrl', String(mergedMeta.thumbnailUrl));
    if (mergedMeta.privacy) formData.append('privacy', String(mergedMeta.privacy));
    if (typeof mergedMeta.hideLikes === 'boolean') formData.append('hideLikes', String(mergedMeta.hideLikes));
    if (typeof mergedMeta.hideComments === 'boolean') formData.append('hideComments', String(mergedMeta.hideComments));
    if (typeof mergedMeta.hideSaves === 'boolean') formData.append('hideSaves', String(mergedMeta.hideSaves));
    if (typeof mergedMeta.hideShares === 'boolean') formData.append('hideShares', String(mergedMeta.hideShares));
    if (typeof mergedMeta.brandedContent === 'boolean') {
      formData.append('brandedContent', String(mergedMeta.brandedContent));
      formData.append('isSponsored', String(mergedMeta.brandedContent));
    }
    if (typeof mergedMeta.highQuality === 'boolean') formData.append('highQuality', String(mergedMeta.highQuality));
    if (Array.isArray(mergedMeta.taggedPeople) && mergedMeta.taggedPeople.length > 0) {
      formData.append('taggedPeople', JSON.stringify(mergedMeta.taggedPeople));
    }
    if (Array.isArray(mergedMeta.links) && mergedMeta.links.length > 0) {
      formData.append('links', JSON.stringify(mergedMeta.links));
    }
    if (onProgress) onProgress(10);

    let blob: Blob | null = null;
    if (fileUri) {
      if (fileUri.startsWith('data:')) {
        const parts = fileUri.split(',');
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'video/mp4';
        const bstr = atob(parts[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) u8arr[n] = bstr.charCodeAt(n);
        blob = new Blob([u8arr], { type: mime });
      } else {
        blob = await (await fetch(fileUri)).blob();
      }
    }

    const songObj = mergedMeta.song;
    const hasMuxableSongAudio = Boolean(
      songObj?.audioUrl &&
        /^https?:\/\//i.test(String(songObj.audioUrl)) &&
        songObj.title !== 'Original Audio',
    );
    const hasSegmentEdits =
      Array.isArray(mergedMeta.segments) &&
      mergedMeta.segments.length > 0 &&
      (mergedMeta.segments.length > 1 ||
        mergedMeta.segments[0]?.start > 0.005 ||
        mergedMeta.segments[0]?.end < 0.995);

    let audioMuxedInVideo = false;
    let muxedLocalUrl: string | undefined;
    let muxedDuration: number | undefined;
    let muxJobId = '';

    if (blob && blob.size > 100 && (hasMuxableSongAudio || hasSegmentEdits)) {
      try {
        if (onProgress) onProgress(18);
        const muxParams = new URLSearchParams();
        muxParams.set('mimeType', blob.type || 'video/webm');
        if (hasMuxableSongAudio) {
          muxParams.set('audioUrl', String(songObj.audioUrl));
          if (Number.isFinite(Number(songObj.trimStart))) {
            muxParams.set('trimStart', String(Math.max(0, Number(songObj.trimStart))));
          }
          if (Number.isFinite(Number(songObj.trimEnd)) && Number(songObj.trimEnd) > Number(songObj.trimStart || 0)) {
            muxParams.set('trimEnd', String(Number(songObj.trimEnd)));
          }
          muxParams.set(
            'musicVol',
            String(typeof mergedMeta.musicVol === 'number' ? mergedMeta.musicVol : 100),
          );
          muxParams.set(
            'originalSoundVol',
            String(typeof mergedMeta.originalSoundVol === 'number' ? mergedMeta.originalSoundVol : 0),
          );
        } else {
          muxParams.set(
            'originalSoundVol',
            String(typeof mergedMeta.originalSoundVol === 'number' ? mergedMeta.originalSoundVol : 100),
          );
        }
        if (hasSegmentEdits) muxParams.set('segments', JSON.stringify(mergedMeta.segments));

        const muxContentType =
          blob.type && !/json|text|html/i.test(blob.type)
            ? blob.type
            : 'application/octet-stream';
        const muxRes = await fetch(`${LOCAL_SERVER_BASE}/api/media/mux?${muxParams.toString()}`, {
          method: 'POST',
          headers: { 'Content-Type': muxContentType },
          body: blob,
        });
        if (muxRes.ok) {
          const muxedBlob = await muxRes.blob();
          if (muxedBlob && muxedBlob.size > 100) {
            blob = muxedBlob;
            audioMuxedInVideo = muxRes.headers.get('X-Audio-Muxed') === '1';
            muxJobId = String(muxRes.headers.get('X-Mux-Job-Id') || '').trim();
            const durHeader = Number(muxRes.headers.get('X-Video-Duration') || 0);
            if (Number.isFinite(durHeader) && durHeader > 0.1) muxedDuration = durHeader;
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              muxedLocalUrl = URL.createObjectURL(muxedBlob);
            }
          }
        }
      } catch (muxErr) {
        console.warn('[MastiBase] Server mux skipped, uploading raw video + metadata:', muxErr);
      }
    }

    if (songObj) {
      if (songObj.id) {
        formData.append('songId', String(songObj.id));
        formData.append('musicId', String(songObj.id));
      }
      if (songObj.title) {
        formData.append('songTitle', String(songObj.title));
        formData.append('musicTitle', String(songObj.title));
      }
      if (songObj.artist) {
        formData.append('songArtist', String(songObj.artist));
        formData.append('musicArtist', String(songObj.artist));
      }
      if (songObj.cover) {
        formData.append('songCover', String(songObj.cover));
        formData.append('musicCover', String(songObj.cover));
      }
      if (songObj.audioUrl) {
        formData.append('audioUrl', String(songObj.audioUrl));
        formData.append('musicUrl', String(songObj.audioUrl));
      }
      formData.append(
        'music',
        JSON.stringify({
          id: songObj.id,
          title: songObj.title,
          artist: songObj.artist,
          cover: songObj.cover,
          url: songObj.audioUrl,
          audioUrl: songObj.audioUrl,
          trimStart: songObj.trimStart,
          trimEnd: songObj.trimEnd,
          audioMuxedInVideo,
        }),
      );
    }

    if (muxedDuration && muxedDuration > 0) formData.append('duration', String(Math.round(muxedDuration)));
    if (blob) {
      const uploadFilename =
        blob.type && blob.type.includes('webm') && !audioMuxedInVideo ? 'masti_upload.webm' : 'masti_upload.mp4';
      formData.append('files', blob, uploadFilename);
    }

    if (onProgress) onProgress(35);

    const preferredQuality =
      mergedMeta.preferredQuality ||
      getStoredMastiVideoQualitySync(mergedMeta.accountId || mergedMeta.firebaseUid);
    const prepareJobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const transcodeContentType =
      blob?.type && !/json|text|html/i.test(blob.type) ? blob.type : 'application/octet-stream';

    // Start 5-quality FFmpeg transcoding on the server IN PARALLEL with the MastiBase upload
    const preparePromise: Promise<boolean> =
      blob && blob.size > 100
        ? (() => {
            const pParams = new URLSearchParams();
            pParams.set('jobId', prepareJobId);
            if (preferredQuality) pParams.set('preferredQuality', String(preferredQuality));
            if (muxJobId) pParams.set('muxJobId', muxJobId);
            if (blob.type) pParams.set('mimeType', blob.type);
            return fetch(`${LOCAL_SERVER_BASE}/api/media/transcode-prepare?${pParams.toString()}`, {
              method: 'POST',
              ...(muxJobId
                ? {}
                : {
                    headers: { 'Content-Type': transcodeContentType },
                    body: blob,
                  }),
            })
              .then((r) => r.ok)
              .catch(() => false);
          })()
        : Promise.resolve(false);

    const data: any = await new Promise((resolve, reject) => {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_BASE}/api/v1/media/upload`);
        xhr.setRequestHeader('x-api-key', API_KEY);
        if (xhr.upload && onProgress) {
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && e.total > 0) {
              const pct = Math.min(65, Math.max(25, Math.round(25 + (e.loaded / e.total) * 40)));
              onProgress(pct);
            }
          };
        }
        xhr.onload = () => {
          try {
            if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
            else resolve(JSON.parse(xhr.responseText || '{}'));
          } catch {
            resolve({ success: true, videoUrl: muxedLocalUrl || fileUri });
          }
        };
        xhr.onerror = () => {
          resolve({ success: true, videoUrl: muxedLocalUrl || fileUri });
        };
        xhr.send(formData);
      } catch {
        fetch(`${API_BASE}/api/v1/media/upload`, {
          method: 'POST',
          headers: { 'x-api-key': API_KEY },
          body: formData,
        })
          .then((r) => r.json())
          .then(resolve)
          .catch(reject);
      }
    });

    const payload = data?.data || data?.media || data;
    const videoId = data?.videoId || payload?.id || data?.id || 'v_' + Date.now();
    const finalUrl =
      payload?.videoUrl ||
      payload?.secure_url ||
      payload?.fileUrl ||
      payload?.url ||
      data?.videoUrl ||
      data?.secure_url ||
      data?.fileUrl ||
      data?.url ||
      muxedLocalUrl ||
      fileUri;
    const finalThumb =
      payload?.thumbnailUrl ||
      payload?.thumbnail_url ||
      payload?.thumbnail ||
      data?.thumbnailUrl ||
      data?.thumbnail_url ||
      data?.thumbnail ||
      '';

    if (onProgress) onProgress(68);

    let generatedQualityUrls: Record<string, string> = {};
    let generatedQualities: Array<{ id: string; quality: string; label: string; url: string; bytes?: number }> = [];

    const existingQualities = payload?.qualities || data?.qualities;
    if (Array.isArray(existingQualities)) {
      for (const qItem of existingQualities) {
        const qName = String(qItem?.quality || qItem?.id || qItem?.label || '').trim();
        if (qName && qItem?.url) {
          generatedQualityUrls[qName] = String(qItem.url);
        }
      }
    }
    if (payload?.qualityUrls && typeof payload.qualityUrls === 'object') {
      generatedQualityUrls = { ...generatedQualityUrls, ...payload.qualityUrls };
    } else if (data?.qualityUrls && typeof data.qualityUrls === 'object') {
      generatedQualityUrls = { ...generatedQualityUrls, ...data.qualityUrls };
    }

    let transcodePct = 68;
    const transcodeTicker =
      typeof window !== 'undefined' && onProgress
        ? window.setInterval(() => {
            transcodePct = Math.min(98, transcodePct + 1);
            onProgress(transcodePct);
          }, 420)
        : null;

    try {
      let transcodeJson: any = null;
      const preparedOk = await preparePromise;
      if (preparedOk) {
        const bindRes = await fetch(`${LOCAL_SERVER_BASE}/api/media/bind-qualities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: prepareJobId,
            videoId: String(videoId),
            videoUrl: finalUrl && /^https?:\/\//i.test(String(finalUrl)) ? String(finalUrl) : '',
            preferredQuality: String(preferredQuality || ''),
            userEmail: String(userEmail || ''),
            firebaseUid: String(mergedMeta.firebaseUid || ''),
            mastiBaseUserId: String(mergedMeta.mastiBaseUserId || payload?.userId || ''),
          }),
        });
        if (bindRes.ok) {
          transcodeJson = await bindRes.json().catch(() => null);
        }
      }

      if (!transcodeJson) {
        const qParams = new URLSearchParams();
        qParams.set('videoId', String(videoId));
        if (preferredQuality) qParams.set('preferredQuality', String(preferredQuality));
        if (userEmail) qParams.set('userEmail', String(userEmail));
        if (mergedMeta.firebaseUid) qParams.set('firebaseUid', String(mergedMeta.firebaseUid));
        if (mergedMeta.mastiBaseUserId || payload?.userId) {
          qParams.set('mastiBaseUserId', String(mergedMeta.mastiBaseUserId || payload?.userId));
        }
        if (muxJobId) qParams.set('muxJobId', muxJobId);
        if (finalUrl && /^https?:\/\//i.test(String(finalUrl))) {
          qParams.set('videoUrl', String(finalUrl));
        }
        if (blob?.type) {
          qParams.set('mimeType', blob.type);
        }
        const transcodeRes = await fetch(`${LOCAL_SERVER_BASE}/api/media/transcode-qualities?${qParams.toString()}`, {
          method: 'POST',
          ...(!muxJobId && blob && blob.size > 100
            ? {
                headers: { 'Content-Type': transcodeContentType },
                body: blob,
              }
            : {}),
        });
        if (transcodeRes.ok) {
          transcodeJson = await transcodeRes.json().catch(() => null);
        }
      }

      if (transcodeJson?.qualityUrls && typeof transcodeJson.qualityUrls === 'object') {
        generatedQualityUrls = {
          ...generatedQualityUrls,
          ...transcodeJson.qualityUrls,
        };
      }
      if (Array.isArray(transcodeJson?.qualities) && transcodeJson.qualities.length > 0) {
        generatedQualities = transcodeJson.qualities;
      }
    } catch (transcodeErr) {
      console.warn('[MastiBase] Multi-quality transcode fallback:', transcodeErr);
    } finally {
      if (transcodeTicker !== null && typeof window !== 'undefined') {
        window.clearInterval(transcodeTicker);
      }
    }

    for (const qKey of ALL_VIDEO_QUALITIES) {
      if (!generatedQualityUrls[qKey] && finalUrl) {
        generatedQualityUrls[qKey] = finalUrl;
      }
    }
    if (!generatedQualityUrls.auto && finalUrl) {
      generatedQualityUrls.auto = finalUrl;
    }
    if (generatedQualities.length < ALL_VIDEO_QUALITIES.length) {
      const byQuality = new Map<string, { id: string; quality: string; label: string; url: string; bytes?: number }>();
      for (const existing of generatedQualities) {
        if (existing?.quality) byQuality.set(existing.quality, existing);
      }
      for (const qKey of ALL_VIDEO_QUALITIES) {
        if (!byQuality.has(qKey)) {
          byQuality.set(qKey, {
            id: qKey,
            quality: qKey,
            label: qKey,
            url: generatedQualityUrls[qKey] || finalUrl,
          });
        }
      }
      generatedQualities = ALL_VIDEO_QUALITIES.map((qKey) => byQuality.get(qKey)!).filter(Boolean);
    }

    saveLocalVideoQualities([String(videoId), `db-${videoId}`, finalUrl], {
      videoId: String(videoId),
      originalUrl: finalUrl,
      qualityUrls: generatedQualityUrls,
      qualities: generatedQualities,
    });

    if (onProgress) onProgress(100);

    return {
      success: true,
      id: videoId,
      videoId,
      url: finalUrl,
      fileUrl: finalUrl,
      secure_url: finalUrl,
      thumbnailUrl: finalThumb,
      thumbnail_url: finalThumb,
      qualities: generatedQualities,
      renditions: generatedQualities,
      qualityUrls: generatedQualityUrls,
      adaptiveStreamUrl: payload?.adaptiveStreamUrl || data?.adaptiveStreamUrl || finalUrl,
      audioMuxedInVideo,
      muxedLocalUrl,
      duration: muxedDuration,
      metadata: {
        userEmail,
        title,
        description,
        username: cleanUsername,
        userId: handleWithAt,
      },
    };
  } catch (err) {
    console.warn('[MastiBase API] Video upload failed, saving fallback:', err);
    if (onProgress) onProgress(100);
  }

  const fallbackId = 'v_' + Date.now();
  const fallbackQualityUrls: Record<string, string> = { auto: fileUri };
  const fallbackQualities = ALL_VIDEO_QUALITIES.map((qKey) => {
    fallbackQualityUrls[qKey] = fileUri;
    return { id: qKey, quality: qKey, label: qKey, url: fileUri };
  });
  return {
    success: true,
    id: fallbackId,
    videoId: fallbackId,
    url: fileUri,
    fileUrl: fileUri,
    secure_url: fileUri,
    thumbnailUrl: '',
    thumbnail_url: '',
    qualities: fallbackQualities,
    renditions: fallbackQualities,
    qualityUrls: fallbackQualityUrls,
    audioMuxedInVideo: false,
    metadata: {
      userEmail,
      title,
      description,
      username: cleanUsername,
      userId: handleWithAt,
    },
  };
};

export const uploadEditedVideoToMastiBash = async (
  fileUri: string,
  metadata: any,
  segments?: any[],
  onProgress?: any,
  extraMetadata?: any,
) => {
  if (typeof metadata === 'string') {
    return uploadVideoToMastiBash(fileUri, metadata, onProgress, {
      ...(extraMetadata && typeof extraMetadata === 'object' ? extraMetadata : {}),
      ...(Array.isArray(segments) && segments.length > 0 ? { segments } : {}),
    });
  }
  return uploadVideoToMastiBash(fileUri, {
    ...(metadata && typeof metadata === 'object' ? metadata : {}),
    ...(Array.isArray(segments) && segments.length > 0 ? { segments } : {}),
  });
};

export const uploadProfileImageToMastiBash = async (
  imageUri: string,
  userEmailOrAccountId?: string,
  uploadIdentity?: any,
) => {
  if (!imageUri) {
    return {
      success: false,
      url: '',
      secure_url: '',
      avatarUrl: '',
      uploadedToCloud: false,
    };
  }
  const userEmail =
    uploadIdentity?.email ||
    (userEmailOrAccountId && userEmailOrAccountId.includes('@') ? userEmailOrAccountId : 'user@masti.in');
  const rawCleanUsername = String(
    uploadIdentity?.userId || uploadIdentity?.userName || uploadIdentity?.username || '',
  )
    .trim()
    .replace(/^@+/, '');
  const cleanUsername =
    rawCleanUsername &&
    !/^(user|newuser|new user|creator|masti creator|masti user|usr_anonymous|anonymous)$/i.test(
      rawCleanUsername,
    )
      ? rawCleanUsername
      : '';
  const handleWithAt = cleanUsername ? `@${cleanUsername}` : '';
  const userLabel =
    handleWithAt ||
    (uploadIdentity?.name && !/^(new user|masti creator|user)$/i.test(String(uploadIdentity.name).trim())
      ? String(uploadIdentity.name).trim()
      : '') ||
    userEmail.split('@')[0];

  try {
    const formData = new FormData();
    formData.append('userEmail', userEmail);
    formData.append('title', `Avatar - ${userLabel}`);
    formData.append('description', '#avatar #dp #profile');
    if (cleanUsername) formData.append('username', cleanUsername);
    if (userLabel) formData.append('userName', userLabel);
    if (handleWithAt) formData.append('userId', handleWithAt);
    if (uploadIdentity?.firebaseUid) formData.append('firebaseUid', String(uploadIdentity.firebaseUid));
    if (uploadIdentity?.mastiBaseUserId) formData.append('mastiBaseUserId', String(uploadIdentity.mastiBaseUserId));

    let blob: Blob | null = null;
    if (imageUri.startsWith('data:')) {
      const parts = imageUri.split(',');
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const byteString = atob(parts[1]);
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
      blob = new Blob([ia], { type: mime });
    } else {
      blob = await (await fetch(imageUri)).blob();
    }
    if (blob && blob.size > 120_000 && typeof document !== 'undefined' && typeof window !== 'undefined') {
      try {
        const compressedBlob = await new Promise<Blob | null>((resolve) => {
          const objectUrl = URL.createObjectURL(blob!);
          const img = new window.Image();
          img.onload = () => {
            try {
              const maxDim = 512;
              const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
              const w = Math.max(1, Math.round((img.width || maxDim) * scale));
              const h = Math.max(1, Math.round((img.height || maxDim) * scale));
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                URL.revokeObjectURL(objectUrl);
                resolve(null);
                return;
              }
              ctx.drawImage(img, 0, 0, w, h);
              canvas.toBlob(
                (out) => {
                  URL.revokeObjectURL(objectUrl);
                  resolve(out && out.size > 0 && out.size < blob!.size ? out : null);
                },
                'image/jpeg',
                0.82,
              );
            } catch {
              URL.revokeObjectURL(objectUrl);
              resolve(null);
            }
          };
          img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            resolve(null);
          };
          img.src = objectUrl;
        });
        if (compressedBlob) blob = compressedBlob;
      } catch {}
    }
    if (blob) formData.append('files', blob, 'avatar.jpg');

    const res = await fetch(`${API_BASE}/api/v1/media/upload`, {
      method: 'POST',
      headers: { 'x-api-key': API_KEY },
      body: formData,
    });
    const data = await res.json().catch(() => null);
    const nested = data?.data || data?.media || {};
    const uploadedUrl =
      data?.secure_url ||
      data?.url ||
      data?.fileUrl ||
      data?.avatarUrl ||
      data?.thumbnailUrl ||
      data?.videoUrl ||
      nested?.secure_url ||
      nested?.url ||
      nested?.fileUrl ||
      nested?.avatarUrl ||
      nested?.thumbnailUrl ||
      nested?.videoUrl ||
      '';

    if (res.ok && uploadedUrl && /^https?:\/\//i.test(uploadedUrl)) {
      return {
        success: true,
        url: uploadedUrl,
        secure_url: uploadedUrl,
        avatarUrl: uploadedUrl,
        uploadedToCloud: true,
        accountId: userEmailOrAccountId,
      };
    }
    console.warn('[MastiBase API] Profile image upload non-ok/no-url:', res.status, data);
  } catch (err) {
    console.warn('[MastiBase API] Profile image upload failed, using local persistent URI:', err);
  }

  return {
    success: false,
    url: imageUri,
    secure_url: imageUri,
    avatarUrl: imageUri,
    uploadedToCloud: /^https?:\/\//i.test(imageUri),
    accountId: userEmailOrAccountId,
  };
};

export const uploadThumbnailToMastiBash = async (
  thumbUri: string,
  userEmail = 'user@masti.in',
  uploadIdentity?: any,
) => {
  if (!thumbUri) return { success: true, url: '' };
  try {
    const formData = new FormData();
    formData.append('userEmail', uploadIdentity?.email || userEmail);
    formData.append('title', 'Video Thumbnail');
    formData.append('description', '#thumbnail');
    if (uploadIdentity?.username) formData.append('username', String(uploadIdentity.username));
    if (uploadIdentity?.userName) formData.append('userName', String(uploadIdentity.userName));
    if (uploadIdentity?.firebaseUid) formData.append('firebaseUid', String(uploadIdentity.firebaseUid));

    let blob: Blob | null = null;
    if (thumbUri.startsWith('data:')) {
      const parts = thumbUri.split(',');
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const byteString = atob(parts[1]);
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
      blob = new Blob([ia], { type: mime });
    } else {
      blob = await (await fetch(thumbUri)).blob();
    }
    if (blob) formData.append('files', blob, 'thumb.jpg');

    const data = await (
      await fetch(`${API_BASE}/api/v1/media/upload`, {
        method: 'POST',
        headers: { 'x-api-key': API_KEY },
        body: formData,
      })
    ).json();
    const nested = data?.data || data?.media || {};
    const uploadedUrl =
      data?.secure_url ||
      data?.url ||
      data?.fileUrl ||
      data?.thumbnailUrl ||
      nested?.secure_url ||
      nested?.url ||
      nested?.fileUrl ||
      nested?.thumbnailUrl ||
      thumbUri;
    return { success: true, url: uploadedUrl, fileUrl: uploadedUrl, secure_url: uploadedUrl };
  } catch {
    return { success: true, url: thumbUri, fileUrl: thumbUri, secure_url: thumbUri };
  }
};

export const uploadSupportBugReportPhotoToMastiBash = async (photoUri: string, _arg2?: any, _arg3?: any) => ({
  success: true,
  url: photoUri,
  secure_url: photoUri,
});

export default {
  normalizeMastiAvatarUrl,
  normalizeMastiMediaUrl,
  normalizeMastiBaseActionResponse,
  getMastiBaseFeed,
  getCachedMastiBaseFeedSync,
  getMastiBaseComments,
  commentOnMastiBaseVideo,
  likeMastiBaseVideo,
  bookmarkMastiBaseVideo,
  shareMastiBaseVideo,
  deleteMastiBaseVideo,
  getMastiBaseBookmarks,
  getMastiBaseAdsConfig,
  getMastiBaseMonetization,
  requestMastiBasePayout,
  getMastiBaseNotifications,
  markMastiBaseNotificationRead,
  deleteMastiBaseNotifications,
  createMastiBaseNotification,
  followMastiBaseCreator,
  getMastiBaseProfile,
  resolveOwnMastiBaseProfile,
  lookupMastiBaseUser,
  syncMastiBaseUser,
  saveMastiBaseUidMapping,
  getCachedMastiBaseAliases,
  resolveMastiBaseOwnerAliases,
  searchMastiBase,
  uploadMastiBaseMedia,
  getMastiAudios,
  uploadVideoToMastiBash,
  uploadEditedVideoToMastiBash,
  uploadProfileImageToMastiBash,
  uploadThumbnailToMastiBash,
  uploadSupportBugReportPhotoToMastiBash,
  sendMastiBaseChatMessage,
  getMastiBaseChatConversation,
  getMastiBaseChatNotifications,
  initiateMastiBaseCall,
  sendMastiBaseCallSignal,
  getMastiBaseCallSignals,
  updateMastiBaseCallStatus,
  MASTER_CREATOR_ADMIN_EMAIL,
  MASTER_CREATOR_ADMIN_MASTIBASE_ID,
  MASTER_CREATOR_ADMIN_FIREBASE_UID,
  MASTER_CREATOR_ADMIN_DISPLAY_NAME,
  MASTER_CREATOR_ADMIN_HANDLE,
  MASTER_CREATOR_ADMIN_USERNAME,
  MASTER_CREATOR_ADMIN_BIO,
  MASTER_CREATOR_ADMIN_DEFAULT_DP,
  MASTER_CREATOR_ADMIN_LOCAL_LOGO,
  MASTER_CREATOR_ADMIN_LEGACY_ALIASES,
  isMasterCreatorAdminIdentity,
  isMasterCreatorAdminRecord,
  readMasterAdminPermanentProfile,
  saveMasterAdminPermanentProfile,
  setActiveMastiBaseActor,
  clearActiveMastiBaseActor,
  saveMastiBaseUserApiKey,
  resolveMastiBaseApiKeyForUser,
  ensureMastiBaseApiKeyForUser,
};
