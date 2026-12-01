import { getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged as firebaseOnAuthStateChanged,
  RecaptchaVerifier,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import {
  clearActiveMastiBaseActor,
  isAllowedAdminRemoteAvatar,
  isCustomMasterAdminAvatar,
  isMasterCreatorAdminIdentity,
  MASTER_CREATOR_ADMIN_BIO,
  MASTER_CREATOR_ADMIN_DEFAULT_DP,
  MASTER_CREATOR_ADMIN_DISPLAY_NAME,
  MASTER_CREATOR_ADMIN_EMAIL,
  MASTER_CREATOR_ADMIN_HANDLE,
  MASTER_CREATOR_ADMIN_MASTIBASE_ID,
  MASTER_CREATOR_ADMIN_USERNAME,
  readMasterAdminPermanentProfile,
  resolveMastiBaseApiKeyForUser,
  resolveMasterAdminAvatar,
  saveMastiBaseUserApiKey,
  saveMasterAdminPermanentProfile,
  setActiveMastiBaseActor,
} from './mastiBase';

const app =
  getApps().length === 0
    ? initializeApp({
        apiKey: 'AIzaSyCyvtUi-gixv0puDm3v2hWCI-P3xW-Li5s',
        authDomain: 'masti-video-ed711.firebaseapp.com',
        projectId: 'masti-video-ed711',
        storageBucket: 'masti-video-ed711.firebasestorage.app',
        messagingSenderId: '752630587269',
        appId: '1:752630587269:android:0512d08d3fc6b7db462eec',
      })
    : getApps()[0];

let _auth: ReturnType<typeof getAuth> | null = null;
try {
  _auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  });
} catch (initErr) {
  try {
    _auth = getAuth(app);
  } catch (err) {
    console.warn('[Firebase Auth] getAuth deferred or failed:', initErr, err);
  }
}
export const auth = _auth;

let _googleProvider: GoogleAuthProvider | null = null;
try {
  _googleProvider = new GoogleAuthProvider();
  _googleProvider.setCustomParameters({ prompt: 'select_account' });
} catch (err) {
  console.warn('[Firebase Auth] GoogleAuthProvider init warning:', err);
}
export const googleProvider = _googleProvider;

const GOOGLE_REDIRECT_PENDING_KEY = '@masti_google_redirect_pending';
let activeRecaptchaVerifier: RecaptchaVerifier | null = null;

const friendlyFirebaseAuthError = (err: any, fallback = 'Authentication failed.'): string => {
  const code = String(err?.code || '').trim();
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'auth/popup-closed-by-user';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
      return 'Galat email ya password. Dobara check karein.';
    case 'auth/user-not-found':
      return 'Is email se koi Firebase account nahi mila. Pehle "Create Account" karein.';
    case 'auth/email-already-in-use':
      return 'Yeh email pehle se registered hai. Kripya Login karein.';
    case 'auth/weak-password':
      return 'Password kam se kam 6 characters ka hona chahiye.';
    case 'auth/invalid-email':
      return 'Sahi email address daalein.';
    case 'auth/too-many-requests':
      return 'Bahut zyada attempts ho gaye hain. Thodi der baad try karein.';
    case 'auth/unauthorized-domain':
      return 'Yeh domain Firebase Authorized Domains mein add nahi hai.';
    case 'auth/operation-not-allowed':
      return 'Yeh login method Firebase Console mein enabled nahi hai.';
    case 'auth/invalid-phone-number':
    case 'auth/missing-phone-number':
      return 'Sahi phone number daalein (e.g. +91XXXXXXXXXX).';
    case 'auth/invalid-verification-code':
      return 'Galat 6-digit OTP hai. Sahi OTP daalein.';
    case 'auth/code-expired':
      return 'OTP expire ho gaya hai. Naya OTP bhejein.';
    case 'auth/captcha-check-failed':
      return 'reCAPTCHA verification fail hui. Dobara try karein.';
    case 'auth/quota-exceeded':
      return 'SMS limit temporarily poori ho gayi hai. Thodi der baad try karein.';
    case 'auth/user-disabled':
      return 'Yeh account disable kar diya gaya hai.';
    case 'auth/account-exists-with-different-credential':
      return 'Is email se pehle se doosra login method linked hai. Email/Password ya Google se try karein.';
    case 'auth/popup-blocked':
      return 'Popup block ho gaya hai. Dobara try karein.';
    case 'auth/network-request-failed':
      return 'Network error. Internet connection check karein.';
    default:
      return err?.message ? String(err.message) : fallback;
  }
};

const toAppUser = (fbUser: any) => ({
  uid: fbUser.uid,
  email: fbUser.email || (fbUser.phoneNumber ? `${fbUser.phoneNumber.replace(/\D/g, '')}@phone.firebase.masti.in` : ''),
  phoneNumber: fbUser.phoneNumber || '',
  displayName:
    fbUser.displayName ||
    (fbUser.email ? fbUser.email.split('@')[0] : fbUser.phoneNumber ? `User ${fbUser.phoneNumber.slice(-4)}` : 'Masti User'),
  photoURL: fbUser.photoURL || '',
  emailVerified: Boolean(fbUser.emailVerified),
  providerId: fbUser.providerData?.[0]?.providerId || 'firebase',
});

const syncInFlightByUid = new Map<string, Promise<any>>();
const lastSyncAtByUid = new Map<string, number>();

export async function syncUserWithMastiBase(firebaseUser: any) {
  const dedupeUid = String(firebaseUser?.uid || firebaseUser?.email || '').trim();
  if (dedupeUid) {
    const existing = syncInFlightByUid.get(dedupeUid);
    if (existing) return existing;
    const lastAt = lastSyncAtByUid.get(dedupeUid) || 0;
    if (Date.now() - lastAt < 3000) {
      return null;
    }
  }
  const runSync = (async () => {
  try {
    const uid = String(firebaseUser?.uid || '').trim();
    const email = String(firebaseUser?.email || (uid ? `${uid}@masti.in` : ''))
      .trim()
      .toLowerCase();
    let storedProfile: any = {};
    let storedCore: any = {};
    let savedDp = '';
    try {
      if (uid) {
        const raw = localStorage.getItem(`@masti_profile_${uid}`);
        if (raw) {
          const parsedProfile = JSON.parse(raw) || {};
          if (!parsedProfile.accountId || parsedProfile.accountId === uid) {
            storedProfile = parsedProfile;
          }
        }
        const rawCore = localStorage.getItem(`@masti_profile_core_${uid}`);
        if (rawCore) {
          const parsedCore = JSON.parse(rawCore) || {};
          if (!parsedCore.accountId || parsedCore.accountId === uid) {
            storedCore = parsedCore;
          }
        }
        savedDp = localStorage.getItem(`@masti_profile_dp_${uid}`) || '';
        if (!savedDp && localStorage.getItem('@masti_last_dp_uid') === uid) {
          savedDp = localStorage.getItem('@masti_saved_profile_dp') || '';
        }
      }
    } catch {}

    const isMasterAdmin = isMasterCreatorAdminIdentity(
      uid,
      email,
      storedCore.mastiBaseUserId,
      storedProfile.mastiBaseUserId,
      storedCore.userId,
      storedProfile.userId,
    );
    const permanentAdmin = isMasterAdmin ? readMasterAdminPermanentProfile() : null;

    const rawHandle = isMasterAdmin
      ? MASTER_CREATOR_ADMIN_USERNAME
      : String(
          storedCore.userId ||
            storedCore.username ||
            storedProfile.userId ||
            storedProfile.username ||
            (email ? email.split('@')[0] : '') ||
            (uid ? `user_${uid.substring(0, 6)}` : 'creator'),
        )
          .trim()
          .replace(/^@+/, '');

    const handleWithAt = isMasterAdmin
      ? MASTER_CREATOR_ADMIN_HANDLE
      : !(!rawHandle || /^(user|newuser)$/i.test(rawHandle))
        ? `@${rawHandle}`
        : '';
    const displayName = isMasterAdmin
      ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
      : String(storedCore.name || storedProfile.name || firebaseUser?.displayName || '').trim();
    const candidateAvatar = String(
      storedCore.profileImage ||
        storedProfile.profileImage ||
        savedDp ||
        (isMasterAdmin ? (permanentAdmin?.hasCustomDp ? permanentAdmin.profileImage : MASTER_CREATOR_ADMIN_DEFAULT_DP) : '') ||
        firebaseUser?.photoURL ||
        '',
    ).trim();

    const validAvatar =
      candidateAvatar &&
      /^https?:\/\//i.test(candidateAvatar) &&
      (!/dicebear|bottts|robohash|images\.unsplash\.com\/photo-1534528741775|mb_avatar_1794937509074_6edfe27c/i.test(candidateAvatar) ||
        isAllowedAdminRemoteAvatar(candidateAvatar)) &&
      (!isMasterAdmin || isCustomMasterAdminAvatar(candidateAvatar) || isAllowedAdminRemoteAvatar(candidateAvatar))
        ? candidateAvatar
        : '';

    const effectiveEmail = isMasterAdmin ? MASTER_CREATOR_ADMIN_EMAIL : email;
    const initialUserApiKey = isMasterAdmin
      ? 'mb_live_rajkali_8789_7b31a6fe89d24643'
      : resolveMastiBaseApiKeyForUser([
          uid,
          effectiveEmail,
          storedCore.mastiBaseUserId,
          storedProfile.mastiBaseUserId,
          rawHandle,
        ]);

    const loginBody: any = {
      firebaseUid: uid,
      email: effectiveEmail,
      name: isMasterAdmin ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : (handleWithAt || displayName || 'Masti Creator'),
      username: rawHandle || undefined,
    };
    if (validAvatar && /^https?:\/\//i.test(validAvatar)) loginBody.avatarUrl = validAvatar;

    const loginJson = await (
      await fetch('https://masti-basen.lovable.app/api/auth/firebase-login', {
        method: 'POST',
        headers: {
          'x-api-key': initialUserApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(loginBody),
      })
    )
      .json()
      .catch(() => null);

    const resolvedMbId = isMasterAdmin
      ? MASTER_CREATOR_ADMIN_MASTIBASE_ID
      : String(loginJson?.mastiBaseUserId || loginJson?.user?.id || '').trim();
    const returnedApiKey = isMasterAdmin
      ? 'mb_live_rajkali_8789_7b31a6fe89d24643'
      : String(loginJson?.user?.apiKey || loginJson?.apiKey || '').trim();
    const effectiveUserApiKey =
      returnedApiKey && returnedApiKey.startsWith('mb_live_')
        ? returnedApiKey
        : initialUserApiKey;
    const resolvedHandle = handleWithAt || (rawHandle ? `@${rawHandle}` : '');
    const resolvedName = isMasterAdmin ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : (displayName || resolvedHandle || 'Masti Creator');

    if (!isMasterAdmin && returnedApiKey && returnedApiKey.startsWith('mb_live_')) {
      saveMastiBaseUserApiKey(
        [uid, effectiveEmail, resolvedMbId, rawHandle, resolvedHandle],
        returnedApiKey,
      );
    }
    if (appAuth.currentUser?.uid === uid || !appAuth.currentUser?.uid) {
      setActiveMastiBaseActor({
        uid,
        email: effectiveEmail,
        mastiBaseUserId: resolvedMbId || storedCore.mastiBaseUserId || undefined,
        userId: resolvedHandle || rawHandle || undefined,
        apiKey: effectiveUserApiKey,
      });
    }

    if (resolvedMbId) {
      try {
        if (email) localStorage.setItem(`@masti_uid_map_${email}`, resolvedMbId);
        if (uid) {
          const existingRaw = localStorage.getItem(`@masti_profile_${uid}`);
          if (existingRaw) {
            const parsed = JSON.parse(existingRaw);
            if (parsed && typeof parsed === 'object' && parsed.mastiBaseUserId !== resolvedMbId) {
              parsed.mastiBaseUserId = resolvedMbId;
              localStorage.setItem(`@masti_profile_${uid}`, JSON.stringify(parsed));
            }
          }
          const coreKey = `@masti_profile_core_${uid}`;
          const existingCoreRaw = localStorage.getItem(coreKey);
          const existingCore = existingCoreRaw ? JSON.parse(existingCoreRaw) || {} : {};
          const nextCore = {
            ...existingCore,
            accountId: uid,
            email: existingCore.email || effectiveEmail,
            mastiBaseUserId: resolvedMbId,
            ...(existingCore.userId ? {} : resolvedHandle ? { userId: resolvedHandle, username: resolvedHandle } : {}),
            ...(existingCore.name && existingCore.name !== 'New User' ? {} : resolvedName ? { name: resolvedName } : {}),
            ...(existingCore.profileImage ? {} : validAvatar ? { profileImage: validAvatar } : {}),
          };
          localStorage.setItem(coreKey, JSON.stringify(nextCore));
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent('masti-identity-synced', {
              detail: {
                uid,
                mastiBaseUserId: resolvedMbId,
                email: effectiveEmail,
                userId: resolvedHandle,
                name: resolvedName,
                avatarUrl: validAvatar || undefined,
                apiKey: effectiveUserApiKey,
              },
            }),
          );
        }
      } catch {}
    }

    if (email && (handleWithAt || validAvatar || resolvedMbId)) {
      const syncBody: any = {
        email: effectiveEmail,
        userId: resolvedMbId || storedCore.mastiBaseUserId || email,
        firebaseUid: uid,
        userName: isMasterAdmin ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : (handleWithAt || displayName || rawHandle),
        name: isMasterAdmin ? MASTER_CREATOR_ADMIN_DISPLAY_NAME : (handleWithAt || displayName || rawHandle),
        username: rawHandle || undefined,
        bio: isMasterAdmin
          ? (storedCore.bio || storedProfile.bio || permanentAdmin?.bio || MASTER_CREATOR_ADMIN_BIO)
          : (storedCore.bio ?? storedProfile.bio ?? ''),
      };
      if (validAvatar) {
        syncBody.userAvatar = validAvatar;
        syncBody.avatarUrl = validAvatar;
      }
      fetch('https://masti-basen.lovable.app/api/v1/social/user/sync', {
        method: 'POST',
        headers: {
          'x-api-key': effectiveUserApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(syncBody),
      }).catch(() => {});
    }
    if (dedupeUid && resolvedMbId) lastSyncAtByUid.set(dedupeUid, Date.now());
    return loginJson;
  } catch (err) {
    console.warn('[Firebase Auth] MastiBase sync error:', err);
    return null;
  } finally {
    if (dedupeUid) syncInFlightByUid.delete(dedupeUid);
  }
  })();
  if (dedupeUid) syncInFlightByUid.set(dedupeUid, runSync);
  return runSync;
}

const PERSISTENT_SESSION_KEY = '@masti_persistent_user';
const EXPLICIT_LOGOUT_KEY = '@masti_explicit_logout';
const AUTH_COOKIE_KEY = 'masti_auth_user';
const AUTH_LOGOUT_COOKIE_KEY = 'masti_explicit_logout';
const AUTH_IDB_NAME = 'masti_auth_backup_v1';
const AUTH_IDB_STORE = 'sessions';

const isValidPersistedAppUser = (parsed: any): boolean => {
  const uid = String(parsed?.uid || '').trim();
  if (!uid) return false;
  if (/^usr_(google|phone)_/.test(uid)) return false;
  if (parsed?.email === 'google_user@gmail.com') return false;
  return true;
};

const readCookieValue = (name: string): string | null => {
  if (typeof document === 'undefined' || !document.cookie) return null;
  try {
    const prefix = `${name}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {}
  return null;
};

const writeCookieValue = (name: string, value: string, maxAgeSeconds = 31536000) => {
  if (typeof document === 'undefined') return;
  try {
    const encoded = encodeURIComponent(value);
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (isHttps) {
      document.cookie = `${name}=${encoded}; max-age=${maxAgeSeconds}; path=/; SameSite=None; Secure`;
    } else {
      document.cookie = `${name}=${encoded}; max-age=${maxAgeSeconds}; path=/; SameSite=Lax`;
    }
  } catch {}
};

const clearCookieValue = (name: string) => {
  if (typeof document === 'undefined') return;
  try {
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (isHttps) {
      document.cookie = `${name}=; max-age=0; path=/; SameSite=None; Secure`;
    } else {
      document.cookie = `${name}=; max-age=0; path=/; SameSite=Lax`;
    }
  } catch {}
};

const openAuthBackupDb = (): Promise<IDBDatabase | null> => {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(AUTH_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(AUTH_IDB_STORE)) {
            db.createObjectStore(AUTH_IDB_STORE);
          }
        } catch {}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
};

const writeIndexedDbSessionSnapshot = async (userObj: any | null, explicitLogout: boolean) => {
  const db = await openAuthBackupDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(AUTH_IDB_STORE, 'readwrite');
      const store = tx.objectStore(AUTH_IDB_STORE);
      store.put(explicitLogout ? '1' : '0', 'explicit_logout');
      if (userObj && !explicitLogout) {
        store.put(JSON.stringify(userObj), 'current_user');
      } else {
        store.delete('current_user');
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {}
  try {
    db.close();
  } catch {}
};

const readIndexedDbSessionSnapshot = async (): Promise<any | null> => {
  const db = await openAuthBackupDb();
  if (!db) return null;
  try {
    return await new Promise<any | null>((resolve) => {
      const tx = db.transaction(AUTH_IDB_STORE, 'readonly');
      const store = tx.objectStore(AUTH_IDB_STORE);
      const logoutReq = store.get('explicit_logout');
      const userReq = store.get('current_user');
      tx.oncomplete = () => {
        try {
          if (logoutReq.result === '1') {
            resolve(null);
            return;
          }
          const raw = userReq.result;
          if (typeof raw === 'string' && raw) {
            const parsed = JSON.parse(raw);
            if (isValidPersistedAppUser(parsed)) {
              resolve(parsed);
              return;
            }
          }
        } catch {}
        resolve(null);
      };
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {}
  }
};

const hasExplicitLogoutFlag = (): boolean => {
  try {
    if (localStorage.getItem(EXPLICIT_LOGOUT_KEY) === '1' || localStorage.getItem('@masti_just_logged_out') === '1') {
      return true;
    }
  } catch {}
  if (readCookieValue(AUTH_LOGOUT_COOKIE_KEY) === '1') {
    return true;
  }
  return false;
};

const SAVED_ACCOUNTS_KEY = '@masti_saved_accounts_v1';

export interface SavedAccountEntry {
  uid: string;
  email: string;
  phoneNumber?: string;
  displayName: string;
  photoURL: string;
  emailVerified?: boolean;
  providerId?: string;
  handle?: string;
  name?: string;
  avatar?: string;
  mastiBaseUserId?: string;
  lastActiveAt: number;
}

const readSavedAccountsRaw = (): SavedAccountEntry[] => {
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => isValidPersistedAppUser(item));
  } catch {
    return [];
  }
};

const writeSavedAccountsRaw = (entries: SavedAccountEntry[]) => {
  try {
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(entries));
  } catch {}
};

const upsertSavedAccount = (appUser: any) => {
  if (!isValidPersistedAppUser(appUser)) return;
  try {
    const uid = String(appUser.uid).trim();
    const existing = readSavedAccountsRaw();
    const prev = existing.find((item) => item.uid === uid);
    const nextEntry: SavedAccountEntry = {
      uid,
      email: String(appUser.email || prev?.email || '').trim(),
      phoneNumber: String(appUser.phoneNumber || prev?.phoneNumber || '').trim(),
      displayName: String(appUser.displayName || prev?.displayName || '').trim(),
      photoURL: String(appUser.photoURL || prev?.photoURL || '').trim(),
      emailVerified: Boolean(appUser.emailVerified ?? prev?.emailVerified),
      providerId: String(appUser.providerId || prev?.providerId || 'firebase'),
      lastActiveAt: Date.now(),
    };
    const filtered = existing.filter((item) => item.uid !== uid);
    writeSavedAccountsRaw([nextEntry, ...filtered].slice(0, 12));
  } catch {}
};

export const getSavedAccounts = (): SavedAccountEntry[] => {
  const list = readSavedAccountsRaw();
  const active = appAuth.currentUser;
  const merged = [...list];
  if (active && isValidPersistedAppUser(active) && !merged.some((item) => item.uid === active.uid)) {
    merged.unshift({
      uid: String(active.uid),
      email: String(active.email || ''),
      phoneNumber: String(active.phoneNumber || ''),
      displayName: String(active.displayName || ''),
      photoURL: String(active.photoURL || ''),
      emailVerified: Boolean(active.emailVerified),
      providerId: String(active.providerId || 'firebase'),
      lastActiveAt: Date.now(),
    });
  }

  return merged
    .map((entry) => {
      const uid = String(entry.uid || '').trim();
      let storedProfile: any = {};
      let storedCore: any = {};
      let savedDp = '';
      try {
        const raw = localStorage.getItem(`@masti_profile_${uid}`);
        if (raw) storedProfile = JSON.parse(raw) || {};
        const rawCore = localStorage.getItem(`@masti_profile_core_${uid}`);
        if (rawCore) storedCore = JSON.parse(rawCore) || {};
        savedDp = localStorage.getItem(`@masti_profile_dp_${uid}`) || '';
      } catch {}

      const isMasterAdmin = isMasterCreatorAdminIdentity(
        uid,
        entry.email,
        storedCore.email,
        storedProfile.email,
        storedCore.mastiBaseUserId,
        storedProfile.mastiBaseUserId,
        storedCore.userId,
        storedProfile.userId,
      );
      const permanentAdmin = isMasterAdmin ? readMasterAdminPermanentProfile() : null;

      const rawHandle = isMasterAdmin
        ? MASTER_CREATOR_ADMIN_HANDLE
        : String(
            storedCore.userId ||
              storedCore.username ||
              storedProfile.userId ||
              storedProfile.username ||
              (entry.email ? entry.email.split('@')[0] : '') ||
              entry.displayName ||
              `user_${uid.slice(0, 6)}`,
          ).trim();
      const handle = rawHandle.replace(/^@+/, '');
      const name = isMasterAdmin
        ? MASTER_CREATOR_ADMIN_DISPLAY_NAME
        : String(storedCore.name || storedProfile.name || entry.displayName || handle || 'Masti User').trim();
      const rawAvatar = isMasterAdmin
        ? resolveMasterAdminAvatar(
            storedCore.profileImage,
            storedProfile.profileImage,
            savedDp,
            permanentAdmin?.profileImage,
            entry.photoURL,
          )
        : String(storedCore.profileImage || storedProfile.profileImage || savedDp || entry.photoURL || '').trim();
      const avatar =
        rawAvatar &&
        (!/dicebear|bottts|robohash|mb_avatar_1794937509074_6edfe27c/i.test(rawAvatar) ||
          (isMasterAdmin && isAllowedAdminRemoteAvatar(rawAvatar)))
          ? rawAvatar
          : '';
      const mastiBaseUserId = isMasterAdmin
        ? MASTER_CREATOR_ADMIN_MASTIBASE_ID
        : String(storedCore.mastiBaseUserId || storedProfile.mastiBaseUserId || '').trim();

      return {
        ...entry,
        handle: handle || `user_${uid.slice(0, 6)}`,
        name,
        avatar,
        photoURL: avatar || entry.photoURL,
        mastiBaseUserId,
      };
    })
    .sort((a, b) => {
      if (active?.uid && a.uid === active.uid) return -1;
      if (active?.uid && b.uid === active.uid) return 1;
      return (b.lastActiveAt || 0) - (a.lastActiveAt || 0);
    });
};

export const removeSavedAccount = (uid: string) => {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return;
  const remaining = readSavedAccountsRaw().filter((item) => item.uid !== cleanUid);
  writeSavedAccountsRaw(remaining);
};

const persistSessionSnapshot = (appUser: any) => {
  if (!isValidPersistedAppUser(appUser)) return;
  try {
    upsertSavedAccount(appUser);
    const json = JSON.stringify(appUser);
    try {
      localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
      localStorage.removeItem('@masti_just_logged_out');
      const lastDpUid = localStorage.getItem('@masti_last_dp_uid') || '';
      if (lastDpUid && lastDpUid !== appUser.uid) {
        localStorage.removeItem('@masti_saved_profile_dp');
        localStorage.removeItem('@masti_last_dp_uid');
      }
      localStorage.setItem('@masti_current_user', json);
      localStorage.setItem(PERSISTENT_SESSION_KEY, json);
    } catch {}
    try {
      sessionStorage.setItem(PERSISTENT_SESSION_KEY, json);
    } catch {}
    clearCookieValue(AUTH_LOGOUT_COOKIE_KEY);
    writeCookieValue(AUTH_COOKIE_KEY, json);
    if (typeof window !== 'undefined') {
      (window as any).__MASTI_NATIVE_AUTH_SESSION__ = json;
      if ((window as any).AndroidBridge?.saveAuthSession) {
        (window as any).AndroidBridge.saveAuthSession(json);
      }
    }
    void writeIndexedDbSessionSnapshot(appUser, false);
  } catch {}
};

export const updatePersistedSessionProfile = (updates: {
  uid: string;
  displayName?: string;
  photoURL?: string;
}) => {
  const uid = String(updates?.uid || '').trim();
  if (!uid) return;
  const base =
    currentUser && currentUser.uid === uid
      ? currentUser
      : readPersistentSessionSnapshot();
  if (!base || base.uid !== uid) return;
  const next = {
    ...base,
    ...(updates.displayName ? { displayName: updates.displayName } : {}),
    ...(updates.photoURL ? { photoURL: updates.photoURL } : {}),
  };
  currentUser = next;
  persistSessionSnapshot(next);
};

const readNativeBridgeSessionRaw = (): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    const win = window as any;
    const fromBridge =
      typeof win.AndroidBridge?.getAuthSession === 'function'
        ? win.AndroidBridge.getAuthSession()
        : null;
    if (fromBridge && typeof fromBridge === 'string' && fromBridge.trim()) {
      return fromBridge;
    }
    const fromInjected = win.__MASTI_NATIVE_AUTH_SESSION__;
    if (fromInjected && typeof fromInjected === 'string' && fromInjected.trim()) {
      return fromInjected;
    }
  } catch {}
  return null;
};

const readPersistentSessionSnapshot = (): any | null => {
  try {
    // Native Android SharedPreferences is authoritative when present (it returns "" on explicit logout).
    const nativeRaw = readNativeBridgeSessionRaw();
    if (nativeRaw) {
      try {
        const parsedNative = JSON.parse(nativeRaw);
        if (isValidPersistedAppUser(parsedNative)) {
          persistSessionSnapshot(parsedNative);
          return parsedNative;
        }
      } catch {}
    }

    if (hasExplicitLogoutFlag()) {
      return null;
    }

    const candidates: Array<string | null> = [];
    try {
      candidates.push(localStorage.getItem(PERSISTENT_SESSION_KEY));
      candidates.push(localStorage.getItem('@masti_current_user'));
    } catch {}
    try {
      candidates.push(sessionStorage.getItem(PERSISTENT_SESSION_KEY));
    } catch {}
    candidates.push(readCookieValue(AUTH_COOKIE_KEY));

    for (const raw of candidates) {
      if (!raw || typeof raw !== 'string') continue;
      try {
        const parsed = JSON.parse(raw);
        if (isValidPersistedAppUser(parsed)) {
          const normalized = JSON.stringify(parsed);
          try {
            localStorage.setItem('@masti_current_user', normalized);
            localStorage.setItem(PERSISTENT_SESSION_KEY, normalized);
          } catch {}
          writeCookieValue(AUTH_COOKIE_KEY, normalized);
          return parsed;
        }
      } catch {}
    }
  } catch {}
  return null;
};

const clearPersistentSessionSnapshot = () => {
  try {
    localStorage.setItem(EXPLICIT_LOGOUT_KEY, '1');
    localStorage.setItem('@masti_just_logged_out', '1');
    localStorage.removeItem('@masti_current_user');
    localStorage.removeItem(PERSISTENT_SESSION_KEY);
    localStorage.removeItem('@masti_saved_profile_dp');
    localStorage.removeItem('@masti_last_dp_uid');
  } catch {}
  try {
    sessionStorage.removeItem(PERSISTENT_SESSION_KEY);
  } catch {}
  clearCookieValue(AUTH_COOKIE_KEY);
  writeCookieValue(AUTH_LOGOUT_COOKIE_KEY, '1');
  void writeIndexedDbSessionSnapshot(null, true);
  try {
    if (typeof window !== 'undefined') {
      delete (window as any).__MASTI_NATIVE_AUTH_SESSION__;
      if ((window as any).AndroidBridge?.clearAuthSession) {
        (window as any).AndroidBridge.clearAuthSession();
      }
    }
  } catch {}
};

// Clean out any legacy non-Firebase fallback sessions
try {
  const savedRaw = localStorage.getItem('@masti_current_user');
  if (savedRaw) {
    const parsed = JSON.parse(savedRaw);
    if (!isValidPersistedAppUser(parsed)) {
      localStorage.removeItem('@masti_current_user');
    }
  }
} catch {}

let currentUser: any = auth?.currentUser ? toAppUser(auth.currentUser) : readPersistentSessionSnapshot();
if (auth?.currentUser) {
  persistSessionSnapshot(currentUser);
}
let firebaseAuthResolved = Boolean(auth?.currentUser || currentUser);
let silentGoogleAttempted = false;
const authReadyWaiters: Array<() => void> = [];

const markAuthResolved = () => {
  firebaseAuthResolved = true;
  while (authReadyWaiters.length > 0) {
    const fn = authReadyWaiters.shift();
    try {
      fn?.();
    } catch {}
  }
};

export const waitForAuthReady = (timeoutMs = 700): Promise<any> => {
  if (appAuth.currentUser || firebaseAuthResolved) {
    return Promise.resolve(appAuth.currentUser);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(appAuth.currentUser);
    };
    const timer = setTimeout(finish, timeoutMs);
    authReadyWaiters.push(() => {
      clearTimeout(timer);
      finish();
    });
  });
};

const attemptNativeSilentGoogleRestore = () => {
  if (silentGoogleAttempted || !auth || typeof window === 'undefined') return;
  const bridge = (window as any).AndroidBridge;
  if (!bridge || typeof bridge.silentGoogleSignIn !== 'function') return;
  silentGoogleAttempted = true;
  (window as any).__onNativeSilentGoogleSignInResult = async (payload: any) => {
    try {
      if (payload?.success && payload?.idToken && auth) {
        const credential = GoogleAuthProvider.credential(payload.idToken);
        await signInWithCredential(auth, credential);
      }
    } catch {}
  };
  try {
    bridge.silentGoogleSignIn();
  } catch {}
};

const authListeners: Array<(user: any) => void> = [];
let lastNotifiedUid: string | null | undefined = undefined;

const notifyAuthListeners = (user: any, force = false) => {
  const nextUid = user?.uid ? String(user.uid) : null;
  if (!force && lastNotifiedUid === nextUid) return;
  lastNotifiedUid = nextUid;
  authListeners.forEach((fn) => fn(user));
};

if (typeof window !== 'undefined') {
  (window as any).__onNativeAuthSessionRestored = (rawJson: string) => {
    if (!rawJson || typeof rawJson !== 'string') return;
    try {
      const parsed = JSON.parse(rawJson);
      if (isValidPersistedAppUser(parsed)) {
        const hadNoUser = !currentUser?.uid || currentUser.uid !== parsed.uid;
        currentUser = parsed;
        persistSessionSnapshot(parsed);
        markAuthResolved();
        if (hadNoUser) {
          notifyAuthListeners(parsed, true);
        }
        if (parsed.providerId === 'google.com') {
          attemptNativeSilentGoogleRestore();
        }
        void syncUserWithMastiBase(parsed);
      }
    } catch {}
  };
}

try {
  if (auth) {
    firebaseOnAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const appUser = toAppUser(fbUser);
        currentUser = appUser;
        persistSessionSnapshot(appUser);
        markAuthResolved();
        notifyAuthListeners(appUser);
        void syncUserWithMastiBase(fbUser);
      } else {
        let restored = readPersistentSessionSnapshot();
        if (!restored && !hasExplicitLogoutFlag()) {
          restored = await readIndexedDbSessionSnapshot();
        }
        if (restored) {
          currentUser = restored;
          persistSessionSnapshot(restored);
          markAuthResolved();
          notifyAuthListeners(restored);
          if (restored.providerId === 'google.com') {
            attemptNativeSilentGoogleRestore();
          }
          void syncUserWithMastiBase(restored);
        } else {
          currentUser = null;
          try {
            localStorage.removeItem('@masti_current_user');
            localStorage.removeItem(PERSISTENT_SESSION_KEY);
          } catch {}
          markAuthResolved();
          notifyAuthListeners(null);
        }
      }
    });
  } else {
    markAuthResolved();
  }
} catch (e) {
  markAuthResolved();
  console.warn('[Firebase Auth Init] Listener error:', e);
}

export const appAuth = {
  get currentUser() {
    if (currentUser?.uid) {
      if (auth?.currentUser && auth.currentUser.uid === currentUser.uid) {
        return toAppUser(auth.currentUser);
      }
      return currentUser;
    }
    if (auth?.currentUser) {
      return toAppUser(auth.currentUser);
    }
    currentUser = readPersistentSessionSnapshot();
    return currentUser;
  },
};

export const switchToSavedAccount = async (uid: string): Promise<{ success: boolean; user?: any; error?: string }> => {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) {
    return { success: false, error: 'Invalid account ID.' };
  }
  const savedList = getSavedAccounts();
  const target = savedList.find((item) => item.uid === cleanUid);
  if (!target) {
    return { success: false, error: 'Account not found on this device.' };
  }
  if (appAuth.currentUser?.uid === cleanUid) {
    return { success: true, user: appAuth.currentUser };
  }

  const nextUser = {
    uid: target.uid,
    email: target.email || '',
    phoneNumber: target.phoneNumber || '',
    displayName: target.name || target.displayName || target.handle || 'Masti User',
    photoURL: target.avatar || target.photoURL || '',
    emailVerified: Boolean(target.emailVerified),
    providerId: target.providerId || 'firebase',
  };

  lastSyncAtByUid.clear();
  currentUser = nextUser;
  setActiveMastiBaseActor({
    uid: nextUser.uid,
    email: nextUser.email || undefined,
    mastiBaseUserId: target.mastiBaseUserId || undefined,
    userId: target.handle || undefined,
  });
  persistSessionSnapshot(nextUser);
  markAuthResolved();
  notifyAuthListeners(nextUser, true);
  void syncUserWithMastiBase(nextUser);

  try {
    if (auth?.currentUser && auth.currentUser.uid !== cleanUid) {
      await Promise.race([signOut(auth), new Promise((resolve) => setTimeout(resolve, 1000))]);
    }
  } catch {}

  return { success: true, user: nextUser };
};

export const onAuthStateChanged = (_auth: any, callback: (user: any) => void) => {
  authListeners.push(callback);
  if (firebaseAuthResolved || appAuth.currentUser) {
    setTimeout(() => {
      const user = appAuth.currentUser;
      lastNotifiedUid = user?.uid ? String(user.uid) : null;
      callback(user);
    }, 0);
  }
  return () => {
    const idx = authListeners.indexOf(callback);
    if (idx !== -1) authListeners.splice(idx, 1);
  };
};

export const signOutUser = async () => {
  const prevUser = appAuth.currentUser || currentUser;
  try {
    const uid = String(prevUser?.uid || auth?.currentUser?.uid || '').trim();
    const email = String(prevUser?.email || auth?.currentUser?.email || '').trim().toLowerCase();
    if (isMasterCreatorAdminIdentity(uid, email)) {
      const coreRaw = uid ? localStorage.getItem(`@masti_profile_core_${uid}`) : null;
      const profRaw = uid ? localStorage.getItem(`@masti_profile_${uid}`) : null;
      const core = coreRaw ? JSON.parse(coreRaw) : {};
      const prof = profRaw ? JSON.parse(profRaw) : {};
      const dp =
        (uid ? localStorage.getItem(`@masti_profile_dp_${uid}`) : '') ||
        core?.profileImage ||
        prof?.profileImage ||
        (uid && localStorage.getItem('@masti_last_dp_uid') === uid
          ? localStorage.getItem('@masti_saved_profile_dp') || ''
          : '') ||
        '';
      saveMasterAdminPermanentProfile({
        bio: core?.bio || prof?.bio || MASTER_CREATOR_ADMIN_BIO,
        profileImage: dp,
        youtube: core?.youtube || prof?.youtube || '',
        instagram: core?.instagram || prof?.instagram || '',
        facebook: core?.facebook || prof?.facebook || '',
      });
    }
  } catch {}
  currentUser = null;
  silentGoogleAttempted = false;
  lastSyncAtByUid.clear();
  clearActiveMastiBaseActor();
  clearPersistentSessionSnapshot();
  try {
    if (typeof window !== 'undefined' && (window as any).AndroidBridge?.signOutGoogle) {
      (window as any).AndroidBridge.signOutGoogle();
    }
  } catch {}
  try {
    if (auth) await Promise.race([signOut(auth), new Promise((resolve) => setTimeout(resolve, 1000))]);
  } catch {}
  notifyAuthListeners(null, true);
  return { success: true };
};

export const signInUser = async (user: any) => {
  if (!auth?.currentUser || !user?.uid || auth.currentUser.uid !== user.uid) {
    return null;
  }
  currentUser = user;
  persistSessionSnapshot(user);
  notifyAuthListeners(currentUser, true);
  return user;
};

export const loadOrCreateUserProfile = async (accountIdOrUser: any, savedData?: any) => {
  const uid =
    typeof accountIdOrUser === 'string'
      ? accountIdOrUser
      : accountIdOrUser?.uid || accountIdOrUser?.id || 'creator_account';
  const rawUserObj =
    typeof accountIdOrUser === 'object' && accountIdOrUser !== null
      ? accountIdOrUser
      : currentUser;
  const userObj =
    rawUserObj && (!rawUserObj.uid || rawUserObj.uid === uid) ? rawUserObj : {};
  let storedUser: any = {};
  let storedCore: any = {};
  let storedAccountDp = '';
  let savedGlobalDp = '';
  try {
    const raw = localStorage.getItem(`@masti_profile_${uid}`);
    if (raw) {
      const parsedUser = JSON.parse(raw);
      if (parsedUser && (!parsedUser.accountId || parsedUser.accountId === uid)) {
        storedUser = parsedUser;
      }
    }
    const rawCore = localStorage.getItem(`@masti_profile_core_${uid}`);
    if (rawCore) {
      const parsedCore = JSON.parse(rawCore);
      if (parsedCore && (!parsedCore.accountId || parsedCore.accountId === uid)) {
        storedCore = parsedCore;
      }
    }
    storedAccountDp = localStorage.getItem(`@masti_profile_dp_${uid}`) || '';
    const lastDpUid = localStorage.getItem('@masti_last_dp_uid') || '';
    savedGlobalDp = uid && lastDpUid === uid
      ? localStorage.getItem('@masti_saved_profile_dp') || ''
      : '';
  } catch {}

  const isMasterAdmin = isMasterCreatorAdminIdentity(
    uid,
    userObj?.email,
    savedData?.email,
    storedCore?.email,
    storedUser?.email,
    savedData?.mastiBaseUserId,
    storedCore?.mastiBaseUserId,
    storedUser?.mastiBaseUserId,
  );
  const permanentAdmin = isMasterAdmin ? readMasterAdminPermanentProfile() : null;

  const rawDp =
    savedData?.profileImage ||
    storedCore?.profileImage ||
    storedUser?.profileImage ||
    storedAccountDp ||
    (isMasterAdmin ? permanentAdmin?.profileImage || MASTER_CREATOR_ADMIN_DEFAULT_DP : '') ||
    savedGlobalDp ||
    userObj?.photoURL ||
    '';
  const persistentDp = isMasterAdmin
    ? resolveMasterAdminAvatar(
        savedData?.profileImage,
        storedCore?.profileImage,
        storedUser?.profileImage,
        storedAccountDp,
        savedGlobalDp,
        permanentAdmin?.profileImage,
      )
    : rawDp &&
        (!/dicebear|bottts|robohash|mb_avatar_1794937509074_6edfe27c/i.test(rawDp) ||
          isAllowedAdminRemoteAvatar(rawDp))
      ? rawDp
      : '';
  const merged = {
    accountId: uid,
    userId:
      savedData?.userId ||
      storedCore?.userId ||
      storedUser?.userId ||
      (userObj.email ? `@${userObj.email.split('@')[0]}` : `@user_${uid.slice(0, 6)}`),
    username:
      savedData?.username ||
      storedCore?.username ||
      storedUser?.username ||
      (userObj.email ? userObj.email.split('@')[0] : `user_${uid.slice(0, 6)}`),
    name: savedData?.name || storedCore?.name || storedUser?.name || userObj.displayName || 'Masti Creator',
    email: savedData?.email || storedCore?.email || storedUser?.email || userObj.email || '',
    profileImageUploadUri: savedData?.profileImageUploadUri || storedUser?.profileImageUploadUri || null,
    bio: savedData?.bio ?? storedCore?.bio ?? storedUser?.bio ?? 'Short video creator on Masti 🇮🇳',
    likes: savedData?.likes ?? storedUser?.likes ?? 0,
    isVerified: Boolean(savedData?.isVerified ?? storedCore?.isVerified ?? storedUser?.isVerified ?? false),
    youtube: savedData?.youtube || storedCore?.youtube || storedUser?.youtube || '',
    instagram: savedData?.instagram || storedCore?.instagram || storedUser?.instagram || '',
    facebook: savedData?.facebook || storedCore?.facebook || storedUser?.facebook || '',
    ...storedUser,
    ...savedData,
    ...storedCore,
    ...(isMasterAdmin
      ? {
          email: MASTER_CREATOR_ADMIN_EMAIL,
          mastiBaseUserId: MASTER_CREATOR_ADMIN_MASTIBASE_ID,
          name: MASTER_CREATOR_ADMIN_DISPLAY_NAME,
          userId: MASTER_CREATOR_ADMIN_HANDLE,
          username: MASTER_CREATOR_ADMIN_USERNAME,
          isVerified: true,
          bio:
            savedData?.bio ||
            storedCore?.bio ||
            storedUser?.bio ||
            permanentAdmin?.bio ||
            MASTER_CREATOR_ADMIN_BIO,
          youtube: savedData?.youtube || storedCore?.youtube || storedUser?.youtube || permanentAdmin?.youtube || '',
          instagram: savedData?.instagram || storedCore?.instagram || storedUser?.instagram || permanentAdmin?.instagram || '',
          facebook: savedData?.facebook || storedCore?.facebook || storedUser?.facebook || permanentAdmin?.facebook || '',
          previousHandles: Array.from(
            new Set([
              MASTER_CREATOR_ADMIN_HANDLE,
              '@rajkalikumar8789',
              ...(Array.isArray(savedData?.previousHandles) ? savedData.previousHandles : []),
              ...(Array.isArray(storedUser?.previousHandles) ? storedUser.previousHandles : []),
            ]),
          ),
        }
      : {}),
    followers:
      savedData?.followers === 1420 ||
      savedData?.followers === 1421 ||
      storedUser?.followers === 1420 ||
      storedUser?.followers === 1421
        ? 0
        : typeof savedData?.followers === 'number'
        ? savedData.followers
        : typeof storedUser?.followers === 'number'
        ? storedUser.followers
        : 0,
    following:
      savedData?.following === 156 || storedUser?.following === 156
        ? 0
        : typeof savedData?.following === 'number'
        ? savedData.following
        : typeof storedUser?.following === 'number'
        ? storedUser.following
        : 0,
    profileImage: persistentDp,
  };
  return {
    profile: merged,
    usernameReassigned: false,
    ...merged,
  };
};

export const isGoogleRedirectPending = (): boolean => {
  try {
    return sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) === '1';
  } catch {
    return false;
  }
};

export const completeGoogleRedirectSignIn = async () => {
  if (!auth) return null;
  try {
    const result = await getRedirectResult(auth);
    try {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    } catch {}
    if (result?.user) {
      const appUser = toAppUser(result.user);
      currentUser = appUser;
      persistSessionSnapshot(appUser);
      notifyAuthListeners(appUser, true);
      void syncUserWithMastiBase(result.user);
      return { success: true, user: appUser };
    }
    return null;
  } catch (err: any) {
    try {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    } catch {}
    const msg = friendlyFirebaseAuthError(err, 'Google redirect sign-in failed.');
    if (msg === 'auth/popup-closed-by-user') return null;
    return { success: false, error: msg };
  }
};

export const signInWithEmail = async (emailOrUser: string, pass: string) => {
  try {
    if (!auth) throw new Error('Firebase Auth unavailable');
    const cleanInput = String(emailOrUser || '').trim();
    const email = cleanInput.includes('@') ? cleanInput : `${cleanInput.toLowerCase()}@masti.in`;
    const fbUser = (await signInWithEmailAndPassword(auth, email, pass)).user;
    const appUser = toAppUser(fbUser);
    currentUser = appUser;
    persistSessionSnapshot(appUser);
    notifyAuthListeners(appUser, true);
    void syncUserWithMastiBase(fbUser);
    return { success: true, user: appUser };
  } catch (err: any) {
    console.warn('[Firebase Auth] signInWithEmail error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'Email login failed.'),
      code: err?.code,
    };
  }
};

export const signUpWithEmail = async (emailInput: string, pass: string) => {
  try {
    if (!auth) throw new Error('Firebase Auth unavailable');
    const cleanInput = String(emailInput || '').trim();
    const email = cleanInput.includes('@') ? cleanInput : `${cleanInput.toLowerCase()}@masti.in`;
    const fbUser = (await createUserWithEmailAndPassword(auth, email, pass)).user;
    const appUser = toAppUser(fbUser);
    currentUser = appUser;
    persistSessionSnapshot(appUser);
    notifyAuthListeners(appUser, true);
    void syncUserWithMastiBase(fbUser);
    return { success: true, user: appUser };
  } catch (err: any) {
    console.warn('[Firebase Auth] signUpWithEmail error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'Account create nahi ho saka.'),
      code: err?.code,
    };
  }
};

type NativeGoogleSignInPayload = {
  success?: boolean;
  cancelled?: boolean;
  idToken?: string;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  statusCode?: number;
  error?: string;
};

let nativeGooglePendingResolve: ((payload: NativeGoogleSignInPayload) => void) | null = null;

const invokeNativeAndroidGoogleSignIn = (): Promise<NativeGoogleSignInPayload> => {
  return new Promise((resolve) => {
    const bridge = typeof window !== 'undefined' ? (window as any).AndroidBridge : null;
    if (!bridge || typeof bridge.startGoogleSignIn !== 'function') {
      resolve({ success: false, error: 'Native Google Sign-In unavailable.' });
      return;
    }

    if (nativeGooglePendingResolve) {
      nativeGooglePendingResolve({
        success: false,
        cancelled: true,
        error: 'auth/popup-closed-by-user',
      });
      nativeGooglePendingResolve = null;
    }

    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const finish = (payload: NativeGoogleSignInPayload) => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (nativeGooglePendingResolve === finish) {
        nativeGooglePendingResolve = null;
      }
      resolve(payload);
    };

    nativeGooglePendingResolve = finish;
    (window as any).__onNativeGoogleSignInResult = (payload: NativeGoogleSignInPayload) => {
      finish(payload || { success: false, error: 'Google Sign-In failed.' });
    };

    timeoutId = setTimeout(() => {
      finish({
        success: false,
        error: 'Google Sign-In timed out. Dobara try karein.',
      });
    }, 120000);

    try {
      const started = bridge.startGoogleSignIn();
      if (started === false) {
        finish({ success: false, error: 'Could not launch Google Sign-In picker.' });
      }
    } catch (err: any) {
      finish({
        success: false,
        error: err?.message ? String(err.message) : 'Failed to start Google Sign-In.',
      });
    }
  });
};

export const signInWithGoogle = async () => {
  try {
    if (!auth || !googleProvider) throw new Error('Firebase Auth unavailable');

    const hasNativeBridge =
      typeof window !== 'undefined' &&
      typeof (window as any).AndroidBridge?.startGoogleSignIn === 'function';

    if (hasNativeBridge) {
      const nativeRes = await invokeNativeAndroidGoogleSignIn();
      if (nativeRes.cancelled) {
        return {
          success: false,
          cancelled: true,
          error: 'auth/popup-closed-by-user',
        };
      }
      if (!nativeRes.success || !nativeRes.idToken) {
        return {
          success: false,
          error: nativeRes.error || 'Google Sign-In failed.',
          code: nativeRes.statusCode ? `native/${nativeRes.statusCode}` : undefined,
        };
      }
      const credential = GoogleAuthProvider.credential(nativeRes.idToken);
      const fbUser = (await signInWithCredential(auth, credential)).user;
      const appUser = toAppUser(fbUser);
      currentUser = appUser;
      persistSessionSnapshot(appUser);
      notifyAuthListeners(appUser, true);
      void syncUserWithMastiBase(fbUser);
      return { success: true, user: appUser };
    }

    const fbUser = (await signInWithPopup(auth, googleProvider)).user;
    const appUser = toAppUser(fbUser);
    currentUser = appUser;
    persistSessionSnapshot(appUser);
    notifyAuthListeners(appUser, true);
    void syncUserWithMastiBase(fbUser);
    return { success: true, user: appUser };
  } catch (err: any) {
    const code = String(err?.code || '');
    const isAndroidWebView =
      typeof navigator !== 'undefined' && /\bwv\b/i.test(navigator.userAgent || '');
    if (
      !isAndroidWebView &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
    ) {
      try {
        if (auth && googleProvider) {
          sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY, '1');
          await signInWithRedirect(auth, googleProvider);
          return { success: true, redirecting: true };
        }
      } catch (redirectErr: any) {
        try {
          sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
        } catch {}
        return {
          success: false,
          error: friendlyFirebaseAuthError(redirectErr, 'Google Sign-In failed.'),
          code: redirectErr?.code,
        };
      }
    }
    console.warn('[Firebase Auth] Google sign-in error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'Google Sign-In failed.'),
      code,
    };
  }
};

const ensureRecaptchaContainerElement = (): HTMLElement | null => {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById('recaptcha-container');
  if (!el) {
    el = document.createElement('div');
    el.id = 'recaptcha-container';
    document.body.appendChild(el);
  }
  el.style.position = 'fixed';
  el.style.bottom = '0px';
  el.style.right = '0px';
  el.style.width = '0px';
  el.style.height = '0px';
  el.style.overflow = 'visible';
  el.style.zIndex = '2147483647';
  el.innerHTML = '';
  return el;
};

export const sendPhoneOtp = async (phone: string) => {
  try {
    if (!auth) throw new Error('Firebase Auth unavailable');
    const formattedPhone = String(phone || '').trim();
    if (!/^\+\d{10,15}$/.test(formattedPhone)) {
      return { success: false, error: 'Sahi phone number daalein (e.g. +91XXXXXXXXXX).' };
    }
    if (activeRecaptchaVerifier) {
      try {
        activeRecaptchaVerifier.clear();
      } catch {}
      activeRecaptchaVerifier = null;
    }
    const container = ensureRecaptchaContainerElement();
    if (!container) {
      return { success: false, error: 'Phone verification container load nahi hua.' };
    }
    activeRecaptchaVerifier = new RecaptchaVerifier(auth, container, { size: 'invisible' });
    const confirmation = await signInWithPhoneNumber(auth, formattedPhone, activeRecaptchaVerifier);
    return { success: true, confirmation };
  } catch (err: any) {
    if (activeRecaptchaVerifier) {
      try {
        activeRecaptchaVerifier.clear();
      } catch {}
      activeRecaptchaVerifier = null;
    }
    console.warn('[Firebase Auth] sendPhoneOtp error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'OTP nahi bheja ja saka.'),
      code: err?.code,
    };
  }
};

export const confirmPhoneOtp = async (confirmation: any, code: string) => {
  try {
    if (!confirmation || typeof confirmation.confirm !== 'function') {
      return { success: false, error: 'Kripya naya OTP request karein.' };
    }
    const result = await confirmation.confirm(String(code || '').trim());
    const fbUser = result?.user;
    if (!fbUser) {
      return { success: false, error: 'OTP verify nahi ho saka.' };
    }
    const appUser = toAppUser(fbUser);
    currentUser = appUser;
    persistSessionSnapshot(appUser);
    notifyAuthListeners(appUser, true);
    void syncUserWithMastiBase(fbUser);
    return { success: true, user: appUser };
  } catch (err: any) {
    console.warn('[Firebase Auth] confirmPhoneOtp error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'OTP verification failed.'),
      code: err?.code,
    };
  }
};

export const forgotPassword = async (emailInput: string) => {
  try {
    if (!auth) throw new Error('Firebase Auth unavailable');
    const cleanEmail = String(emailInput || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'Password reset ke liye apna sahi email daalein.' };
    }
    await sendPasswordResetEmail(auth, cleanEmail);
    return { success: true };
  } catch (err: any) {
    console.warn('[Firebase Auth] forgotPassword error:', err);
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'Password reset email nahi bheja ja saka.'),
    };
  }
};

export const deleteCurrentUserAccount = async (): Promise<{
  success: boolean;
  requiresRecentLogin?: boolean;
  error?: string;
}> => {
  try {
    const fbUser = auth?.currentUser;
    if (!fbUser) {
      return { success: false, error: 'Account delete karne ke liye pehle login karein.' };
    }

    const uid = String(fbUser.uid || '').trim();
    const email = String(fbUser.email || '').trim().toLowerCase();

    await deleteUser(fbUser);

    try {
      if (uid) {
        localStorage.removeItem(`@masti_profile_${uid}`);
        localStorage.removeItem(`@masti_profile_core_${uid}`);
        localStorage.removeItem(`@masti_profile_dp_${uid}`);
      }
      if (email) {
        localStorage.removeItem(`@masti_uid_map_${email}`);
      }
    } catch {}

    removeSavedAccount(uid);
    currentUser = null;
    silentGoogleAttempted = false;
    lastSyncAtByUid.clear();
    clearPersistentSessionSnapshot();
    notifyAuthListeners(null, true);
    return { success: true };
  } catch (err: any) {
    const code = String(err?.code || '').trim();
    if (code === 'auth/requires-recent-login') {
      return {
        success: false,
        requiresRecentLogin: true,
        error: 'Security verification ke liye pehle Logout karke dubara Login karein, phir Delete Account dabayein.',
      };
    }
    return {
      success: false,
      error: friendlyFirebaseAuthError(err, 'Account delete nahi ho saka. Dobara try karein.'),
    };
  }
};

