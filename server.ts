import express, { Request, Response } from 'express';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { Readable } from 'stream';
import { promisify } from 'util';
import CryptoJS from 'crypto-js';

const execFileAsync = promisify(execFile);

const app = express();
const PORT = 3000;

app.use((req, res, next) => {
  if (req.path === '/api/media/mux' || req.path === '/api/media/transcode-qualities') {
    next();
    return;
  }
  express.json({ limit: '10mb' })(req, res, next);
});
app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

// ── Persistent Data Storage ──────────────────────────────────────────────
const DATA_DIR = path.resolve('data');
const CHAT_FILE = path.join(DATA_DIR, 'chats.json');
const FOLLOWS_FILE = path.join(DATA_DIR, 'follows.json');
const FOLLOW_TOMBSTONES_FILE = path.join(DATA_DIR, 'follows_tombstones.json');
const COMMENTS_FILE = path.join(DATA_DIR, 'comments.json');
const VIDEO_SOCIAL_FILE = path.join(DATA_DIR, 'video_social.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

interface ChatMessage {
  id: string;
  clientId?: string;
  conversationId: string;
  senderId: string;
  senderAliases?: string[];
  senderName: string;
  senderAvatar?: string;
  recipientId?: string;
  recipientAliases?: string[];
  recipientName?: string;
  recipientAvatar?: string;
  text: string;
  createdAt: string;
  read: boolean;
  isMine?: boolean;
}

interface ConversationItem {
  id: string;
  conversationId: string;
  conversationIds?: string[];
  peerId: string;
  peerName: string;
  peerAvatar: string;
  peerUserId?: string;
  peerEmail?: string;
  peerAuthId?: string;
  peerAliases?: string[];
  isOnline?: boolean;
  lastMessage: string;
  lastMessageAt: string;
  lastSenderId?: string;
  lastMessageIsMine?: boolean;
  participants: string[];
  unreadCount?: number;
}

interface DeletedConversationTombstone {
  ownerAliases: string[];
  peerAliases: string[];
  conversationIds: string[];
  deletedAt: number;
}

interface DeletedMessageTombstone {
  id?: string;
  clientId?: string;
  conversationIds?: string[];
  text?: string;
  senderAliases?: string[];
  createdAtMs?: number;
  deletedAt: number;
}

interface ChatStore {
  messages: Record<string, ChatMessage[]>;
  conversations: Record<string, {
    conversationId: string;
    participants: string[];
    participantAliases?: Record<string, string[]>;
    participantDetails: Record<string, { name: string; avatar: string; userId?: string }>;
    lastMessage: string;
    lastMessageAt: string;
    lastSenderId: string;
  }>;
  deletedConversations?: DeletedConversationTombstone[];
  deletedMessages?: DeletedMessageTombstone[];
}

interface DirectoryUserRecord {
  primaryId: string;
  userId: string;
  name: string;
  avatar: string;
  email?: string;
  authUid?: string;
  mastiBaseUserId?: string;
  aliases: string[];
  isVerified?: boolean;
  verificationAwardedAt?: string;
  isMonetizationEnabled?: boolean;
  monetizationAwardedAt?: string;
  lastSeenAt: string;
}

const USERS_FILE = path.join(DATA_DIR, 'users.json');

const loadUsersDirectory = (): Record<string, DirectoryUserRecord> => {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const raw = fs.readFileSync(USERS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (err) {
    console.warn('[Server] Could not read users directory:', err);
  }
  return {};
};

const saveUsersDirectory = (dir: Record<string, DirectoryUserRecord>) => {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(dir, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save users directory:', err);
  }
};

let usersDirectory: Record<string, DirectoryUserRecord> = loadUsersDirectory();

const loadChatStore = (): ChatStore => {
  try {
    if (fs.existsSync(CHAT_FILE)) {
      const raw = fs.readFileSync(CHAT_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      return {
        messages: parsed?.messages && typeof parsed.messages === 'object' ? parsed.messages : {},
        conversations: parsed?.conversations && typeof parsed.conversations === 'object' ? parsed.conversations : {},
        deletedConversations: Array.isArray(parsed?.deletedConversations) ? parsed.deletedConversations : [],
        deletedMessages: Array.isArray(parsed?.deletedMessages) ? parsed.deletedMessages : [],
      };
    }
  } catch (err) {
    console.warn('[Server] Could not read chat store:', err);
  }
  return { messages: {}, conversations: {}, deletedConversations: [], deletedMessages: [] };
};

const saveChatStore = (store: ChatStore) => {
  try {
    fs.writeFileSync(CHAT_FILE, JSON.stringify(store, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save chat store:', err);
  }
};

let store = loadChatStore();

const getDeletedConversationCutoff = (
  ownerAliases: string[],
  peerAliases: string[],
  conversationIds: string[] = [],
): number => {
  const list = Array.isArray(store.deletedConversations) ? store.deletedConversations : [];
  if (list.length === 0) return 0;
  const ownerSet = new Set(ownerAliases.map(normalizeId).filter(Boolean));
  const peerSet = new Set(peerAliases.map(normalizeId).filter(Boolean));
  const convSet = new Set(conversationIds.map((c) => String(c || '').trim()).filter(Boolean));
  let maxCutoff = 0;
  for (const t of list) {
    if (!t || !t.deletedAt) continue;
    const ownerHit = t.ownerAliases.some((a) => ownerSet.has(normalizeId(a)));
    if (!ownerHit) continue;
    const peerHit =
      t.peerAliases.some((a) => peerSet.has(normalizeId(a))) ||
      t.conversationIds.some((c) => convSet.has(String(c || '').trim()));
    if (peerHit && t.deletedAt > maxCutoff) {
      maxCutoff = t.deletedAt;
    }
  }
  return maxCutoff;
};

const isServerMessageDeleted = (msg: ChatMessage, ownerAliases: string[], peerAliases: string[]): boolean => {
  const msgTs = Date.parse(msg.createdAt || '') || 0;
  if (ownerAliases.length > 0 && peerAliases.length > 0) {
    const cutoff = getDeletedConversationCutoff(ownerAliases, peerAliases, [msg.conversationId]);
    if (cutoff > 0 && msgTs > 0 && msgTs <= cutoff) {
      return true;
    }
  }
  const tombstones = Array.isArray(store.deletedMessages) ? store.deletedMessages : [];
  if (tombstones.length === 0) return false;
  const msgId = String(msg.id || '').trim();
  const msgClientId = String(msg.clientId || '').trim();
  const msgText = String(msg.text || '').trim();
  const msgSenderKeys = expandChatAliases([msg.senderId, ...(msg.senderAliases || [])]);
  return tombstones.some((t) => {
    if (t.id && msgId && t.id === msgId) return true;
    if (t.clientId && msgClientId && t.clientId === msgClientId) return true;
    if (t.text && msgText && t.text === msgText && t.createdAtMs && msgTs) {
      const closeTime = Math.abs(msgTs - t.createdAtMs) <= 10_000;
      const sameSender =
        !t.senderAliases ||
        t.senderAliases.length === 0 ||
        t.senderAliases.some((a) => msgSenderKeys.includes(normalizeId(a)));
      if (closeTime && sameSender) return true;
    }
    return false;
  });
};

interface FollowStoreRecord {
  id: string;
  followerId: string;
  followerUserId: string;
  followerEmail?: string;
  followerUid?: string;
  followerName: string;
  followerPic: string;
  followerVerified?: boolean;
  followerAliases: string[];
  followeeId: string;
  followeeBackendId?: string;
  followeeEmail?: string;
  followeeName: string;
  followeePic: string;
  followeeVerified?: boolean;
  followeeAliases: string[];
  createdAt: string;
  updatedAt: string;
}

const isGenericFollowLabel = (val: unknown, handle?: unknown): boolean => {
  const s = String(val ?? '').trim();
  if (!s) return true;
  const lower = s.replace(/^@+/, '').toLowerCase();
  if (
    lower === 'masti creator' ||
    lower === 'masti user' ||
    lower === 'new user' ||
    lower === 'newuser' ||
    lower === 'creator' ||
    lower === 'user' ||
    lower === 'guest' ||
    lower === 'someone' ||
    lower === 'unknown' ||
    lower === 'anonymous' ||
    lower === 'usr_anonymous'
  ) {
    return true;
  }
  const h = String(handle ?? '').trim().replace(/^@+/, '').toLowerCase();
  return Boolean(h && lower === h);
};

const normFollowKey = (v: unknown): string =>
  String(v ?? '').trim().replace(/^@+/, '').toLowerCase();

const isSelfFollowRecord = (rec: Partial<FollowStoreRecord>): boolean => {
  const fSet = new Set(
    [
      ...(rec.followerAliases ?? []),
      rec.followerId,
      rec.followerUserId,
      rec.followerEmail,
      rec.followerUid,
    ]
      .map(normFollowKey)
      .filter(Boolean),
  );
  const tList = [
    ...(rec.followeeAliases ?? []),
    rec.followeeId,
    rec.followeeBackendId,
    rec.followeeEmail,
  ]
    .map(normFollowKey)
    .filter(Boolean);
  return tList.some((k) => fSet.has(k));
};

const isGenericFollowAlias = (val: unknown): boolean => {
  const s = normFollowKey(val);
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
    s === 'newuser' ||
    /^fol_[a-z0-9]+$/i.test(s)
  );
};

const isGenericAnonymousFollowRecord = (rec: Partial<FollowStoreRecord>): boolean => {
  const fKeys = [
    ...(rec.followerAliases ?? []),
    rec.followerId,
    rec.followerUserId,
    rec.followerEmail,
    rec.followerUid,
    rec.followerName,
  ]
    .map(normFollowKey)
    .filter((k) => Boolean(k) && !isGenericFollowAlias(k));
  const tKeys = [
    ...(rec.followeeAliases ?? []),
    rec.followeeId,
    rec.followeeBackendId,
    rec.followeeEmail,
    rec.followeeName,
  ]
    .map(normFollowKey)
    .filter((k) => Boolean(k) && !isGenericFollowAlias(k));
  return fKeys.length === 0 || tKeys.length === 0;
};

interface FollowTombstone {
  followerAliases: string[];
  followeeAliases: string[];
  unfollowedAt: number;
}

const loadFollowTombstones = (): FollowTombstone[] => {
  try {
    if (fs.existsSync(FOLLOW_TOMBSTONES_FILE)) {
      const raw = fs.readFileSync(FOLLOW_TOMBSTONES_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (t) =>
            t &&
            Array.isArray(t.followerAliases) &&
            t.followerAliases.length > 0 &&
            Array.isArray(t.followeeAliases) &&
            t.followeeAliases.length > 0,
        );
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read follow tombstones:', err);
  }
  return [];
};

const saveFollowTombstones = (list: FollowTombstone[]) => {
  try {
    fs.writeFileSync(FOLLOW_TOMBSTONES_FILE, JSON.stringify(list, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save follow tombstones:', err);
  }
};

let followTombstones: FollowTombstone[] = loadFollowTombstones();

const isTombstonedFollowPair = (fKeys: string[], tKeys: string[]): boolean => {
  if (fKeys.length === 0 || tKeys.length === 0 || followTombstones.length === 0) return false;
  const fSet = new Set(fKeys.map(normFollowKey).filter(Boolean));
  const tSet = new Set(tKeys.map(normFollowKey).filter(Boolean));
  return followTombstones.some(
    (t) =>
      t.followerAliases.some((a) => fSet.has(normFollowKey(a))) &&
      t.followeeAliases.some((a) => tSet.has(normFollowKey(a))),
  );
};

const loadFollowsStore = (): FollowStoreRecord[] => {
  try {
    if (fs.existsSync(FOLLOWS_FILE)) {
      const raw = fs.readFileSync(FOLLOWS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((r) => {
          if (!r || typeof r !== 'object' || isSelfFollowRecord(r) || isGenericAnonymousFollowRecord(r)) {
            return false;
          }
          const fKeys = [
            ...(r.followerAliases ?? []),
            r.followerUserId,
            r.followerId,
            r.followerEmail,
            r.followerUid,
          ]
            .map(normFollowKey)
            .filter(Boolean);
          const tKeys = [
            ...(r.followeeAliases ?? []),
            r.followeeId,
            r.followeeBackendId,
            r.followeeEmail,
          ]
            .map(normFollowKey)
            .filter(Boolean);
          return !isTombstonedFollowPair(fKeys, tKeys);
        });
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read follows store:', err);
  }
  return [];
};

const saveFollowsStore = (records: FollowStoreRecord[]) => {
  try {
    const clean = records.filter((r) => r && !isSelfFollowRecord(r) && !isGenericAnonymousFollowRecord(r));
    fs.writeFileSync(FOLLOWS_FILE, JSON.stringify(clean, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save follows store:', err);
  }
};

let followsStore: FollowStoreRecord[] = loadFollowsStore();

// ── SSE & WebSocket Active Listeners ────────────────────────────────────
const sseListeners = new Map<string, Set<Response>>();
const wsListeners = new Map<string, Set<WebSocket>>();
const wsClientMeta = new Map<WebSocket, { primaryId: string; aliases: string[]; name?: string; avatar?: string }>();

const normalizeId = (id: string | undefined): string => {
  return String(id ?? '').trim().replace(/^@+/, '').toLowerCase();
};

const ADMIN_MASTIBASE_ID = 'usr_rajkali_owner';
const ADMIN_HANDLE = 'mastivideoofficial';
const ADMIN_DISPLAY_NAME = 'Masti Video Official';
const ADMIN_EMAIL = 'rajkalikumar8789@gmail.com';
const ADMIN_FIREBASE_UID = 'EBihDXVKsUZ4WKHVrBi1ZGhPvCE2';
const ADMIN_AVATAR = 'https://masti-basen.lovable.app/uploads/mb_avatar_1795869512566_c4e089e5.jpg';

function isAdminIdentity(identifier: unknown): boolean {
  const norm = normalizeId(String(identifier ?? ''));
  if (!norm) return false;
  return (
    norm === 'usr_rajkali_owner' ||
    norm === 'rajkalikumar8789@gmail.com' ||
    norm === 'ebihdxvksuz4wkhvrbi1zghpvce2' ||
    norm === 'mastivideoofficial' ||
    norm === 'rajkalikumar8789' ||
    norm === 'rajkalikumar' ||
    norm === 'raj kali kumar' ||
    norm === 'masti video official'
  );
}

const PLACEHOLDER_USER_KEYS = new Set([
  '',
  'guest',
  'usr_anonymous',
  'anonymous',
  'local_user',
  'creator',
  'newuser',
  'user',
  'masti user',
  'masti creator',
  'someone',
  'unknown',
  'user@masti.in',
]);

const expandChatAliases = (values: unknown[]): string[] => {
  const out = new Set<string>();
  values.forEach((raw) => {
    const k = normalizeId(String(raw ?? ''));
    if (!k) return;
    out.add(k);
  });
  return Array.from(out);
};

const expandRealAliases = (values: unknown[]): string[] => {
  const out = new Set<string>();
  values.forEach((raw) => {
    const k = normalizeId(String(raw ?? ''));
    if (!k || PLACEHOLDER_USER_KEYS.has(k)) return;
    out.add(k);
  });
  return Array.from(out);
};

const isAliasOnline = (aliases: string[]): boolean =>
  aliases.some((alias) => {
    const set = wsListeners.get(normalizeId(alias));
    if (!set || set.size === 0) return false;
    for (const sock of set) {
      if (sock.readyState === WebSocket.OPEN) return true;
    }
    return false;
  });

const getAllOnlineAliases = (): string[] => {
  const online: string[] = [];
  wsListeners.forEach((sockets, alias) => {
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        online.push(alias);
        break;
      }
    }
  });
  return online;
};

const broadcastWsToAliases = (aliases: string[], payloadObj: any, excludeSocket?: WebSocket) => {
  const serialized = JSON.stringify(payloadObj);
  const sent = new Set<WebSocket>();
  aliases.forEach((alias) => {
    const norm = normalizeId(alias);
    if (!norm) return;
    const sockets = wsListeners.get(norm);
    if (!sockets) return;
    sockets.forEach((sock) => {
      if (sock === excludeSocket || sent.has(sock)) return;
      sent.add(sock);
      if (sock.readyState === WebSocket.OPEN) {
        try {
          sock.send(serialized);
        } catch {
          sockets.delete(sock);
        }
      } else {
        sockets.delete(sock);
      }
    });
  });
};

const broadcastWsToAll = (payloadObj: any, excludeSocket?: WebSocket) => {
  const serialized = JSON.stringify(payloadObj);
  wsClientMeta.forEach((_meta, sock) => {
    if (sock === excludeSocket) return;
    if (sock.readyState === WebSocket.OPEN) {
      try {
        sock.send(serialized);
      } catch {}
    }
  });
};

const isRealDirectoryEmail = (val: unknown): string => {
  const s = normalizeId(String(val ?? ''));
  if (
    !s ||
    !s.includes('@') ||
    s.endsWith('@masti.in') ||
    s.endsWith('@mastiapp.io') ||
    s.endsWith('@phone.firebase.masti.in')
  ) {
    return '';
  }
  return s;
};

const upsertDirectoryUser = (input: {
  primaryId?: string;
  userId?: string;
  name?: string;
  avatar?: string;
  email?: string;
  authUid?: string;
  mastiBaseUserId?: string;
  aliases?: string[];
  isVerified?: boolean;
  isMonetizationEnabled?: boolean;
}): DirectoryUserRecord | null => {
  const realAliases = expandRealAliases([
    input.primaryId,
    input.mastiBaseUserId,
    input.authUid,
    input.email,
    input.userId,
    ...(Array.isArray(input.aliases) ? input.aliases : []),
  ]);
  if (realAliases.length === 0) return null;

  const inputEmail = isRealDirectoryEmail(input.email) || realAliases.map(isRealDirectoryEmail).find(Boolean) || '';
  const inputAuthUid = normalizeId(input.authUid);
  const rawInputMbId = normalizeId(input.mastiBaseUserId);
  const inputMbId = rawInputMbId.startsWith('usr_') && rawInputMbId !== 'usr_anonymous' ? rawInputMbId : '';
  const inputIsAdmin =
    isAdminIdentity(inputEmail) ||
    isAdminIdentity(inputMbId) ||
    realAliases.some((a) => isAdminIdentity(a));

  const recConflictsWithInput = (rec: DirectoryUserRecord): boolean => {
    const recIsAdmin = isAdminIdentity(rec.email) || isAdminIdentity(rec.mastiBaseUserId) || isAdminIdentity(rec.primaryId);
    if (inputIsAdmin && recIsAdmin) return false;
    if (inputIsAdmin !== recIsAdmin) return true;
    const recEmail = isRealDirectoryEmail(rec.email);
    if (inputEmail && recEmail && inputEmail !== recEmail) return true;
    const recAuthUid = normalizeId(rec.authUid);
    if (inputAuthUid && recAuthUid && inputAuthUid !== recAuthUid) return true;
    const rawRecMbId = normalizeId(rec.mastiBaseUserId);
    const recMbId = rawRecMbId.startsWith('usr_') && rawRecMbId !== 'usr_anonymous' ? rawRecMbId : '';
    if (inputMbId && recMbId && inputMbId !== recMbId) return true;
    return false;
  };

  let existingKey =
    (inputMbId
      ? Object.keys(usersDirectory).find((k) => {
          const rec = usersDirectory[k];
          return rec && !recConflictsWithInput(rec) && normalizeId(rec.mastiBaseUserId) === inputMbId;
        })
      : undefined) ||
    (inputEmail
      ? Object.keys(usersDirectory).find((k) => {
          const rec = usersDirectory[k];
          return rec && !recConflictsWithInput(rec) && isRealDirectoryEmail(rec.email) === inputEmail;
        })
      : undefined) ||
    (inputAuthUid
      ? Object.keys(usersDirectory).find((k) => {
          const rec = usersDirectory[k];
          return rec && !recConflictsWithInput(rec) && normalizeId(rec.authUid) === inputAuthUid;
        })
      : undefined) ||
    Object.keys(usersDirectory).find((k) => {
      const rec = usersDirectory[k];
      if (!rec || recConflictsWithInput(rec)) return false;
      return rec.aliases.some((a) => realAliases.includes(a)) || realAliases.includes(k);
    });

  const key = existingKey || realAliases[0];
  const prev = existingKey ? usersDirectory[existingKey] : undefined;
  const cleanUserId = String(input.userId || prev?.userId || key).trim();
  const cleanNameRaw = String(input.name || prev?.name || cleanUserId).trim();
  const cleanName =
    cleanNameRaw && !PLACEHOLDER_USER_KEYS.has(cleanNameRaw.toLowerCase())
      ? cleanNameRaw
      : (prev?.name && !PLACEHOLDER_USER_KEYS.has(prev.name.toLowerCase()) ? prev.name : cleanUserId);

  const isAdminRecord =
    isAdminIdentity(key) ||
    isAdminIdentity(input.email) ||
    realAliases.some((a) => isAdminIdentity(a)) ||
    Boolean(prev?.aliases?.some((a) => isAdminIdentity(a)));
  const resolvedEmail = isAdminRecord
    ? ADMIN_EMAIL
    : (inputEmail || isRealDirectoryEmail(prev?.email) || (input.email ? String(input.email).trim().toLowerCase() : prev?.email));
  const resolvedMbId = isAdminRecord
    ? ADMIN_MASTIBASE_ID
    : (input.mastiBaseUserId ? String(input.mastiBaseUserId).trim() : prev?.mastiBaseUserId);
  const resolvedAuthUid = input.authUid ? String(input.authUid).trim() : prev?.authUid;

  const rawMergedAliases = Array.from(new Set([...(prev?.aliases || []), ...realAliases]));
  const mergedAliases = isAdminRecord
    ? Array.from(new Set([...rawMergedAliases, ADMIN_MASTIBASE_ID, ADMIN_HANDLE, ADMIN_EMAIL]))
    : rawMergedAliases.filter((a) => {
        if (isAdminIdentity(a)) return false;
        const aEmail = isRealDirectoryEmail(a);
        if (aEmail && isRealDirectoryEmail(resolvedEmail) && aEmail !== isRealDirectoryEmail(resolvedEmail)) return false;
        if (a.startsWith('usr_') && a !== 'usr_anonymous' && resolvedMbId && a !== normalizeId(resolvedMbId)) return false;
        return true;
      });

  const next: DirectoryUserRecord = {
    primaryId: prev?.primaryId || key,
    userId: isAdminRecord
      ? `@${ADMIN_HANDLE}`
      : (!PLACEHOLDER_USER_KEYS.has(cleanUserId.replace(/^@+/, '').toLowerCase())
          ? cleanUserId
          : (prev?.userId || key)),
    name: isAdminRecord ? ADMIN_DISPLAY_NAME : cleanName,
    avatar: isAdminRecord ? ADMIN_AVATAR : String(input.avatar || prev?.avatar || '').trim(),
    email: resolvedEmail,
    authUid: resolvedAuthUid,
    mastiBaseUserId: resolvedMbId,
    aliases: mergedAliases,
    isVerified: isAdminRecord
      ? true
      : (input.isVerified !== undefined ? Boolean(input.isVerified) : prev?.isVerified),
    verificationAwardedAt: prev?.verificationAwardedAt,
    isMonetizationEnabled: isAdminRecord
      ? true
      : (input.isMonetizationEnabled !== undefined ? Boolean(input.isMonetizationEnabled) : prev?.isMonetizationEnabled),
    monetizationAwardedAt: prev?.monetizationAwardedAt,
    lastSeenAt: new Date().toISOString(),
  };

  const isNewlyVerified = input.isVerified === true && prev?.isVerified !== true;
  if (input.isVerified === false) {
    delete next.verificationAwardedAt;
  }
  const isNewlyMonetized = input.isMonetizationEnabled === true && prev?.isMonetizationEnabled !== true;
  if (input.isMonetizationEnabled === false) {
    delete next.monetizationAwardedAt;
  }

  usersDirectory[key] = next;
  saveUsersDirectory(usersDirectory);

  if (isNewlyVerified) {
    try {
      sendAdminVerificationAward(next);
    } catch (err) {
      console.warn('[Server] Failed to trigger sendAdminVerificationAward:', err);
    }
  }
  if (isNewlyMonetized) {
    try {
      sendAdminMonetizationAward(next);
    } catch (err) {
      console.warn('[Server] Failed to trigger sendAdminMonetizationAward:', err);
    }
  }

  return next;
};

const findDirectoryUserByAliases = (aliases: string[]): DirectoryUserRecord | undefined => {
  const set = new Set(aliases.map(normalizeId).filter(Boolean));
  if (set.size === 0) return undefined;
  return Object.values(usersDirectory).find((u) =>
    u.aliases.some((a) => set.has(normalizeId(a))) || set.has(normalizeId(u.primaryId)),
  );
};

// ── Persistent Comments & Video Social Store ──────────────────────────────
interface ServerCommentRecord {
  id: string;
  videoId: string;
  userId: string;
  userName: string;
  username?: string;
  name?: string;
  displayName?: string;
  userAvatar: string;
  profilePic?: string;
  avatar?: string;
  comment: string;
  text?: string;
  likes: number;
  time: string;
  createdAt: string;
  timestamp: number;
  isVerified?: boolean;
}

interface VideoSocialRecord {
  likes: number;
  comments: number;
  shares?: number;
  saves?: number;
  likedUsers?: string[];
  unlikedUsers?: string[];
  savedUsers?: string[];
  unsavedUsers?: string[];
  sharedUsers?: string[];
  updatedAt: number;
}

const loadCommentsStore = (): Record<string, ServerCommentRecord[]> => {
  try {
    if (fs.existsSync(COMMENTS_FILE)) {
      const raw = fs.readFileSync(COMMENTS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn('[Server] Could not read comments store:', err);
  }
  return {};
};

const saveCommentsStore = (s: Record<string, ServerCommentRecord[]>) => {
  try {
    fs.writeFileSync(COMMENTS_FILE, JSON.stringify(s, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save comments store:', err);
  }
};

let commentsStore: Record<string, ServerCommentRecord[]> = loadCommentsStore();

const loadVideoSocialStore = (): Record<string, VideoSocialRecord> => {
  try {
    if (fs.existsSync(VIDEO_SOCIAL_FILE)) {
      const raw = fs.readFileSync(VIDEO_SOCIAL_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn('[Server] Could not read video social store:', err);
  }
  return {};
};

const saveVideoSocialStore = (s: Record<string, VideoSocialRecord>) => {
  try {
    fs.writeFileSync(VIDEO_SOCIAL_FILE, JSON.stringify(s, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save video social store:', err);
  }
};

let videoSocialStore: Record<string, VideoSocialRecord> = loadVideoSocialStore();

const enrichCommentWithLatestAuthorInfo = (comment: ServerCommentRecord): ServerCommentRecord => {
  const isAdmin =
    isAdminIdentity(comment.userId) ||
    isAdminIdentity(comment.userName) ||
    isAdminIdentity(comment.name);
  if (isAdmin) {
    return {
      ...comment,
      userName: ADMIN_DISPLAY_NAME,
      username: ADMIN_DISPLAY_NAME,
      name: ADMIN_DISPLAY_NAME,
      displayName: ADMIN_DISPLAY_NAME,
      userAvatar: ADMIN_AVATAR,
      profilePic: ADMIN_AVATAR,
      avatar: ADMIN_AVATAR,
      isVerified: true,
    };
  }

  const authorAliases = [
    comment.userId,
    comment.userName,
    comment.username,
    comment.name,
    comment.displayName,
    ...(comment.userId?.includes('@')
      ? [comment.userId.toLowerCase(), comment.userId.split('@')[0]]
      : []),
  ].filter(Boolean) as string[];

  const dirUser = findDirectoryUserByAliases(authorAliases);
  const cleanDirAvatar =
    dirUser?.avatar && !dirUser.avatar.includes('IMG_20261104_231552_36f534da')
      ? dirUser.avatar
      : '';
  const cleanSnapshotAvatar =
    comment.userAvatar || comment.profilePic || comment.avatar || '';
  const finalAvatar = cleanDirAvatar || cleanSnapshotAvatar;

  const finalName =
    dirUser?.name && !PLACEHOLDER_USER_KEYS.has(dirUser.name.toLowerCase())
      ? dirUser.name
      : comment.userName ||
        comment.username ||
        comment.name ||
        dirUser?.userId ||
        comment.userId ||
        'User';

  const isVerified =
    dirUser?.isVerified !== undefined
      ? dirUser.isVerified
      : Boolean(comment.isVerified);

  return {
    ...comment,
    userName: finalName,
    username: finalName,
    name: finalName,
    displayName: finalName,
    userAvatar: finalAvatar,
    profilePic: finalAvatar,
    avatar: finalAvatar,
    isVerified,
  };
};

const enrichFollowRecordFromDirectory = (rec: FollowStoreRecord): FollowStoreRecord => {
  const followerUser = findDirectoryUserByAliases([
    ...(rec.followerAliases ?? []),
    rec.followerUserId,
    rec.followerId,
    rec.followerEmail || '',
    rec.followerUid || '',
  ]);
  const followeeUser = findDirectoryUserByAliases([
    ...(rec.followeeAliases ?? []),
    rec.followeeId,
    rec.followeeBackendId || '',
    rec.followeeEmail || '',
  ]);

  const next: FollowStoreRecord = { ...rec };

  if (followerUser) {
    const dirHandle = followerUser.userId && !PLACEHOLDER_USER_KEYS.has(normalizeId(followerUser.userId))
      ? (followerUser.userId.startsWith('@') ? followerUser.userId : `@${followerUser.userId}`)
      : '';
    if (dirHandle && (!next.followerId || next.followerId.startsWith('usr_') || next.followerId.includes('@') && next.followerId.includes('.'))) {
      next.followerId = dirHandle;
      next.followerUserId = dirHandle;
    }
    if (followerUser.name && isGenericFollowLabel(next.followerName, next.followerId) && !isGenericFollowLabel(followerUser.name)) {
      next.followerName = followerUser.name;
    }
    if (!next.followerPic && followerUser.avatar) {
      next.followerPic = followerUser.avatar;
    }
    if (!next.followerEmail && followerUser.email) {
      next.followerEmail = followerUser.email;
    }
    if (!next.followerUid && followerUser.authUid) {
      next.followerUid = followerUser.authUid;
    }
    if (typeof followerUser.isVerified === 'boolean' && next.followerVerified === undefined) {
      next.followerVerified = followerUser.isVerified;
    }
    next.followerAliases = Array.from(new Set([
      ...(next.followerAliases ?? []),
      ...(followerUser.aliases ?? []),
      followerUser.primaryId,
      followerUser.userId,
      followerUser.email || '',
      followerUser.authUid || '',
      followerUser.mastiBaseUserId || '',
    ].map(normFollowKey).filter(Boolean)));
  }

  if (followeeUser) {
    const dirHandle = followeeUser.userId && !PLACEHOLDER_USER_KEYS.has(normalizeId(followeeUser.userId))
      ? (followeeUser.userId.startsWith('@') ? followeeUser.userId : `@${followeeUser.userId}`)
      : '';
    if (dirHandle && (!next.followeeId || next.followeeId.startsWith('usr_') || (next.followeeId.includes('@') && next.followeeId.includes('.')))) {
      next.followeeId = dirHandle;
    }
    if (followeeUser.name && isGenericFollowLabel(next.followeeName, next.followeeId) && !isGenericFollowLabel(followeeUser.name)) {
      next.followeeName = followeeUser.name;
    }
    if (!next.followeePic && followeeUser.avatar) {
      next.followeePic = followeeUser.avatar;
    }
    if (!next.followeeEmail && followeeUser.email) {
      next.followeeEmail = followeeUser.email;
    }
    if (!next.followeeBackendId && followeeUser.mastiBaseUserId) {
      next.followeeBackendId = followeeUser.mastiBaseUserId;
    }
    if (typeof followeeUser.isVerified === 'boolean' && next.followeeVerified === undefined) {
      next.followeeVerified = followeeUser.isVerified;
    }
    next.followeeAliases = Array.from(new Set([
      ...(next.followeeAliases ?? []),
      ...(followeeUser.aliases ?? []),
      followeeUser.primaryId,
      followeeUser.userId,
      followeeUser.email || '',
      followeeUser.authUid || '',
      followeeUser.mastiBaseUserId || '',
    ].map(normFollowKey).filter(Boolean)));
  }

  return next;
};

const notifySseClients = (userId: string, data: any) => {
  const norm = normalizeId(userId);
  const clients = sseListeners.get(norm);
  if (!clients) return;
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach(res => {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  });
};

// ── Server-Authoritative Chat Send Processor (HTTP + WebSocket shared) ───
const processChatMessageSend = (rawBody: any): {
  ok: boolean;
  error?: string;
  message?: ChatMessage;
  duplicate?: boolean;
} => {
  const {
    conversationId,
    senderId,
    senderAliases,
    senderName,
    senderAvatar,
    recipientId,
    recipientAliases,
    recipientName,
    recipientAvatar,
    text,
    clientId,
  } = rawBody || {};

  if (!conversationId || !senderId || !text || !String(text).trim()) {
    return { ok: false, error: 'conversationId, senderId and text are required.' };
  }

  const normSender = normalizeId(senderId);
  const normRecipient = normalizeId(recipientId);
  const allSenderAliases = expandRealAliases([
    normSender,
    ...(Array.isArray(senderAliases) ? senderAliases : []),
  ]);
  const allRecipientAliases = expandRealAliases([
    normRecipient,
    ...(Array.isArray(recipientAliases) ? recipientAliases : []),
  ]);
  if (allSenderAliases.length === 0 && normSender) allSenderAliases.push(normSender);
  if (allRecipientAliases.length === 0 && normRecipient) allRecipientAliases.push(normRecipient);

  const nowIso = new Date().toISOString();
  const resolvedClientId = String(clientId || `client_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);

  const newMsg: ChatMessage = {
    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    clientId: resolvedClientId,
    conversationId: String(conversationId),
    senderId: normSender,
    senderAliases: allSenderAliases,
    senderName: senderName || normSender,
    senderAvatar: senderAvatar || '',
    recipientId: normRecipient,
    recipientAliases: allRecipientAliases,
    recipientName: recipientName || normRecipient,
    recipientAvatar: recipientAvatar || '',
    text: String(text).trim(),
    createdAt: nowIso,
    read: false,
  };

  if (!store.messages[conversationId]) {
    store.messages[conversationId] = [];
  }
  // Check idempotency across ALL stored messages by clientId
  let existingDup: ChatMessage | undefined = store.messages[conversationId].find(
    (m) => m.clientId === resolvedClientId,
  );
  if (!existingDup) {
    for (const list of Object.values(store.messages)) {
      const hit = list.find((m) => m.clientId === resolvedClientId);
      if (hit) {
        existingDup = hit;
        break;
      }
    }
  }
  if (!existingDup) {
    store.messages[conversationId].push(newMsg);
  }

  const finalMsg = existingDup || newMsg;

  // Also register sender & recipient in users directory if they have real identities
  if (allSenderAliases.length > 0) {
    upsertDirectoryUser({
      primaryId: normSender,
      userId: senderName || normSender,
      name: senderName || normSender,
      avatar: senderAvatar || '',
      aliases: allSenderAliases,
    });
  }
  if (allRecipientAliases.length > 0) {
    upsertDirectoryUser({
      primaryId: normRecipient,
      userId: recipientName || normRecipient,
      name: recipientName || normRecipient,
      avatar: recipientAvatar || '',
      aliases: allRecipientAliases,
    });
  }

  // Update conversation record with full alias mapping
  const existingConv = store.conversations[conversationId];
  const participants = Array.from(
    new Set([normSender, normRecipient, ...(existingConv?.participants || [])].filter(Boolean)),
  );
  const prevAliasMap = existingConv?.participantAliases || {};
  const mergedParticipantAliases: Record<string, string[]> = {
    ...prevAliasMap,
    [normSender]: Array.from(new Set([...(prevAliasMap[normSender] || []), ...allSenderAliases])),
    ...(normRecipient
      ? {
          [normRecipient]: Array.from(
            new Set([...(prevAliasMap[normRecipient] || []), ...allRecipientAliases]),
          ),
        }
      : {}),
  };

  store.conversations[conversationId] = {
    conversationId,
    participants,
    participantAliases: mergedParticipantAliases,
    participantDetails: {
      ...(existingConv?.participantDetails || {}),
      [normSender]: {
        name: senderName || existingConv?.participantDetails?.[normSender]?.name || normSender,
        avatar: senderAvatar || existingConv?.participantDetails?.[normSender]?.avatar || '',
      },
      ...(normRecipient
        ? {
            [normRecipient]: {
              name: recipientName || existingConv?.participantDetails?.[normRecipient]?.name || normRecipient,
              avatar: recipientAvatar || existingConv?.participantDetails?.[normRecipient]?.avatar || '',
            },
          }
        : {}),
    },
    lastMessage: finalMsg.text,
    lastMessageAt: finalMsg.createdAt,
    lastSenderId: normSender,
  };

  if (!existingDup) {
    saveChatStore(store);

    const targetAliases = Array.from(new Set([...allSenderAliases, ...allRecipientAliases]));

    // 1. Real-time WebSocket push to all connected sender + recipient alias sockets
    broadcastWsToAliases(targetAliases, {
      type: 'chat:message',
      message: finalMsg,
    });

    // 2. Real-time SSE push (backward compatible)
    const ssePayload = `data: ${JSON.stringify({ type: 'new_message', message: finalMsg })}\n\n`;
    const pushedSockets = new Set<Response>();
    targetAliases.forEach((alias) => {
      const clients = sseListeners.get(alias);
      if (!clients) return;
      clients.forEach((clientRes) => {
        if (pushedSockets.has(clientRes)) return;
        pushedSockets.add(clientRes);
        try {
          clientRes.write(ssePayload);
        } catch {
          clients.delete(clientRes);
        }
      });
    });
  }

  return { ok: true, message: finalMsg, duplicate: Boolean(existingDup) };
};

// ── Chat & User Directory API Routes ─────────────────────────────────────

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// POST /api/users/register — register/update user profile in live directory
app.post('/api/users/register', (req: Request, res: Response) => {
  const rec = upsertDirectoryUser(req.body || {});
  if (!rec) {
    res.json({ success: false, skipped: true });
    return;
  }
  res.json({
    success: true,
    user: {
      ...rec,
      isOnline: isAliasOnline(rec.aliases),
    },
  });
});

// GET /api/users/directory?q=...&exclude=...
app.get('/api/users/directory', (req: Request, res: Response) => {
  const q = String(req.query.q || '').trim().toLowerCase().replace(/^@+/, '');
  const excludeSet = new Set(
    expandChatAliases(String(req.query.exclude || '').split(',')),
  );

  // Also include participants discovered in chatsStore that aren't in usersDirectory yet
  Object.values(store.conversations).forEach((conv) => {
    conv.participants.forEach((p) => {
      const normP = normalizeId(p);
      if (!normP || PLACEHOLDER_USER_KEYS.has(normP)) return;
      const aliases = conv.participantAliases?.[p] || [normP];
      if (!findDirectoryUserByAliases(aliases)) {
        const det = conv.participantDetails?.[p];
        upsertDirectoryUser({
          primaryId: normP,
          userId: det?.userId || det?.name || normP,
          name: det?.name || normP,
          avatar: det?.avatar || '',
          aliases,
        });
      }
    });
  });

  const users = Object.values(usersDirectory)
    .filter((u) => {
      const allKeys = [u.primaryId, u.userId, ...u.aliases].map(normalizeId);
      if (allKeys.some((k) => excludeSet.has(k))) return false;
      if (PLACEHOLDER_USER_KEYS.has(normalizeId(u.primaryId)) && PLACEHOLDER_USER_KEYS.has(normalizeId(u.userId))) {
        return false;
      }
      if (!q) return true;
      return [u.name, u.userId, u.email, u.primaryId, ...u.aliases].some((field) =>
        String(field ?? '').toLowerCase().replace(/^@+/, '').includes(q),
      );
    })
    .map((u) => ({
      ...u,
      isOnline: isAliasOnline(u.aliases),
    }))
    .sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return (Date.parse(b.lastSeenAt) || 0) - (Date.parse(a.lastSeenAt) || 0);
    })
    .slice(0, 60);

  res.json({ success: true, users });
});

// GET /api/chat/messages?conversationId=...&myId=...&aliases=...&peerAliases=...
app.get('/api/chat/messages', (req: Request, res: Response) => {
  const convId = String(req.query.conversationId || '').trim();
  const extraConvIds = String(req.query.conversationIds || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const convIdSet = new Set([convId, ...extraConvIds].filter(Boolean));
  const myId = normalizeId(String(req.query.myId || ''));
  const myAliasList = expandRealAliases([
    myId,
    ...String(req.query.aliases || '').split(','),
  ]);
  if (myId && !myAliasList.includes(myId)) myAliasList.push(myId);
  const mySet = new Set(myAliasList);

  const peerAliasList = expandRealAliases([
    String(req.query.peerId || ''),
    ...String(req.query.peerAliases || '').split(','),
  ]);
  const peerSet = new Set(peerAliasList);

  if (convIdSet.size === 0 && (mySet.size === 0 || peerSet.size === 0)) {
    res.json({ success: true, messages: [] });
    return;
  }

  const combined: ChatMessage[] = [];
  const seen = new Set<string>();

  const pushUnique = (m: ChatMessage) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    combined.push(m);
  };

  convIdSet.forEach((cid) => {
    (store.messages[cid] || []).forEach(pushUnique);
  });

  // Also scan across all conversations by alias pairs so mismatched conversationId formats
  // (e.g. username vs email vs uid vs legacy conversationId) always resolve both ways.
  if (mySet.size > 0 && peerSet.size > 0) {
    Object.values(store.messages).forEach((msgList) => {
      msgList.forEach((m) => {
        const sKeys = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
        const rKeys = expandChatAliases([m.recipientId, ...(m.recipientAliases || [])]);
        const sentByMeToPeer =
          sKeys.some((k) => mySet.has(k)) && rKeys.some((k) => peerSet.has(k));
        const sentByPeerToMe =
          sKeys.some((k) => peerSet.has(k)) && rKeys.some((k) => mySet.has(k));
        if (sentByMeToPeer || sentByPeerToMe) {
          pushUnique(m);
        }
      });
    });
  }

  combined.sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  const ownerFilterList = Array.from(mySet);
  const peerFilterList = Array.from(peerSet);
  const filteredCombined = combined.filter(
    (m) => !isServerMessageDeleted(m, ownerFilterList, peerFilterList),
  );
  const mapped = filteredCombined.map((m) => {
    const sKeys = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
    const isAdminSender =
      isAdminIdentity(m.senderId) ||
      isAdminIdentity(m.senderName) ||
      sKeys.some((k) => isAdminIdentity(k));
    const isAdminRecipient =
      isAdminIdentity(m.recipientId) ||
      isAdminIdentity(m.recipientName) ||
      (Array.isArray(m.recipientAliases) && m.recipientAliases.some((a) => isAdminIdentity(a)));
    return {
      ...m,
      ...(isAdminSender
        ? {
            senderName: ADMIN_DISPLAY_NAME,
            senderAvatar: ADMIN_AVATAR,
          }
        : {}),
      ...(isAdminRecipient
        ? {
            recipientName: ADMIN_DISPLAY_NAME,
            recipientAvatar: ADMIN_AVATAR,
          }
        : {}),
      isMine: mySet.size > 0 ? sKeys.some((k) => mySet.has(k)) : false,
    };
  });

  res.json({ success: true, messages: mapped });
});

// POST /api/chat/send
app.post('/api/chat/send', (req: Request, res: Response) => {
  const result = processChatMessageSend(req.body);
  if (!result.ok) {
    res.status(400).json({ success: false, error: result.error });
    return;
  }
  res.json({ success: true, message: result.message });
});

// POST /api/chat/message/delete
app.post('/api/chat/message/delete', (req: Request, res: Response) => {
  const {
    id,
    clientId,
    conversationId,
    conversationIds,
    text,
    createdAt,
    senderId,
    senderAliases,
    ownerAliases,
    peerAliases,
  } = req.body || {};

  const targetIds = new Set([id, clientId].map((v) => String(v || '').trim()).filter(Boolean));
  const targetClientId = String(clientId || '').trim();
  const targetText = String(text || '').trim();
  const targetCreatedAtMs = createdAt ? Date.parse(String(createdAt)) || 0 : 0;
  const targetConvIds = new Set(
    [conversationId, ...(Array.isArray(conversationIds) ? conversationIds : [])]
      .map((v) => String(v || '').trim())
      .filter(Boolean),
  );
  const senderKeys = expandRealAliases([senderId, ...(Array.isArray(senderAliases) ? senderAliases : [])]);
  const ownerKeys = expandRealAliases(Array.isArray(ownerAliases) ? ownerAliases : []);
  const peerKeys = expandRealAliases(Array.isArray(peerAliases) ? peerAliases : []);

  let removedCount = 0;
  const affectedConvIds = new Set<string>();

  Object.entries(store.messages).forEach(([cid, list]) => {
    if (!Array.isArray(list)) return;
    const conv = store.conversations[cid];
    const convMatchesDirect = targetConvIds.size === 0 || targetConvIds.has(cid);
    const convParticipantKeys = conv
      ? expandChatAliases([...conv.participants, ...Object.values(conv.participantAliases || {}).flat()])
      : [];
    const convMatchesAlias =
      ownerKeys.length > 0 &&
      peerKeys.length > 0 &&
      ownerKeys.some((k) => convParticipantKeys.includes(k)) &&
      peerKeys.some((k) => convParticipantKeys.includes(k));
    if (!convMatchesDirect && !convMatchesAlias) return;

    const remaining = list.filter((m) => {
      const mId = String(m.id || '').trim();
      const mClientId = String(m.clientId || '').trim();
      if (targetIds.has(mId) || (targetClientId && mClientId === targetClientId)) {
        removedCount += 1;
        return false;
      }
      if (targetText && String(m.text || '').trim() === targetText && targetCreatedAtMs > 0) {
        const mTs = Date.parse(m.createdAt || '') || 0;
        const mSenders = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
        const senderMatches =
          senderKeys.length === 0 || senderKeys.some((k) => mSenders.includes(k));
        if (mTs > 0 && Math.abs(mTs - targetCreatedAtMs) <= 10_000 && senderMatches) {
          removedCount += 1;
          return false;
        }
      }
      return true;
    });

    if (remaining.length !== list.length) {
      store.messages[cid] = remaining;
      affectedConvIds.add(cid);
      if (conv) {
        const latest = remaining[remaining.length - 1];
        conv.lastMessage = latest ? latest.text : '';
        conv.lastMessageAt = latest ? latest.createdAt : conv.lastMessageAt;
        conv.lastSenderId = latest ? latest.senderId : conv.lastSenderId;
      }
    }
  });

  if (!Array.isArray(store.deletedMessages)) {
    store.deletedMessages = [];
  }
  store.deletedMessages.push({
    id: id ? String(id) : undefined,
    clientId: targetClientId || undefined,
    conversationIds: Array.from(targetConvIds),
    text: targetText || undefined,
    senderAliases: senderKeys,
    createdAtMs: targetCreatedAtMs || undefined,
    deletedAt: Date.now(),
  });
  if (store.deletedMessages.length > 1000) {
    store.deletedMessages = store.deletedMessages.slice(-1000);
  }

  saveChatStore(store);

  const notifyAliases = Array.from(new Set([...ownerKeys, ...peerKeys, ...senderKeys]));
  if (notifyAliases.length > 0) {
    broadcastWsToAliases(notifyAliases, {
      type: 'chat:message_deleted',
      id: id ? String(id) : undefined,
      clientId: targetClientId || undefined,
      conversationId: conversationId ? String(conversationId) : undefined,
      conversationIds: Array.from(new Set([...targetConvIds, ...affectedConvIds])),
    });
  }

  res.json({ success: true, removedCount });
});

// POST /api/chat/conversation/delete
app.post('/api/chat/conversation/delete', (req: Request, res: Response) => {
  const { ownerAliases, peerAliases, conversationIds, deletedAt } = req.body || {};
  const ownerKeys = expandRealAliases(Array.isArray(ownerAliases) ? ownerAliases : []);
  const peerKeys = expandRealAliases(Array.isArray(peerAliases) ? peerAliases : []);
  const convIdSet = new Set(
    (Array.isArray(conversationIds) ? conversationIds : [])
      .map((v) => String(v || '').trim())
      .filter(Boolean),
  );
  const cutoff = Number(deletedAt) || Date.now();

  let removedConversations = 0;

  Object.entries(store.conversations).forEach(([cid, conv]) => {
    const aliasGroups = Object.values(conv.participantAliases || {}).flat();
    const allParticipants = expandChatAliases([...conv.participants, ...aliasGroups]);
    const matchesOwner = ownerKeys.length === 0 || allParticipants.some((p) => ownerKeys.includes(p));
    const matchesPeer = peerKeys.length > 0 && allParticipants.some((p) => peerKeys.includes(p));
    if (convIdSet.has(cid) || (matchesOwner && matchesPeer)) {
      delete store.conversations[cid];
      delete store.messages[cid];
      convIdSet.add(cid);
      removedConversations += 1;
    }
  });

  Array.from(convIdSet).forEach((cid) => {
    if (store.messages[cid]) {
      delete store.messages[cid];
    }
  });

  if (ownerKeys.length > 0 && (peerKeys.length > 0 || convIdSet.size > 0)) {
    if (!Array.isArray(store.deletedConversations)) {
      store.deletedConversations = [];
    }
    store.deletedConversations.push({
      ownerAliases: ownerKeys,
      peerAliases: peerKeys,
      conversationIds: Array.from(convIdSet),
      deletedAt: cutoff,
    });
    if (store.deletedConversations.length > 500) {
      store.deletedConversations = store.deletedConversations.slice(-500);
    }
  }

  saveChatStore(store);

  if (ownerKeys.length > 0) {
    broadcastWsToAliases(ownerKeys, {
      type: 'chat:conversation_deleted',
      peerAliases: peerKeys,
      conversationIds: Array.from(convIdSet),
    });
  }

  res.json({ success: true, removedConversations });
});

// POST /api/chat/read
app.post('/api/chat/read', (req: Request, res: Response) => {
  const { conversationId, readerAliases, peerAliases } = req.body || {};
  const mySet = new Set(expandRealAliases(Array.isArray(readerAliases) ? readerAliases : []));
  const peerSet = new Set(expandRealAliases(Array.isArray(peerAliases) ? peerAliases : []));
  let changed = false;
  Object.entries(store.messages).forEach(([cid, list]) => {
    if (conversationId && cid !== conversationId && (mySet.size === 0 || peerSet.size === 0)) return;
    list.forEach((m) => {
      if (m.read) return;
      const sKeys = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
      const rKeys = expandChatAliases([m.recipientId, ...(m.recipientAliases || [])]);
      const matchConv = Boolean(conversationId && cid === conversationId);
      const matchDirection =
        mySet.size > 0 && rKeys.some((k) => mySet.has(k)) &&
        (peerSet.size === 0 || sKeys.some((k) => peerSet.has(k)));
      if ((matchConv && mySet.size > 0 && !sKeys.some((k) => mySet.has(k))) || matchDirection) {
        m.read = true;
        changed = true;
      }
    });
  });
  if (changed) {
    saveChatStore(store);
    if (peerSet.size > 0) {
      broadcastWsToAliases(Array.from(peerSet), {
        type: 'chat:read',
        conversationId,
        readerAliases: Array.from(mySet),
      });
    }
  }
  res.json({ success: true, changed });
});

// GET /api/chat/conversations?userId=...&aliases=...
app.get('/api/chat/conversations', (req: Request, res: Response) => {
  const userId = normalizeId(String(req.query.userId || ''));
  const aliases = expandRealAliases([
    userId,
    ...String(req.query.aliases || '').split(','),
  ]);
  if (aliases.length === 0) {
    res.json({ success: true, conversations: [] });
    return;
  }
  const mySet = new Set(aliases);

  const mergedList: ConversationItem[] = [];

  Object.values(store.conversations).forEach((conv) => {
    const aliasGroups = Object.values(conv.participantAliases || {}).flat();
    const allConvParticipants = expandChatAliases([...conv.participants, ...aliasGroups]);
    const matchesMe = allConvParticipants.some((p) => mySet.has(p));
    if (!matchesMe) return;

    // Identify the peer participant (any participant whose aliases do NOT overlap mySet)
    let peerId = '';
    let peerAliasesForConv: string[] = [];
    for (const p of conv.participants) {
      const pNorm = normalizeId(p);
      const pAliases = expandChatAliases([pNorm, ...(conv.participantAliases?.[p] || [])]);
      if (!pAliases.some((a) => mySet.has(a))) {
        peerId = pNorm;
        peerAliasesForConv = pAliases;
        break;
      }
    }
    if (!peerId || mySet.has(peerId)) return;

    const peerDetails = conv.participantDetails?.[peerId] || { name: peerId, avatar: '' };
    const dirUser = findDirectoryUserByAliases([peerId, ...peerAliasesForConv]);
    const mergedPeerAliases = Array.from(
      new Set(
        [
          peerId,
          ...peerAliasesForConv,
          ...(dirUser?.aliases || []),
          dirUser?.primaryId,
          dirUser?.userId,
          dirUser?.email,
          dirUser?.authUid,
          dirUser?.mastiBaseUserId,
        ]
          .map((v) => normalizeId(String(v ?? '')))
          .filter((v) => Boolean(v) && !PLACEHOLDER_USER_KEYS.has(v)),
      ),
    );
    const canonicalPeerKey = normalizeId(dirUser?.primaryId) || peerId;

    // Respect deleted conversation tombstones unless a newer message arrived after deletion
    const rawMsgs = store.messages[conv.conversationId] || [];
    const remainingMsgs = rawMsgs.filter(
      (m) => !isServerMessageDeleted(m, aliases, mergedPeerAliases),
    );
    const cutoff = getDeletedConversationCutoff(aliases, mergedPeerAliases, [conv.conversationId]);
    const latestMsg = remainingMsgs[remainingMsgs.length - 1];
    const effectiveLastAt = latestMsg?.createdAt || conv.lastMessageAt || '';
    const effectiveLastMsg = latestMsg ? latestMsg.text : (rawMsgs.length === 0 ? conv.lastMessage : '');
    const effectiveTs = Date.parse(effectiveLastAt) || 0;
    if (cutoff > 0 && effectiveTs <= cutoff && remainingMsgs.length === 0) {
      return;
    }

    // Count unread messages sent by peer to me in this conversation
    const unreadCount = remainingMsgs.filter((m) => {
      if (m.read) return false;
      const sKeys = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
      return !sKeys.some((k) => mySet.has(k));
    }).length;
    const latestSenderAliases = latestMsg
      ? expandChatAliases([latestMsg.senderId, ...(latestMsg.senderAliases || [])])
      : expandChatAliases([conv.lastSenderId]);
    const lastMessageIsMine =
      latestSenderAliases.length > 0 && latestSenderAliases.some((k) => mySet.has(k));

    const isAdminPeer =
      isAdminIdentity(peerId) ||
      isAdminIdentity(dirUser?.primaryId) ||
      isAdminIdentity(dirUser?.userId) ||
      isAdminIdentity(dirUser?.email) ||
      isAdminIdentity(peerDetails?.name) ||
      mergedPeerAliases.some((a) => isAdminIdentity(a));
    const bestName = isAdminPeer
      ? ADMIN_DISPLAY_NAME
      : (peerDetails.name && !PLACEHOLDER_USER_KEYS.has(peerDetails.name.toLowerCase()) ? peerDetails.name : '') ||
        dirUser?.name ||
        peerId;
    const bestAvatar = isAdminPeer ? ADMIN_AVATAR : (peerDetails.avatar || dirUser?.avatar || '');
    const resolvedPeerUserId = isAdminPeer
      ? `@${ADMIN_HANDLE}`
      : (dirUser?.userId || peerDetails.userId || peerId);
    const resolvedPeerEmail = isAdminPeer ? ADMIN_EMAIL : dirUser?.email;
    const isOnline = isAliasOnline(mergedPeerAliases);

    const candidateKeys = new Set([canonicalPeerKey, peerId, ...mergedPeerAliases]);
    const existingIdx = mergedList.findIndex((item) => {
      const itemKeys = [
        item.id,
        item.peerId,
        item.peerUserId,
        item.peerEmail,
        item.peerAuthId,
        ...(item.peerAliases || []),
      ]
        .map(normalizeId)
        .filter(Boolean);
      return itemKeys.some((k) => candidateKeys.has(k));
    });

    if (existingIdx === -1) {
      mergedList.push({
        id: canonicalPeerKey,
        conversationId: conv.conversationId,
        conversationIds: [conv.conversationId],
        peerId: canonicalPeerKey,
        peerName: bestName,
        peerAvatar: bestAvatar,
        peerUserId: resolvedPeerUserId,
        peerEmail: resolvedPeerEmail,
        peerAuthId: dirUser?.authUid,
        peerAliases: mergedPeerAliases,
        isOnline,
        lastMessage: effectiveLastMsg,
        lastMessageAt: effectiveLastAt,
        lastSenderId: latestMsg?.senderId || conv.lastSenderId,
        lastMessageIsMine,
        participants: conv.participants,
        unreadCount,
      });
    } else {
      const prev = mergedList[existingIdx];
      const nextTs = effectiveTs;
      const prevTs = Date.parse(prev.lastMessageAt) || 0;
      const unionAliases = Array.from(
        new Set([...(prev.peerAliases || []), ...mergedPeerAliases]),
      );
      const unionConvIds = Array.from(
        new Set([...(prev.conversationIds || [prev.conversationId]), conv.conversationId]),
      );
      const keepNew = nextTs >= prevTs;
      mergedList[existingIdx] = {
        ...prev,
        id: prev.id || canonicalPeerKey,
        conversationId: keepNew ? conv.conversationId : prev.conversationId,
        conversationIds: unionConvIds,
        peerId: prev.peerId || canonicalPeerKey,
        peerName: isAdminPeer
          ? ADMIN_DISPLAY_NAME
          : (keepNew && bestName && bestName !== peerId ? bestName : '') ||
            (prev.peerName && prev.peerName !== prev.peerId ? prev.peerName : '') ||
            bestName ||
            prev.peerName,
        peerAvatar: isAdminPeer ? ADMIN_AVATAR : (prev.peerAvatar || bestAvatar),
        peerUserId: isAdminPeer ? `@${ADMIN_HANDLE}` : (prev.peerUserId || resolvedPeerUserId),
        peerEmail: isAdminPeer ? ADMIN_EMAIL : (prev.peerEmail || resolvedPeerEmail),
        peerAuthId: prev.peerAuthId || dirUser?.authUid,
        peerAliases: unionAliases,
        isOnline: Boolean(prev.isOnline || isOnline),
        lastMessage: keepNew ? (effectiveLastMsg || prev.lastMessage) : (prev.lastMessage || effectiveLastMsg),
        lastMessageAt: keepNew ? (effectiveLastAt || prev.lastMessageAt) : prev.lastMessageAt,
        lastSenderId: keepNew ? (latestMsg?.senderId || conv.lastSenderId) : prev.lastSenderId,
        lastMessageIsMine: keepNew ? lastMessageIsMine : prev.lastMessageIsMine,
        unreadCount: (prev.unreadCount || 0) + unreadCount,
      };
    }
  });

  const results = mergedList.sort(
    (a, b) => (Date.parse(b.lastMessageAt) || 0) - (Date.parse(a.lastMessageAt) || 0),
  );
  res.json({ success: true, conversations: results });
});

// GET /api/chat/stream?userId=...&aliases=... (Server-Sent Events)
app.get('/api/chat/stream', (req: Request, res: Response) => {
  const userId = normalizeId(String(req.query.userId || ''));
  const aliasKeys = expandChatAliases([
    userId,
    ...String(req.query.aliases || '').split(','),
  ]);
  if (aliasKeys.length === 0) {
    res.status(400).send('userId is required');
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'connected', userId, aliases: aliasKeys })}\n\n`);

  aliasKeys.forEach((alias) => {
    if (!sseListeners.has(alias)) {
      sseListeners.set(alias, new Set());
    }
    sseListeners.get(alias)!.add(res);
  });

  // Keep alive ping
  const interval = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(interval);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(interval);
    aliasKeys.forEach((alias) => {
      sseListeners.get(alias)?.delete(res);
      if (sseListeners.get(alias)?.size === 0) {
        sseListeners.delete(alias);
      }
    });
  });
});

// ── Health & Feed Proxy Endpoints ─────────────────────────────────────────
app.get('/api/health', (_req: Request, res: Response) => {
  return res.status(200).json({ status: 'ok', time: new Date().toISOString() });
});

// ── Persistent Notification Store & Routes ───────────────────────────────
const NOTIFICATIONS_FILE = path.join(DATA_DIR, 'notifications.json');

interface StoredNotificationRecord {
  notificationId: string;
  id: string;
  recipientId: string;
  recipientAliases: string[];
  videoOwnerId?: string;
  senderId: string;
  senderAliases?: string[];
  senderName: string;
  senderAvatar: string;
  fromUserId: string;
  fromUserName: string;
  fromProfilePic: string;
  avatar: string;
  profilePic: string;
  type: 'like' | 'follow' | 'comment' | 'share' | 'save' | string;
  videoId?: string;
  videoThumbnail?: string;
  comment?: string;
  title: string;
  message: string;
  isRead: boolean;
  read: boolean;
  createdAt: string;
}

const normNotifKey = (v: unknown): string =>
  String(v ?? '').trim().replace(/^@+/, '').toLowerCase();

const FAKE_SERVER_NOTIF_ACTORS = new Set([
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
  'someone',
  'a fan',
  'afan',
  'guest',
  'unknown',
  'default',
  'user@masti.in',
]);

const hasRealServerNotifSender = (n: any): boolean => {
  if (!n || typeof n !== 'object') return false;
  const candidates = [
    n.senderId,
    n.fromUserId,
    ...(Array.isArray(n.senderAliases) ? n.senderAliases : []),
    n.senderName,
    n.fromUserName,
  ]
    .map(normNotifKey)
    .filter((k) => Boolean(k) && !FAKE_SERVER_NOTIF_ACTORS.has(k));
  return candidates.length > 0;
};

const normalizeServerNotifVideoId = (val: unknown): string =>
  String(val ?? '')
    .trim()
    .replace(/^db-/i, '')
    .toLowerCase();

const normalizeServerNotifComment = (val: unknown): string =>
  String(val ?? '')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const expandServerNotifTokens = (values: unknown[]): string[] => {
  const out = new Set<string>();
  values.forEach((v) => {
    const k = normNotifKey(v);
    if (!k || FAKE_SERVER_NOTIF_ACTORS.has(k)) return;
    out.add(k);
    if (k.includes('@')) {
      const local = k.split('@')[0]?.trim();
      if (local && !FAKE_SERVER_NOTIF_ACTORS.has(local)) out.add(local);
    }
  });
  return Array.from(out);
};

const collectNotificationRecipientKeys = (n: Partial<StoredNotificationRecord>): string[] =>
  expandServerNotifTokens([
    n.recipientId,
    n.videoOwnerId,
    ...(Array.isArray(n.recipientAliases) ? n.recipientAliases : []),
  ]);

const collectNotificationSenderKeys = (n: Partial<StoredNotificationRecord>): string[] =>
  expandServerNotifTokens([
    (n as any).actorId,
    n.senderId,
    n.fromUserId,
    ...(Array.isArray(n.senderAliases) ? n.senderAliases : []),
  ]);

const dedupeServerNotifications = (records: StoredNotificationRecord[]): StoredNotificationRecord[] => {
  const sorted = [...records].sort(
    (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0),
  );
  const kept: StoredNotificationRecord[] = [];
  for (const r of sorted) {
    if (!r || typeof r !== 'object' || !hasRealServerNotifSender(r)) continue;
    const rawType = String(r.type || 'activity').trim().toLowerCase();
    const rType = rawType === 'bookmark' ? 'save' : (rawType === 'comments' ? 'comment' : rawType);
    if (rType === 'chat' || rType === 'direct_chat_message' || rType.startsWith('support_')) {
      kept.push(r);
      continue;
    }
    const rVid = rType === 'follow' ? '' : normalizeServerNotifVideoId(r.videoId);
    const rComment = rType === 'comment' ? normalizeServerNotifComment(r.comment || r.message) : '';
    const rSenders = collectNotificationSenderKeys(r);
    const rRecipients = collectNotificationRecipientKeys(r);
    if (rSenders.length === 0 || rRecipients.length === 0) continue;

    const dup = kept.find((existing) => {
      const eRawType = String(existing.type || 'activity').trim().toLowerCase();
      const eType = eRawType === 'bookmark' ? 'save' : (eRawType === 'comments' ? 'comment' : eRawType);
      if (eType !== rType) return false;
      const eVid = eType === 'follow' ? '' : normalizeServerNotifVideoId(existing.videoId);
      if (eType !== 'follow' && eVid !== rVid) return false;
      if (eType === 'comment') {
        const eComment = normalizeServerNotifComment(existing.comment || existing.message);
        if (eComment !== rComment) return false;
      }
      const eSenders = collectNotificationSenderKeys(existing);
      const eRecipients = collectNotificationRecipientKeys(existing);
      return (
        rSenders.some((s) => eSenders.includes(s)) &&
        rRecipients.some((rec) => eRecipients.includes(rec))
      );
    });
    if (!dup) {
      kept.push(r);
    } else if (r.isRead || r.read) {
      dup.isRead = true;
      dup.read = true;
    }
  }
  return kept;
};

const DISMISSED_NOTIFICATIONS_FILE = path.join(DATA_DIR, 'dismissed_notifications.json');

interface ServerDismissedNotifSignature {
  type: string;
  videoId: string;
  comment: string;
  actors: string[];
  recipients?: string[];
  dismissedAt?: number;
  title?: string;
  message?: string;
}

interface ServerDismissedNotifStore {
  ids: string[];
  signatures: ServerDismissedNotifSignature[];
}

const SOCIAL_SERVER_NOTIF_TYPES = new Set(['like', 'comment', 'share', 'save', 'follow']);

const normalizeServerNotifType = (rawTypeInput: unknown): string => {
  const rawType = String(rawTypeInput || 'activity')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (rawType === 'bookmark' || rawType === 'bookmarks' || rawType === 'saves' || rawType === 'saved') return 'save';
  if (rawType === 'comments' || rawType === 'commented') return 'comment';
  if (rawType === 'likes' || rawType === 'liked') return 'like';
  if (rawType === 'follows' || rawType === 'followed') return 'follow';
  if (rawType === 'shares' || rawType === 'shared') return 'share';
  return rawType || 'activity';
};

const buildServerDismissSig = (n: any): ServerDismissedNotifSignature | null => {
  if (!n || typeof n !== 'object') return null;
  const type = normalizeServerNotifType(n.type || n.notificationType);
  if (type === 'chat' || type === 'direct_chat_message') return null;
  const videoId = type === 'follow' ? '' : normalizeServerNotifVideoId(n.videoId || n.mediaId);
  const comment = type === 'comment' ? normalizeServerNotifComment(n.comment || n.message) : '';
  const recipients = collectNotificationRecipientKeys(n);
  const recipientSet = new Set(recipients);
  const actors = expandServerNotifTokens([
    n.actorId,
    n.senderId,
    n.fromUserId,
    n.actorName,
    n.senderName,
    n.fromUserName,
    n.userName,
    ...(Array.isArray(n.senderAliases) ? n.senderAliases : []),
  ]).filter((a) => !recipientSet.has(a));
  const title = String(n.title || '').trim().toLowerCase();
  const message = String(n.message || '').trim().toLowerCase();
  const isNonSocial = !SOCIAL_SERVER_NOTIF_TYPES.has(type);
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

const loadDismissedNotificationsStore = (): ServerDismissedNotifStore => {
  try {
    if (fs.existsSync(DISMISSED_NOTIFICATIONS_FILE)) {
      const raw = fs.readFileSync(DISMISSED_NOTIFICATIONS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      return {
        ids: Array.isArray(parsed?.ids)
          ? parsed.ids.map((id: any) => String(id || '').trim().replace(/^fs_/, '')).filter(Boolean)
          : [],
        signatures: Array.isArray(parsed?.signatures)
          ? parsed.signatures.filter((s: any) => s && typeof s === 'object')
          : [],
      };
    }
  } catch (err) {
    console.warn('[Server] Could not read dismissed notifications store:', err);
  }
  return { ids: [], signatures: [] };
};

const saveDismissedNotificationsStore = (store: ServerDismissedNotifStore) => {
  try {
    fs.writeFileSync(
      DISMISSED_NOTIFICATIONS_FILE,
      JSON.stringify(
        {
          ids: store.ids.slice(-3000),
          signatures: store.signatures.slice(-3000),
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch (err) {
    console.warn('[Server] Could not save dismissed notifications store:', err);
  }
};

let dismissedNotificationsStore: ServerDismissedNotifStore = loadDismissedNotificationsStore();

const isServerNotifDismissed = (n: any): boolean => {
  if (!n || typeof n !== 'object') return false;
  const idSet = new Set(dismissedNotificationsStore.ids);
  const candidateIds = [
    n.notificationId,
    n.id,
    n._id,
    ...(Array.isArray(n._mergedIds) ? n._mergedIds : []),
  ]
    .map((v) => String(v || '').trim().replace(/^fs_/, ''))
    .filter((v) => Boolean(v) && v !== 'undefined' && v !== 'null');
  if (candidateIds.some((id) => idSet.has(id))) return true;

  const sig = buildServerDismissSig(n);
  if (!sig) return false;
  const isNonSocial = !SOCIAL_SERVER_NOTIF_TYPES.has(sig.type);
  const createdAtMs = Date.parse(String(n.createdAt || '')) || 0;
  return dismissedNotificationsStore.signatures.some((s) => {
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

const loadNotificationsStore = (): StoredNotificationRecord[] => {
  try {
    if (fs.existsSync(NOTIFICATIONS_FILE)) {
      const raw = fs.readFileSync(NOTIFICATIONS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return dedupeServerNotifications(
          parsed.filter((r) => r && typeof r === 'object' && hasRealServerNotifSender(r) && !isServerNotifDismissed(r)),
        );
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read notifications store:', err);
  }
  return [];
};

const saveNotificationsStore = (records: StoredNotificationRecord[]) => {
  try {
    fs.writeFileSync(NOTIFICATIONS_FILE, JSON.stringify(records.slice(0, 1000), null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save notifications store:', err);
  }
};

let notificationsStore: StoredNotificationRecord[] = loadNotificationsStore();

const createServerFollowNotificationFromRecord = (
  rawRec: FollowStoreRecord,
  options?: { force?: boolean; pushLive?: boolean },
): StoredNotificationRecord | null => {
  const rec = enrichFollowRecordFromDirectory(rawRec);
  if (isSelfFollowRecord(rec) || isGenericAnonymousFollowRecord(rec)) return null;

  const senderAliases = expandServerNotifTokens([
    rec.followerUserId,
    rec.followerId,
    rec.followerEmail,
    rec.followerUid,
    ...(rec.followerAliases ?? []),
  ]);
  const recipientAliases = expandServerNotifTokens([
    rec.followeeId,
    rec.followeeBackendId,
    rec.followeeEmail,
    ...(rec.followeeAliases ?? []),
  ]);
  if (senderAliases.length === 0 || recipientAliases.length === 0) return null;
  const senderSet = new Set(senderAliases);
  if (recipientAliases.some((r) => senderSet.has(r))) return null;

  const cleanSender = normNotifKey(rec.followerUserId || rec.followerId || senderAliases[0]);
  const cleanRecipient = normNotifKey(rec.followeeBackendId || rec.followeeId || recipientAliases[0]);
  const displaySender =
    String(
      !isGenericFollowLabel(rec.followerName, rec.followerId)
        ? rec.followerName
        : rec.followerId || `@${cleanSender}`,
    ).trim() || `@${cleanSender}`;
  const senderAvatar = String(rec.followerPic || '').trim();
  const createdAt = String(rec.updatedAt || rec.createdAt || new Date().toISOString());

  const existing = notificationsStore.find((n) => {
    const nType = normalizeServerNotifType(n.type || (n as any).notificationType);
    if (nType !== 'follow') return false;
    const nSenders = collectNotificationSenderKeys(n);
    const nRecipients = collectNotificationRecipientKeys(n);
    return (
      nSenders.some((s) => senderSet.has(s)) &&
      nRecipients.some((r) => recipientAliases.includes(r))
    );
  });

  if (existing) {
    const existingAgeMs = Date.now() - (Date.parse(String(existing.createdAt || '')) || 0);
    if (!options?.force || (existingAgeMs >= 0 && existingAgeMs < 15000)) {
      return null;
    }
    notificationsStore = notificationsStore.filter((n) => n !== existing);
  }

  const candidateForDismissCheck = {
    type: 'follow',
    senderId: cleanSender,
    senderAliases,
    senderName: displaySender,
    recipientId: cleanRecipient,
    recipientAliases,
    createdAt,
  };
  if (!options?.force && isServerNotifDismissed(candidateForDismissCheck)) {
    return null;
  }

  const notificationId = `notif_follow_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const record: StoredNotificationRecord = {
    notificationId,
    id: notificationId,
    recipientId: cleanRecipient || recipientAliases[0],
    recipientAliases,
    videoOwnerId: cleanRecipient || recipientAliases[0],
    senderId: cleanSender || senderAliases[0],
    senderAliases,
    senderName: displaySender,
    senderAvatar,
    fromUserId: `@${cleanSender || senderAliases[0]}`,
    fromUserName: displaySender,
    fromProfilePic: senderAvatar,
    avatar: senderAvatar,
    profilePic: senderAvatar,
    type: 'follow',
    videoId: '',
    videoThumbnail: '',
    comment: '',
    title: `${displaySender} started following you`,
    message: 'started following you',
    isRead: false,
    read: false,
    createdAt,
  };

  notificationsStore.unshift(record);
  if (notificationsStore.length > 1000) {
    notificationsStore = notificationsStore.slice(0, 1000);
  }
  saveNotificationsStore(notificationsStore);

  if (options?.pushLive) {
    const notifiedSockets = new Set<Response>();
    recipientAliases.forEach((alias) => {
      const clients = sseListeners.get(alias);
      if (!clients) return;
      clients.forEach((clientRes) => {
        if (notifiedSockets.has(clientRes)) return;
        notifiedSockets.add(clientRes);
        try {
          clientRes.write(`data: ${JSON.stringify({ type: 'new_notification', notification: record })}\n\n`);
        } catch {
          clients.delete(clientRes);
        }
      });
    });
  }

  return record;
};

followsStore.forEach((rec) => {
  createServerFollowNotificationFromRecord(rec, { pushLive: false });
});

app.get('/api/notifications/stream', (req: Request, res: Response) => {
  const rawAliases = String(req.query.aliases || req.query.userId || '').trim();
  const aliasKeys = Array.from(
    new Set(rawAliases.split(',').map(normNotifKey).filter(Boolean)),
  );
  if (aliasKeys.length === 0) {
    res.status(400).send('aliases is required');
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'connected', aliases: aliasKeys })}\n\n`);

  aliasKeys.forEach((alias) => {
    if (!sseListeners.has(alias)) {
      sseListeners.set(alias, new Set());
    }
    sseListeners.get(alias)!.add(res);
  });

  const interval = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(interval);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(interval);
    aliasKeys.forEach((alias) => {
      sseListeners.get(alias)?.delete(res);
      if (sseListeners.get(alias)?.size === 0) {
        sseListeners.delete(alias);
      }
    });
  });
});

app.get('/api/notifications', (req: Request, res: Response) => {
  const rawAliases = String(req.query.aliases || req.query.userId || '').trim();
  const queryKeys = Array.from(
    new Set(rawAliases.split(',').map(normNotifKey).filter((k) => k && k !== 'all')),
  );
  if (queryKeys.length === 0) {
    return res.json({ success: true, notifications: [] });
  }
  const querySet = new Set(queryKeys);
  const matching = dedupeServerNotifications(
    notificationsStore.filter((n) => {
      if (!hasRealServerNotifSender(n) || isServerNotifDismissed(n)) return false;
      const recKeys = collectNotificationRecipientKeys(n);
      const isForMe = recKeys.some((k) => querySet.has(k));
      if (!isForMe) return false;
      const senderKeys = collectNotificationSenderKeys(n);
      const isSelf = senderKeys.some((s) => querySet.has(s));
      return !isSelf;
    }),
  ).map((n) => {
    const isAdminSender =
      isAdminIdentity(n.senderId) ||
      isAdminIdentity(n.fromUserId) ||
      isAdminIdentity(n.senderName) ||
      isAdminIdentity(n.fromUserName) ||
      (Array.isArray(n.senderAliases) && n.senderAliases.some((a) => isAdminIdentity(a)));
    if (!isAdminSender) return n;
    return {
      ...n,
      senderName: ADMIN_DISPLAY_NAME,
      fromUserName: ADMIN_DISPLAY_NAME,
      fromUserId: `@${ADMIN_HANDLE}`,
      senderAvatar: ADMIN_AVATAR,
      fromProfilePic: ADMIN_AVATAR,
      avatar: ADMIN_AVATAR,
      profilePic: ADMIN_AVATAR,
    };
  });

  return res.json({ success: true, notifications: matching });
});

app.post('/api/notifications', (req: Request, res: Response) => {
  const body = req.body || {};
  const rawType = String(body.type || 'activity').trim().toLowerCase();
  const type = rawType === 'bookmark' ? 'save' : rawType;
  const cleanSender = normNotifKey(body.senderId || body.fromUserId);
  const allSenderAliases = Array.from(
    new Set(
      [cleanSender, body.fromUserId, ...(Array.isArray(body.senderAliases) ? body.senderAliases : [])]
        .map(normNotifKey)
        .filter((k) => Boolean(k) && !FAKE_SERVER_NOTIF_ACTORS.has(k)),
    ),
  );
  const cleanRecipient = normNotifKey(body.recipientId || body.videoOwnerId);
  const allRecipientAliases = Array.from(
    new Set(
      [cleanRecipient, body.videoOwnerId, ...(Array.isArray(body.recipientAliases) ? body.recipientAliases : [])]
        .map(normNotifKey)
        .filter((k) => Boolean(k) && !FAKE_SERVER_NOTIF_ACTORS.has(k)),
    ),
  );

  if (allRecipientAliases.length === 0 || allSenderAliases.length === 0) {
    return res.status(400).json({ success: false, error: 'real sender and recipient aliases are required.' });
  }

  const senderSet = new Set(allSenderAliases);
  if (allRecipientAliases.some((r) => senderSet.has(r))) {
    return res.json({ success: true, skippedSelf: true });
  }

  const normVideoId = type === 'follow' ? '' : normalizeServerNotifVideoId(body.videoId);
  const commentText = String(body.comment ?? '');
  const normCommentText = type === 'comment' ? normalizeServerNotifComment(commentText || body.message) : '';
  const expandedIncomingSenders = new Set(expandServerNotifTokens(allSenderAliases));
  const expandedIncomingRecipients = expandServerNotifTokens(allRecipientAliases);

  // Permanently prevent duplicates for like/save/follow/share and identical comments (even after read or unlike->re-like)
  const existing = notificationsStore.find((n) => {
    const rawNType = String(n.type || '').toLowerCase();
    const nType = rawNType === 'bookmark' ? 'save' : (rawNType === 'comments' ? 'comment' : rawNType);
    if (nType !== type) return false;
    const nSenders = collectNotificationSenderKeys(n);
    const nRecipients = collectNotificationRecipientKeys(n);
    const matchSender = nSenders.some((s) => expandedIncomingSenders.has(s));
    const matchRecipient = nRecipients.some((r) => expandedIncomingRecipients.includes(r));
    if (!matchSender || !matchRecipient) return false;
    const nVid = nType === 'follow' ? '' : normalizeServerNotifVideoId(n.videoId);
    if (nType !== 'follow' && normVideoId !== nVid) return false;
    if (type === 'comment') {
      return normalizeServerNotifComment(n.comment || n.message) === normCommentText;
    }
    return true;
  });

  if (existing) {
    if (type === 'follow') {
      const existingAgeMs = Date.now() - (Date.parse(String(existing.createdAt || '')) || 0);
      if (!existing.isRead && !existing.read && existingAgeMs >= 0 && existingAgeMs < 15000) {
        return res.json({ success: true, duplicate: true, notification: existing });
      }
      notificationsStore = notificationsStore.filter((n) => n !== existing);
      const beforeSigLen = dismissedNotificationsStore.signatures.length;
      dismissedNotificationsStore.signatures = dismissedNotificationsStore.signatures.filter((s) => {
        if (!s || s.type !== 'follow') return true;
        const actorMatch = Array.isArray(s.actors) && s.actors.some((a) => expandedIncomingSenders.has(normNotifKey(a)));
        if (!actorMatch) return true;
        if (Array.isArray(s.recipients) && s.recipients.length > 0) {
          return !s.recipients.some((r) => expandedIncomingRecipients.includes(normNotifKey(r)));
        }
        return false;
      });
      if (dismissedNotificationsStore.signatures.length !== beforeSigLen) {
        saveDismissedNotificationsStore(dismissedNotificationsStore);
      }
    } else {
      return res.json({ success: true, duplicate: true, notification: existing });
    }
  }

  const notificationId = String(
    body.notificationId ||
      body.id ||
      `notif_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
  );
  const displaySender = String(body.senderName || body.fromUserName || `@${allSenderAliases[0]}`);
  const senderAvatar = String(body.senderAvatar || body.fromProfilePic || body.avatar || '');

  const defaultTitle =
    type === 'like' ? `${displaySender} liked your video` :
    type === 'follow' ? `${displaySender} started following you` :
    type === 'comment' ? `${displaySender} commented: "${commentText.slice(0, 30)}"` :
    type === 'save' ? `${displaySender} saved your video` :
    type === 'share' ? `${displaySender} shared your video` :
    `${displaySender} sent you a notification`;

  const defaultMessage =
    type === 'like' ? 'liked your video' :
    type === 'follow' ? 'started following you' :
    type === 'comment' ? (commentText || 'commented on your video') :
    type === 'save' ? 'saved your video' :
    type === 'share' ? 'shared your video' :
    'new activity';

  const record: StoredNotificationRecord = {
    notificationId,
    id: notificationId,
    recipientId: cleanRecipient || allRecipientAliases[0],
    recipientAliases: allRecipientAliases,
    videoOwnerId: body.videoOwnerId ? String(body.videoOwnerId) : (cleanRecipient || allRecipientAliases[0]),
    senderId: cleanSender || allSenderAliases[0],
    senderAliases: allSenderAliases,
    senderName: displaySender,
    senderAvatar,
    fromUserId: `@${cleanSender || allSenderAliases[0]}`,
    fromUserName: displaySender,
    fromProfilePic: senderAvatar,
    avatar: senderAvatar,
    profilePic: senderAvatar,
    type,
    videoId: body.videoId ? String(body.videoId) : '',
    videoThumbnail: body.videoThumbnail ? String(body.videoThumbnail) : '',
    comment: commentText,
    title: String(body.title || defaultTitle),
    message: String(body.message || defaultMessage),
    isRead: false,
    read: false,
    createdAt: String(body.createdAt || new Date().toISOString()),
  };

  notificationsStore.unshift(record);
  if (notificationsStore.length > 1000) {
    notificationsStore = notificationsStore.slice(0, 1000);
  }
  saveNotificationsStore(notificationsStore);

  // Real-time SSE push to all recipient aliases
  const notifiedSockets = new Set<Response>();
  allRecipientAliases.forEach((alias) => {
    const clients = sseListeners.get(alias);
    if (!clients) return;
    clients.forEach((clientRes) => {
      if (notifiedSockets.has(clientRes)) return;
      notifiedSockets.add(clientRes);
      try {
        clientRes.write(`data: ${JSON.stringify({ type: 'new_notification', notification: record })}\n\n`);
      } catch {
        clients.delete(clientRes);
      }
    });
  });

  return res.json({ success: true, notification: record });
});

function sendAdminVerificationAward(userRecord: DirectoryUserRecord): void {
  if (!userRecord || userRecord.verificationAwardedAt) return;
  const targetId = userRecord.primaryId || userRecord.userId;
  if (!targetId || isAdminIdentity(targetId) || isAdminIdentity(userRecord.email)) return;

  const targetAliases = Array.from(
    new Set(
      [targetId, userRecord.userId, userRecord.email, userRecord.mastiBaseUserId, ...(userRecord.aliases || [])]
        .map(normalizeId)
        .filter(Boolean),
    ),
  );
  if (targetAliases.length === 0) return;

  const chatText =
    'Badhaai ho! 🎉 Aapka account Masti Video Official dwara verify kar diya gaya hai aur aapko Blue Tick (Verified Badge) de diya gaya hai. Ab aap ek verified Masti creator hain! 🇮🇳✨';
  const notifTitle = 'Account Verified (Blue Tick)';
  const notifMsg =
    'Badhaai ho! Aapka account Masti Video Official dwara verify ho gaya hai aur aapko Blue Tick (Verified Badge) mil gaya hai. 🎉';

  // 1. Send official direct chat message
  try {
    const convId = [ADMIN_MASTIBASE_ID, normalizeId(targetId)].sort().join('__');
    processChatMessageSend({
      conversationId: convId,
      senderId: ADMIN_MASTIBASE_ID,
      senderAliases: [ADMIN_MASTIBASE_ID, ADMIN_HANDLE, ADMIN_EMAIL, ADMIN_FIREBASE_UID],
      senderName: ADMIN_DISPLAY_NAME,
      senderAvatar: ADMIN_AVATAR,
      recipientId: normalizeId(targetId),
      recipientAliases: targetAliases,
      recipientName: userRecord.name || targetId,
      recipientAvatar: userRecord.avatar || '',
      text: chatText,
      clientId: `verified_award_${normalizeId(targetId)}`,
    });
  } catch (err) {
    console.warn('[Server] Error sending verification chat:', err);
  }

  // 2. Add Activity notification and broadcast
  try {
    const notifId = `notif_verify_${normalizeId(targetId)}`;
    const record: StoredNotificationRecord = {
      notificationId: notifId,
      id: notifId,
      recipientId: normalizeId(targetId),
      recipientAliases: targetAliases,
      senderId: ADMIN_MASTIBASE_ID,
      senderAliases: [ADMIN_MASTIBASE_ID, ADMIN_HANDLE, ADMIN_EMAIL, ADMIN_FIREBASE_UID],
      senderName: ADMIN_DISPLAY_NAME,
      senderAvatar: ADMIN_AVATAR,
      fromUserId: `@${ADMIN_HANDLE}`,
      fromUserName: ADMIN_DISPLAY_NAME,
      fromProfilePic: ADMIN_AVATAR,
      avatar: ADMIN_AVATAR,
      profilePic: ADMIN_AVATAR,
      type: 'verification',
      title: notifTitle,
      message: notifMsg,
      isRead: false,
      read: false,
      createdAt: new Date().toISOString(),
    };

    notificationsStore.unshift(record);
    if (notificationsStore.length > 1000) {
      notificationsStore = notificationsStore.slice(0, 1000);
    }
    saveNotificationsStore(notificationsStore);

    // Push via SSE
    const notifiedSockets = new Set<Response>();
    targetAliases.forEach((alias) => {
      const clients = sseListeners.get(alias);
      if (!clients) return;
      clients.forEach((clientRes) => {
        if (notifiedSockets.has(clientRes)) return;
        notifiedSockets.add(clientRes);
        try {
          clientRes.write(`data: ${JSON.stringify({ type: 'new_notification', notification: record })}\n\n`);
        } catch {
          clients.delete(clientRes);
        }
      });
    });
  } catch (err) {
    console.warn('[Server] Error creating verification notification:', err);
  }

  userRecord.verificationAwardedAt = new Date().toISOString();
  saveUsersDirectory(usersDirectory);
}

function sendAdminMonetizationAward(userRecord: DirectoryUserRecord): void {
  if (!userRecord || userRecord.monetizationAwardedAt) return;
  const targetId = userRecord.primaryId || userRecord.userId;
  if (!targetId || isAdminIdentity(targetId) || isAdminIdentity(userRecord.email)) return;

  const targetAliases = Array.from(
    new Set(
      [targetId, userRecord.userId, userRecord.email, userRecord.mastiBaseUserId, ...(userRecord.aliases || [])]
        .map(normalizeId)
        .filter(Boolean),
    ),
  );
  if (targetAliases.length === 0) return;

  const chatText =
    'Badhaai ho! 🎉 Aapka account Masti Video Official dwara monetize kar diya gaya hai. Ab aapke videos aur reels par earnings shuru ho chuki hain! 💰✨';
  const notifTitle = 'Monetization Enabled (Earning Active)';
  const notifMsg =
    'Badhaai ho! Aapka account Masti Video Official dwara successfully monetize ho gaya hai. Ab aap views aur creator rewards earn kar sakte hain! 💰🎉';

  // 1. Send official direct chat message
  try {
    const convId = [ADMIN_MASTIBASE_ID, normalizeId(targetId)].sort().join('__');
    processChatMessageSend({
      conversationId: convId,
      senderId: ADMIN_MASTIBASE_ID,
      senderAliases: [ADMIN_MASTIBASE_ID, ADMIN_HANDLE, ADMIN_EMAIL, ADMIN_FIREBASE_UID],
      senderName: ADMIN_DISPLAY_NAME,
      senderAvatar: ADMIN_AVATAR,
      recipientId: normalizeId(targetId),
      recipientAliases: targetAliases,
      recipientName: userRecord.name || targetId,
      recipientAvatar: userRecord.avatar || '',
      text: chatText,
      clientId: `monetize_award_${normalizeId(targetId)}`,
    });
  } catch (err) {
    console.warn('[Server] Error sending monetization chat:', err);
  }

  // 2. Add Activity notification and broadcast
  try {
    const notifId = `notif_monetize_${normalizeId(targetId)}`;
    const record: StoredNotificationRecord = {
      notificationId: notifId,
      id: notifId,
      recipientId: normalizeId(targetId),
      recipientAliases: targetAliases,
      senderId: ADMIN_MASTIBASE_ID,
      senderAliases: [ADMIN_MASTIBASE_ID, ADMIN_HANDLE, ADMIN_EMAIL, ADMIN_FIREBASE_UID],
      senderName: ADMIN_DISPLAY_NAME,
      senderAvatar: ADMIN_AVATAR,
      fromUserId: `@${ADMIN_HANDLE}`,
      fromUserName: ADMIN_DISPLAY_NAME,
      fromProfilePic: ADMIN_AVATAR,
      avatar: ADMIN_AVATAR,
      profilePic: ADMIN_AVATAR,
      type: 'monetization',
      title: notifTitle,
      message: notifMsg,
      isRead: false,
      read: false,
      createdAt: new Date().toISOString(),
    };

    notificationsStore.unshift(record);
    if (notificationsStore.length > 1000) {
      notificationsStore = notificationsStore.slice(0, 1000);
    }
    saveNotificationsStore(notificationsStore);

    // Push via SSE
    const notifiedSockets = new Set<Response>();
    targetAliases.forEach((alias) => {
      const clients = sseListeners.get(alias);
      if (!clients) return;
      clients.forEach((clientRes) => {
        if (notifiedSockets.has(clientRes)) return;
        notifiedSockets.add(clientRes);
        try {
          clientRes.write(`data: ${JSON.stringify({ type: 'new_notification', notification: record })}\n\n`);
        } catch {
          clients.delete(clientRes);
        }
      });
    });
  } catch (err) {
    console.warn('[Server] Error creating monetization notification:', err);
  }

  userRecord.monetizationAwardedAt = new Date().toISOString();
  saveUsersDirectory(usersDirectory);
}

// POST /api/admin/verify-user — Give or remove Blue Tick by Masti Video Official Admin
app.post('/api/admin/verify-user', (req: Request, res: Response) => {
  const { targetUserId, targetAliases = [], isVerified, adminId, adminEmail } = req.body || {};
  const isRequesterAdmin = isAdminIdentity(adminId) || isAdminIdentity(adminEmail);
  if (!isRequesterAdmin) {
    return res.status(403).json({ success: false, error: 'Unauthorized: Only Masti Video Official Admin can assign verification.' });
  }

  const cleanTarget = String(targetUserId || '').trim();
  if (!cleanTarget) {
    return res.status(400).json({ success: false, error: 'targetUserId is required.' });
  }

  const rec = upsertDirectoryUser({
    primaryId: cleanTarget,
    userId: cleanTarget,
    aliases: Array.isArray(targetAliases) ? targetAliases : [cleanTarget],
    isVerified: Boolean(isVerified),
  });

  return res.json({
    success: true,
    isVerified: Boolean(isVerified),
    user: rec,
  });
});

// POST /api/admin/monetize-user — Enable or disable Monetization by Masti Video Official Admin
app.post('/api/admin/monetize-user', (req: Request, res: Response) => {
  const { targetUserId, targetAliases = [], isMonetized, adminId, adminEmail } = req.body || {};
  const isRequesterAdmin = isAdminIdentity(adminId) || isAdminIdentity(adminEmail);
  if (!isRequesterAdmin) {
    return res.status(403).json({ success: false, error: 'Unauthorized: Only Masti Video Official Admin can manage monetization.' });
  }

  const cleanTarget = String(targetUserId || '').trim();
  if (!cleanTarget) {
    return res.status(400).json({ success: false, error: 'targetUserId is required.' });
  }

  const rec = upsertDirectoryUser({
    primaryId: cleanTarget,
    userId: cleanTarget,
    aliases: Array.isArray(targetAliases) ? targetAliases : [cleanTarget],
    isMonetizationEnabled: Boolean(isMonetized),
  });

  if (Boolean(isMonetized) && rec) {
    try {
      sendAdminMonetizationAward(rec);
    } catch (err) {
      console.warn('[Server] Failed to trigger sendAdminMonetizationAward:', err);
    }
  }

  return res.json({
    success: true,
    isMonetizationEnabled: Boolean(isMonetized),
    user: rec,
  });
});


app.post('/api/notifications/read', (req: Request, res: Response) => {
  const { aliases, notificationIds } = req.body || {};
  const queryKeys = Array.isArray(aliases) ? aliases.map(normNotifKey).filter(Boolean) : [];
  if (queryKeys.length === 0) {
    return res.json({ success: true, updatedCount: 0 });
  }
  const querySet = new Set(queryKeys);
  const targetIdSet = Array.isArray(notificationIds) && notificationIds.length > 0
    ? new Set(notificationIds.map((id: any) => String(id)))
    : null;

  let updatedCount = 0;
  notificationsStore = notificationsStore.map((n) => {
    const nid = String(n.notificationId || n.id || '');
    if (targetIdSet && !targetIdSet.has(nid)) return n;
    const recKeys = collectNotificationRecipientKeys(n);
    if (!recKeys.some((k) => querySet.has(k))) return n;
    if (n.isRead && n.read) return n;
    updatedCount += 1;
    return { ...n, isRead: true, read: true };
  });

  if (updatedCount > 0) {
    saveNotificationsStore(notificationsStore);
  }
  return res.json({ success: true, updatedCount });
});

app.post('/api/notifications/preserve', (req: Request, res: Response) => {
  const { notifications } = req.body || {};
  if (!Array.isArray(notifications) || notifications.length === 0) {
    return res.json({ success: true, preservedCount: 0 });
  }
  const existingIds = new Set(notificationsStore.map((n) => String(n.notificationId || n.id || '').replace(/^fs_/, '')));
  let preservedCount = 0;
  for (const raw of notifications) {
    if (!raw || typeof raw !== 'object' || isServerNotifDismissed(raw) || !hasRealServerNotifSender(raw)) continue;
    const nid = String(raw.notificationId || raw.id || '').trim().replace(/^fs_/, '');
    if (!nid || existingIds.has(nid)) continue;
    const recKeys = collectNotificationRecipientKeys(raw);
    const senderKeys = collectNotificationSenderKeys(raw);
    if (recKeys.length === 0 || senderKeys.length === 0) continue;
    if (recKeys.some((r) => senderKeys.includes(r))) continue;
    existingIds.add(nid);
    notificationsStore.push({
      ...raw,
      notificationId: nid,
      id: nid,
      recipientId: raw.recipientId || recKeys[0],
      recipientAliases: recKeys,
      senderId: raw.senderId || senderKeys[0],
      senderAliases: senderKeys,
    });
    preservedCount += 1;
  }
  if (preservedCount > 0) {
    notificationsStore = dedupeServerNotifications(notificationsStore);
    saveNotificationsStore(notificationsStore);
  }
  return res.json({ success: true, preservedCount });
});

app.post('/api/notifications/dismiss', (req: Request, res: Response) => {
  const { aliases, notificationIds, dismissedItems } = req.body || {};
  const targetIds = new Set<string>(
    Array.isArray(notificationIds)
      ? notificationIds.map((id: any) => String(id || '').trim().replace(/^fs_/, '')).filter(Boolean)
      : [],
  );
  const items = Array.isArray(dismissedItems) ? dismissedItems : [];
  items.forEach((it: any) => {
    const ids = [it?.notificationId, it?.id, it?._id, ...(Array.isArray(it?._mergedIds) ? it._mergedIds : [])]
      .map((v) => String(v || '').trim().replace(/^fs_/, ''))
      .filter((v) => Boolean(v) && v !== 'undefined' && v !== 'null');
    ids.forEach((id) => targetIds.add(id));
  });

  if (targetIds.size === 0 && items.length === 0) {
    return res.json({ success: true, removedCount: 0 });
  }

  const queryKeys = Array.isArray(aliases) ? aliases.map(normNotifKey).filter(Boolean) : [];
  const querySet = new Set(queryKeys);

  // Collect signatures from any matching stored records + explicit dismissedItems
  const idSetAfter = new Set<string>(dismissedNotificationsStore.ids);
  targetIds.forEach((id) => idSetAfter.add(id));

  const sigCandidates: any[] = [...items];
  notificationsStore.forEach((n) => {
    const nIds = [n.notificationId, n.id, (n as any)._id]
      .map((v) => String(v || '').trim().replace(/^fs_/, ''))
      .filter(Boolean);
    if (nIds.some((nid) => targetIds.has(nid))) {
      sigCandidates.push(n);
    }
  });

  const dismissedAtNow = Date.now();
  sigCandidates.forEach((item) => {
    const sig = buildServerDismissSig(item);
    if (!sig) return;
    const isNonSocial = !SOCIAL_SERVER_NOTIF_TYPES.has(sig.type);
    const dup = dismissedNotificationsStore.signatures.find((e) => {
      if (e.type !== sig.type) return false;
      if (isNonSocial) {
        if (sig.title !== undefined && (e.title !== sig.title || e.message !== sig.message)) return false;
        if (sig.comment && e.comment !== sig.comment) return false;
        if (sig.actors.length === 0 || !Array.isArray(e.actors) || e.actors.length === 0) {
          return sig.actors.length === 0 && (!e.actors || e.actors.length === 0);
        }
        return sig.actors.some((a) => e.actors.includes(a));
      }
      if (sig.type !== 'follow' && e.videoId !== sig.videoId) return false;
      if (sig.type === 'comment' && e.comment !== sig.comment) return false;
      if (
        Array.isArray(e.recipients) &&
        e.recipients.length > 0 &&
        Array.isArray(sig.recipients) &&
        sig.recipients.length > 0 &&
        !sig.recipients.some((r) => e.recipients!.includes(r))
      ) {
        return false;
      }
      return sig.actors.length > 0 && Array.isArray(e.actors) && sig.actors.some((a) => e.actors.includes(a));
    });
    if (dup) {
      dup.actors = Array.from(new Set([...(dup.actors || []), ...sig.actors]));
      if (Array.isArray(sig.recipients) && sig.recipients.length > 0) {
        dup.recipients = Array.from(new Set([...(dup.recipients || []), ...sig.recipients]));
      }
      dup.dismissedAt = dismissedAtNow;
    } else {
      dismissedNotificationsStore.signatures.push({ ...sig, dismissedAt: dismissedAtNow });
    }
  });
  dismissedNotificationsStore.ids = Array.from(idSetAfter);
  saveDismissedNotificationsStore(dismissedNotificationsStore);

  const beforeLen = notificationsStore.length;
  notificationsStore = notificationsStore.filter((n) => {
    const nIds = [n.notificationId, n.id, (n as any)._id, ...(Array.isArray((n as any)._mergedIds) ? (n as any)._mergedIds : [])]
      .map((v) => String(v || '').trim().replace(/^fs_/, ''))
      .filter(Boolean);
    const idMatch = nIds.some((nid) => targetIds.has(nid));
    const sigMatch = isServerNotifDismissed(n);
    if (!idMatch && !sigMatch) return true;
    if (querySet.size > 0 && !idMatch) {
      const recKeys = collectNotificationRecipientKeys(n);
      if (recKeys.length > 0 && !recKeys.some((k) => querySet.has(k))) {
        return true;
      }
    }
    return false;
  });

  const removedCount = beforeLen - notificationsStore.length;
  if (removedCount > 0) {
    saveNotificationsStore(notificationsStore);
  }
  return res.json({ success: true, removedCount });
});

// ── Persistent Follow Graph API Routes ────────────────────────────────────
app.get('/api/follows', (req: Request, res: Response) => {
  const rawIdentities = String(req.query.identities || req.query.userId || '').trim();
  const queryKeys = Array.from(
    new Set(rawIdentities.split(',').map(normFollowKey).filter(Boolean)),
  );
  if (queryKeys.length === 0) {
    return res.json({ success: true, followers: [], following: [] });
  }
  const querySet = new Set(queryKeys);
  const followersList: FollowStoreRecord[] = [];
  const followingList: FollowStoreRecord[] = [];
  const seenFollowerAliases = new Set<string>();
  const seenFolloweeAliases = new Set<string>();

  followsStore.forEach((rawRec) => {
    const rec = enrichFollowRecordFromDirectory(rawRec);
    if (isSelfFollowRecord(rec) || isGenericAnonymousFollowRecord(rec)) return;
    const fAliases = Array.from(
      new Set(
        [
          ...(rec.followerAliases ?? []),
          rec.followerUserId,
          rec.followerId,
          rec.followerEmail,
          rec.followerUid,
        ]
          .map(normFollowKey)
          .filter(Boolean),
      ),
    );
    const tAliases = Array.from(
      new Set(
        [
          ...(rec.followeeAliases ?? []),
          rec.followeeId,
          rec.followeeBackendId,
          rec.followeeEmail,
        ]
          .map(normFollowKey)
          .filter(Boolean),
      ),
    );
    if (isTombstonedFollowPair(fAliases, tAliases)) return;

    const matchesFollower = fAliases.some((k) => querySet.has(k));
    const matchesFollowee = tAliases.some((k) => querySet.has(k));

    if (matchesFollowee && !matchesFollower) {
      if (fAliases.length > 0 && !fAliases.some((k) => querySet.has(k)) && !fAliases.some((k) => seenFollowerAliases.has(k))) {
        fAliases.forEach((k) => seenFollowerAliases.add(k));
        followersList.push(rec);
      }
    }
    if (matchesFollower && !matchesFollowee) {
      if (tAliases.length > 0 && !tAliases.some((k) => querySet.has(k)) && !tAliases.some((k) => seenFolloweeAliases.has(k))) {
        tAliases.forEach((k) => seenFolloweeAliases.add(k));
        followingList.push(rec);
      }
    }
  });

  const matchingUnfollows = followTombstones.filter(
    (t) =>
      t.followerAliases.some((a) => querySet.has(normFollowKey(a))) ||
      t.followeeAliases.some((a) => querySet.has(normFollowKey(a))),
  );

  return res.json({
    success: true,
    followers: followersList,
    following: followingList,
    unfollows: matchingUnfollows,
  });
});

app.post('/api/follows/sync', (req: Request, res: Response) => {
  const { isFollowing, followerAliases, followeeAliases, record } = req.body || {};
  const fKeys = Array.from(
    new Set(
      [
        ...(Array.isArray(followerAliases) ? followerAliases : []),
        record?.followerUserId,
        record?.followerId,
        record?.followerEmail,
        record?.followerUid,
      ]
        .map(normFollowKey)
        .filter(Boolean),
    ),
  );
  const tKeys = Array.from(
    new Set(
      [
        ...(Array.isArray(followeeAliases) ? followeeAliases : []),
        record?.followeeId,
        record?.followeeBackendId,
        record?.followeeEmail,
      ]
        .map(normFollowKey)
        .filter(Boolean),
    ),
  );

  if (fKeys.length === 0 || tKeys.length === 0) {
    return res.status(400).json({ success: false, error: 'follower and followee aliases are required.' });
  }
  const fSet = new Set(fKeys);
  const tSet = new Set(tKeys);
  if (tKeys.some((k) => fSet.has(k))) {
    // Strip any legacy self-follow match and do not store a self-follow
    followsStore = followsStore.filter((rec) => !isSelfFollowRecord(rec));
    saveFollowsStore(followsStore);
    return res.json({ success: true, skippedSelfFollow: true });
  }

  const wasAlreadyFollowing = followsStore.some((rec) => {
    if (isSelfFollowRecord(rec) || isGenericAnonymousFollowRecord(rec)) return false;
    const recF = [
      ...(rec.followerAliases ?? []),
      rec.followerUserId,
      rec.followerId,
      rec.followerEmail,
      rec.followerUid,
    ].map(normFollowKey);
    const recT = [
      ...(rec.followeeAliases ?? []),
      rec.followeeId,
      rec.followeeBackendId,
      rec.followeeEmail,
    ].map(normFollowKey);
    return recF.some((k) => fSet.has(k)) && recT.some((k) => tSet.has(k));
  });

  followsStore = followsStore.filter((rec) => {
    if (isSelfFollowRecord(rec)) return false;
    const recF = [
      ...(rec.followerAliases ?? []),
      rec.followerUserId,
      rec.followerId,
      rec.followerEmail,
      rec.followerUid,
    ].map(normFollowKey);
    const recT = [
      ...(rec.followeeAliases ?? []),
      rec.followeeId,
      rec.followeeBackendId,
      rec.followeeEmail,
    ].map(normFollowKey);
    const samePair = recF.some((k) => fSet.has(k)) && recT.some((k) => tSet.has(k));
    return !samePair;
  });

  const prevTombstoneLen = followTombstones.length;
  const wasTombstoned = followTombstones.some(
    (t) =>
      t.followerAliases.some((a) => fSet.has(normFollowKey(a))) &&
      t.followeeAliases.some((a) => tSet.has(normFollowKey(a))),
  );
  followTombstones = followTombstones.filter(
    (t) =>
      !(
        t.followerAliases.some((a) => fSet.has(normFollowKey(a))) &&
        t.followeeAliases.some((a) => tSet.has(normFollowKey(a)))
      ),
  );

  if (isFollowing) {
    if (followTombstones.length !== prevTombstoneLen) {
      saveFollowTombstones(followTombstones);
    }
    const nowIso = new Date().toISOString();
    const canonicalFollower = normFollowKey(record?.followerUserId || record?.followerId || fKeys[0]);
    const canonicalFollowee = normFollowKey(record?.followeeId || tKeys[0]);
    const newRecord = enrichFollowRecordFromDirectory({
      id: `${canonicalFollower}__${canonicalFollowee}`,
      followerId: String(record?.followerId || `@${canonicalFollower}`),
      followerUserId: String(record?.followerUserId || record?.followerId || `@${canonicalFollower}`),
      followerEmail: record?.followerEmail ? String(record.followerEmail) : undefined,
      followerUid: record?.followerUid ? String(record.followerUid) : undefined,
      followerName: String(record?.followerName || record?.followerId || `@${canonicalFollower}`),
      followerPic: String(record?.followerPic || ''),
      ...(typeof record?.followerVerified === 'boolean' ? { followerVerified: record.followerVerified } : {}),
      followerAliases: fKeys,
      followeeId: String(record?.followeeId || `@${canonicalFollowee}`),
      followeeBackendId: record?.followeeBackendId ? String(record.followeeBackendId) : undefined,
      followeeEmail: record?.followeeEmail ? String(record.followeeEmail) : undefined,
      followeeName: String(record?.followeeName || record?.followeeId || `@${canonicalFollowee}`),
      followeePic: String(record?.followeePic || ''),
      ...(typeof record?.followeeVerified === 'boolean' ? { followeeVerified: record.followeeVerified } : {}),
      followeeAliases: tKeys,
      createdAt: String(record?.createdAt || nowIso),
      updatedAt: nowIso,
    });
    if (!isGenericAnonymousFollowRecord(newRecord)) {
      followsStore.push(newRecord);
      const isFreshFollowEvent = !wasAlreadyFollowing || wasTombstoned;
      if (isFreshFollowEvent) {
        const beforeSigLen = dismissedNotificationsStore.signatures.length;
        dismissedNotificationsStore.signatures = dismissedNotificationsStore.signatures.filter((s) => {
          if (!s || s.type !== 'follow') return true;
          const actorMatch = Array.isArray(s.actors) && s.actors.some((a) => fSet.has(normNotifKey(a)));
          if (!actorMatch) return true;
          if (Array.isArray(s.recipients) && s.recipients.length > 0) {
            return !s.recipients.some((r) => tSet.has(normNotifKey(r)));
          }
          return false;
        });
        if (dismissedNotificationsStore.signatures.length !== beforeSigLen) {
          saveDismissedNotificationsStore(dismissedNotificationsStore);
        }
      }
      createServerFollowNotificationFromRecord(newRecord, {
        force: isFreshFollowEvent,
        pushLive: true,
      });
    }
  } else {
    followTombstones.push({
      followerAliases: fKeys,
      followeeAliases: tKeys,
      unfollowedAt: Date.now(),
    });
    saveFollowTombstones(followTombstones);
    const beforeNotifsLen = notificationsStore.length;
    notificationsStore = notificationsStore.filter((n) => {
      if (normalizeServerNotifType(n.type || (n as any).notificationType) !== 'follow') return true;
      const nSenders = collectNotificationSenderKeys(n);
      const nRecipients = collectNotificationRecipientKeys(n);
      return !(nSenders.some((s) => fSet.has(s)) && nRecipients.some((r) => tSet.has(r)));
    });
    if (notificationsStore.length !== beforeNotifsLen) {
      saveNotificationsStore(notificationsStore);
    }
  }

  saveFollowsStore(followsStore);
  try {
    broadcastWsToAliases([...fKeys, ...tKeys], {
      type: 'follow:updated',
      isFollowing: Boolean(isFollowing),
      followerAliases: fKeys,
      followeeAliases: tKeys,
    });
  } catch {}
  return res.json({ success: true, count: followsStore.length });
});

app.post('/api/follows/migrate', (req: Request, res: Response) => {
  const incoming = Array.isArray(req.body?.records) ? req.body.records : [];
  let changed = false;
  incoming.forEach((raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    const fKeys = Array.from(
      new Set(
        [
          ...(Array.isArray(raw.followerAliases) ? raw.followerAliases : []),
          raw.followerUserId,
          raw.followerId,
          raw.followerEmail,
          raw.followerUid,
        ]
          .map(normFollowKey)
          .filter((k) => Boolean(k) && !isGenericFollowAlias(k)),
      ),
    );
    const tKeys = Array.from(
      new Set(
        [
          ...(Array.isArray(raw.followeeAliases) ? raw.followeeAliases : []),
          raw.followeeId,
          raw.followeeBackendId,
          raw.followeeEmail,
        ]
          .map(normFollowKey)
          .filter((k) => Boolean(k) && !isGenericFollowAlias(k)),
      ),
    );
    if (fKeys.length === 0 || tKeys.length === 0) return;
    const fSet = new Set(fKeys);
    if (tKeys.some((k) => fSet.has(k))) return; // Never migrate self-follow
    if (isTombstonedFollowPair(fKeys, tKeys)) return; // Never resurrect unfollowed pair
    const tSet = new Set(tKeys);
    const exists = followsStore.some((rec) => {
      const recF = [...(rec.followerAliases ?? []), rec.followerUserId, rec.followerId].map(normFollowKey);
      const recT = [...(rec.followeeAliases ?? []), rec.followeeId, rec.followeeBackendId].map(normFollowKey);
      return recF.some((k) => fSet.has(k)) && recT.some((k) => tSet.has(k));
    });
    if (!exists) {
      const nowIso = new Date().toISOString();
      const canonicalFollower = normFollowKey(raw.followerUserId || raw.followerId || fKeys[0]);
      const canonicalFollowee = normFollowKey(raw.followeeId || tKeys[0]);
      followsStore.push(enrichFollowRecordFromDirectory({
        id: `${canonicalFollower}__${canonicalFollowee}`,
        followerId: String(raw.followerId || `@${canonicalFollower}`),
        followerUserId: String(raw.followerUserId || raw.followerId || `@${canonicalFollower}`),
        followerEmail: raw.followerEmail ? String(raw.followerEmail) : undefined,
        followerUid: raw.followerUid ? String(raw.followerUid) : undefined,
        followerName: String(raw.followerName || raw.followerId || `@${canonicalFollower}`),
        followerPic: String(raw.followerPic || ''),
        ...(typeof raw.followerVerified === 'boolean' ? { followerVerified: raw.followerVerified } : {}),
        followerAliases: fKeys,
        followeeId: String(raw.followeeId || `@${canonicalFollowee}`),
        followeeBackendId: raw.followeeBackendId ? String(raw.followeeBackendId) : undefined,
        followeeEmail: raw.followeeEmail ? String(raw.followeeEmail) : undefined,
        followeeName: String(raw.followeeName || raw.followeeId || `@${canonicalFollowee}`),
        followeePic: String(raw.followeePic || ''),
        ...(typeof raw.followeeVerified === 'boolean' ? { followeeVerified: raw.followeeVerified } : {}),
        followeeAliases: tKeys,
        createdAt: String(raw.createdAt || nowIso),
        updatedAt: nowIso,
      }));
      changed = true;
    }
  });
  if (changed) saveFollowsStore(followsStore);
  return res.json({ success: true, total: followsStore.length });
});

app.post('/api/follows/rename-owner', (req: Request, res: Response) => {
  const {
    oldIdentities,
    uid,
    email,
    mastiBaseUserId,
    newHandle,
    newName,
    newAvatar,
  } = req.body || {};
  const cleanNewHandle = String(newHandle ?? '').trim();
  const normNew = normFollowKey(cleanNewHandle);
  if (!normNew) {
    return res.status(400).json({ success: false, error: 'newHandle is required.' });
  }
  const handleWithAt = cleanNewHandle.startsWith('@') ? cleanNewHandle : `@${cleanNewHandle}`;
  const ownerAliasSet = new Set(
    [
      ...(Array.isArray(oldIdentities) ? oldIdentities : []),
      uid,
      email,
      mastiBaseUserId,
      handleWithAt,
    ]
      .map(normFollowKey)
      .filter(Boolean),
  );
  const mergedOwnerAliases = Array.from(ownerAliasSet);
  let updatedCount = 0;

  followsStore = followsStore
    .map((rec) => {
      const fAliases = [
        ...(rec.followerAliases ?? []),
        rec.followerUserId,
        rec.followerId,
        rec.followerEmail,
        rec.followerUid,
      ]
        .map(normFollowKey)
        .filter(Boolean);
      const tAliases = [
        ...(rec.followeeAliases ?? []),
        rec.followeeId,
        rec.followeeBackendId,
        rec.followeeEmail,
      ]
        .map(normFollowKey)
        .filter(Boolean);

      const isFollowerOwner = fAliases.some((k) => ownerAliasSet.has(k));
      const isFolloweeOwner = tAliases.some((k) => ownerAliasSet.has(k));
      if (!isFollowerOwner && !isFolloweeOwner) return rec;
      if (isFollowerOwner && isFolloweeOwner) return null;

      updatedCount += 1;
      const next: FollowStoreRecord = { ...rec, updatedAt: new Date().toISOString() };
      if (isFollowerOwner) {
        next.followerId = handleWithAt;
        next.followerUserId = handleWithAt;
        if (newName) next.followerName = String(newName);
        if (newAvatar) next.followerPic = String(newAvatar);
        if (uid) next.followerUid = String(uid);
        if (email) next.followerEmail = String(email);
        next.followerAliases = Array.from(new Set([...fAliases, ...mergedOwnerAliases]));
      }
      if (isFolloweeOwner) {
        next.followeeId = handleWithAt;
        if (newName) next.followeeName = String(newName);
        if (newAvatar) next.followeePic = String(newAvatar);
        if (mastiBaseUserId) next.followeeBackendId = String(mastiBaseUserId);
        if (email) next.followeeEmail = String(email);
        next.followeeAliases = Array.from(new Set([...tAliases, ...mergedOwnerAliases]));
      }
      const nextFKey = normFollowKey(next.followerUserId || next.followerId);
      const nextTKey = normFollowKey(next.followeeId || next.followeeBackendId);
      if (nextFKey && nextTKey) {
        next.id = `${nextFKey}__${nextTKey}`;
      }
      return next;
    })
    .filter((rec): rec is FollowStoreRecord => Boolean(rec) && !isSelfFollowRecord(rec));

  if (updatedCount > 0) saveFollowsStore(followsStore);
  return res.json({ success: true, updatedCount });
});

const VIDEO_SONGS_FILE = path.join(DATA_DIR, 'video_songs.json');

interface StoredVideoSongRecord {
  song: {
    id: string;
    title: string;
    artist: string;
    duration?: string;
    cover?: string;
    audioUrl?: string;
    trimStart?: number;
    trimEnd?: number;
    genre?: string;
    userId?: string;
    isOriginal?: boolean;
  };
  musicVol?: number;
  originalSoundVol?: number;
  updatedAt: string;
}

const loadVideoSongsStore = (): Record<string, StoredVideoSongRecord> => {
  try {
    if (fs.existsSync(VIDEO_SONGS_FILE)) {
      const raw = fs.readFileSync(VIDEO_SONGS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read video songs store:', err);
  }
  return {};
};

const saveVideoSongsStore = (data: Record<string, StoredVideoSongRecord>) => {
  try {
    fs.writeFileSync(VIDEO_SONGS_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save video songs store:', err);
  }
};

let videoSongsStore = loadVideoSongsStore();

const DELETED_VIDEOS_FILE = path.join(DATA_DIR, 'deleted_videos.json');

const loadDeletedVideosStore = (): Record<string, boolean> => {
  try {
    if (fs.existsSync(DELETED_VIDEOS_FILE)) {
      const raw = fs.readFileSync(DELETED_VIDEOS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read deleted videos store:', err);
  }
  return {};
};

const saveDeletedVideosStore = (data: Record<string, boolean>) => {
  try {
    fs.writeFileSync(DELETED_VIDEOS_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save deleted videos store:', err);
  }
};

let deletedVideosStore: Record<string, boolean> = loadDeletedVideosStore();

const RENDITIONS_DIR = path.join(DATA_DIR, 'renditions');
if (!fs.existsSync(RENDITIONS_DIR)) {
  fs.mkdirSync(RENDITIONS_DIR, { recursive: true });
}
const VIDEO_QUALITIES_FILE = path.join(DATA_DIR, 'video_qualities.json');

export interface StoredVideoQualityItem {
  id: string;
  quality: string;
  label: string;
  url: string;
  bytes?: number;
}

export interface StoredVideoQualityRecord {
  videoId: string;
  originalUrl?: string;
  qualityUrls: Record<string, string>;
  qualities: StoredVideoQualityItem[];
  updatedAt: string;
}

const MASTI_QUALITY_PRESETS = [
  { key: '260p', size: 260, crf: '28', maxrate: '350k', bufsize: '700k', audioBitrate: '64k' },
  { key: '360p', size: 360, crf: '27', maxrate: '600k', bufsize: '1200k', audioBitrate: '96k' },
  { key: '460p', size: 460, crf: '25', maxrate: '1000k', bufsize: '2000k', audioBitrate: '96k' },
  { key: '720p', size: 720, crf: '23', maxrate: '2500k', bufsize: '5000k', audioBitrate: '128k' },
  { key: '1080p', size: 1080, crf: '22', maxrate: '4500k', bufsize: '9000k', audioBitrate: '128k' },
] as const;

const loadVideoQualitiesStore = (): Record<string, StoredVideoQualityRecord> => {
  try {
    if (fs.existsSync(VIDEO_QUALITIES_FILE)) {
      const raw = fs.readFileSync(VIDEO_QUALITIES_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[Server] Could not read video qualities store:', err);
  }
  return {};
};

const saveVideoQualitiesStore = (data: Record<string, StoredVideoQualityRecord>) => {
  try {
    fs.writeFileSync(VIDEO_QUALITIES_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Server] Could not save video qualities store:', err);
  }
};

let videoQualitiesStore = loadVideoQualitiesStore();

const sanitizeRenditionId = (rawId: string): string =>
  String(rawId || 'vid')
    .replace(/^db-/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 100) || `v_${Date.now()}`;

const findSavedVideoQualityRecord = (item: any): StoredVideoQualityRecord | null => {
  if (!item || typeof item !== 'object') return null;
  const keys = [
    ...buildVideoIdentityKeys(item.id, item.videoUrl || item.url || item.mediaUrl),
    ...buildVideoIdentityKeys(item.mediaId || item.videoId, item.streamUrl),
  ];
  for (const key of keys) {
    const found = videoQualitiesStore[key];
    if (found?.qualityUrls && Object.keys(found.qualityUrls).length > 0) {
      return found;
    }
  }
  return null;
};

const buildVideoIdentityKeys = (videoId?: unknown, videoUrl?: unknown): string[] => {
  const keys: string[] = [];
  const rawId = String(videoId || '').trim();
  if (rawId) {
    keys.push(rawId);
    const cleanId = rawId.replace(/^db-/, '');
    if (cleanId) {
      keys.push(cleanId);
      keys.push(`db-${cleanId}`);
    }
  }
  const rawUrl = String(videoUrl || '').trim();
  if (rawUrl) {
    keys.push(rawUrl);
    keys.push(rawUrl.split('?')[0]);
  }
  return Array.from(new Set(keys.filter(Boolean)));
};

const isServerVideoDeleted = (item: any): boolean => {
  if (!item || typeof item !== 'object') return false;
  const keys = [
    ...buildVideoIdentityKeys(item.id, item.videoUrl || item.url || item.mediaUrl),
    ...buildVideoIdentityKeys(item.mediaId, item.streamUrl),
  ];
  return keys.some((k) => Boolean(deletedVideosStore[k]));
};

app.get('/api/videos/deleted', (_req: Request, res: Response) => {
  return res.json({ success: true, deletedIds: deletedVideosStore });
});

// ── Comments Endpoints ────────────────────────────────────────────────────
app.get(['/api/comments/:videoId', '/api/v1/social/comments/:videoId'], async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const rawVideoId = String(req.params.videoId || '').trim();
  const cleanVideoId = rawVideoId.replace(/^db-/, '');
  if (!cleanVideoId) {
    return res.json({ success: true, count: 0, commentsCount: 0, comments: [], data: [] });
  }

  const localList = commentsStore[cleanVideoId] || commentsStore[rawVideoId] || [];

  let upstreamList: any[] = [];
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const upstreamRes = await fetch(
      `https://masti-basen.lovable.app/api/v1/social/comments/${encodeURIComponent(cleanVideoId)}`,
      {
        signal: controller.signal,
        headers: {
          'x-api-key': 'mb_live_rajkali_8789_7b31a6fe89d24643',
        },
      }
    );
    clearTimeout(timeout);
    if (upstreamRes.ok) {
      const data = await upstreamRes.json();
      if (Array.isArray(data?.comments)) {
        upstreamList = data.comments;
      } else if (Array.isArray(data?.data)) {
        upstreamList = data.data;
      }
    }
  } catch {}

  const seenIds = new Set<string>();
  const merged: ServerCommentRecord[] = [];

  for (const c of localList) {
    const idKey = String(c.id || '').trim();
    if (idKey) seenIds.add(idKey);
    merged.push(enrichCommentWithLatestAuthorInfo(c));
  }

  for (const u of upstreamList) {
    const uId = String(u.id || '').trim();
    const uText = String(u.comment || u.text || u.message || '').trim().toLowerCase();
    const uUser = String(u.userId || u.username || u.userName || '').trim().toLowerCase();
    const isDup =
      (uId && seenIds.has(uId)) ||
      merged.some(
        (m) =>
          String(m.comment || m.text || '').trim().toLowerCase() === uText &&
          String(m.userId || m.userName || '').trim().toLowerCase() === uUser,
      );
    if (!isDup) {
      if (uId) seenIds.add(uId);
      const converted: ServerCommentRecord = {
        id: uId || `c_up_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        videoId: cleanVideoId,
        userId: String(u.userId || u.userName || 'User'),
        userName: String(u.userName || u.username || u.name || 'User'),
        username: String(u.userName || u.username || u.name || 'User'),
        name: String(u.userName || u.username || u.name || 'User'),
        displayName: String(u.userName || u.username || u.name || 'User'),
        userAvatar: String(u.userAvatar || u.profilePic || u.avatar || ''),
        profilePic: String(u.userAvatar || u.profilePic || u.avatar || ''),
        avatar: String(u.userAvatar || u.profilePic || u.avatar || ''),
        comment: String(u.comment || u.text || u.message || '').trim(),
        text: String(u.comment || u.text || u.message || '').trim(),
        likes: Number(u.likes || 0),
        time: String(u.time || u.createdAt || 'recent'),
        createdAt: String(u.createdAt || new Date().toISOString()),
        timestamp: Date.parse(u.createdAt) || Date.now(),
        isVerified: Boolean(u.isVerified),
      };
      merged.push(enrichCommentWithLatestAuthorInfo(converted));
    }
  }

  if (merged.length !== localList.length) {
    commentsStore[cleanVideoId] = merged;
    saveCommentsStore(commentsStore);
  }

  const social = videoSocialStore[cleanVideoId] || {
    likes: 0,
    comments: 0,
    likedUsers: [],
    updatedAt: Date.now(),
  };
  if (social.comments !== merged.length) {
    social.comments = Math.max(social.comments, merged.length);
    social.updatedAt = Date.now();
    videoSocialStore[cleanVideoId] = social;
    saveVideoSocialStore(videoSocialStore);
  }

  return res.json({
    success: true,
    count: merged.length,
    commentsCount: merged.length,
    comments: merged,
    data: merged,
  });
});

app.post(['/api/comments', '/api/v1/social/comment'], async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const rawVideoId = String(body.videoId || body.mediaId || body.id || '').trim();
    const cleanVideoId = rawVideoId.replace(/^db-/, '');
    const userId = String(body.userId || body.email || body.accountId || '').trim();
    const userName = String(
      body.userName ||
        body.name ||
        body.username ||
        (userId.includes('@') ? userId.split('@')[0] : userId) ||
        'User',
    ).trim();
    const userAvatar = String(
      body.userAvatar || body.profilePic || body.avatar || body.avatarUrl || '',
    ).trim();
    const commentText = String(body.comment || body.text || body.message || '').trim();

    if (!cleanVideoId || !commentText) {
      return res.status(400).json({ success: false, error: 'videoId and comment are required.' });
    }

    if (userId && (userAvatar || userName)) {
      upsertDirectoryUser({
        primaryId: userId,
        userId: userName || userId,
        name: userName || userId,
        avatar: userAvatar,
        aliases: [userId, ...(userId.includes('@') ? [userId.split('@')[0]] : [])],
      });
    }

    const commentId = String(
      body.id || `c_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
    );
    const newRecord: ServerCommentRecord = {
      id: commentId,
      videoId: cleanVideoId,
      userId: userId || 'anonymous',
      userName,
      username: userName,
      name: userName,
      displayName: userName,
      userAvatar,
      profilePic: userAvatar,
      avatar: userAvatar,
      comment: commentText,
      text: commentText,
      likes: 0,
      time: 'Just now',
      createdAt: new Date().toISOString(),
      timestamp: Date.now(),
      isVerified: Boolean(body.isVerified),
    };

    const existingList = commentsStore[cleanVideoId] || [];
    const exists = existingList.some(
      (c) =>
        c.id === commentId ||
        (c.userId === userId &&
          c.comment.trim() === commentText &&
          Math.abs(c.timestamp - newRecord.timestamp) < 5000),
    );
    if (!exists) {
      commentsStore[cleanVideoId] = [newRecord, ...existingList];
      saveCommentsStore(commentsStore);
    }

    const social = videoSocialStore[cleanVideoId] || {
      likes: 0,
      comments: 0,
      likedUsers: [],
      updatedAt: Date.now(),
    };
    social.comments = Math.max(social.comments + 1, (commentsStore[cleanVideoId] || []).length);
    social.updatedAt = Date.now();
    videoSocialStore[cleanVideoId] = social;
    saveVideoSocialStore(videoSocialStore);

    const upstreamApiKey = String(req.headers['x-user-api-key'] || '').trim();
    const resolvedCommentApiKey = upstreamApiKey.startsWith('mb_live_')
      ? upstreamApiKey
      : 'mb_live_rajkali_8789_7b31a6fe89d24643';
    void fetch('https://masti-basen.lovable.app/api/v1/social/comment', {
      method: 'POST',
      headers: {
        'x-api-key': resolvedCommentApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mediaId: cleanVideoId,
        userId: userId || 'guest',
        userName,
        ...(userAvatar ? { userAvatar } : {}),
        comment: commentText,
      }),
    }).catch((err) => console.warn('[Server] Upstream comment sync warning:', err));

    const enriched = enrichCommentWithLatestAuthorInfo(newRecord);
    return res.json({ success: true, comment: enriched });
  } catch (err: any) {
    console.error('[Server] Comment creation error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ── Likes, Bookmarks, Shares & Social Stats Endpoints ─────────────────────
app.post(['/api/social/like', '/api/v1/social/like'], async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const rawVideoId = String(body.videoId || body.mediaId || body.id || '').trim();
    const cleanVideoId = rawVideoId.replace(/^db-/, '');
    const userId = String(body.userId || body.email || '').trim().toLowerCase();
    const likeVal = typeof body.like === 'boolean' ? body.like : true;

    if (!cleanVideoId) {
      return res.status(400).json({ success: false, error: 'videoId is required' });
    }

    const social = videoSocialStore[cleanVideoId] || {
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      likedUsers: [],
      unlikedUsers: [],
      savedUsers: [],
      unsavedUsers: [],
      sharedUsers: [],
      updatedAt: Date.now(),
    };
    const likedSet = new Set(
      (social.likedUsers || []).map((u) => String(u).trim().toLowerCase()).filter(Boolean),
    );
    const unlikedSet = new Set(
      (social.unlikedUsers || []).map((u) => String(u).trim().toLowerCase()).filter(Boolean),
    );
    const wasLiked = userId ? likedSet.has(userId) : false;
    const wasExplicitlyUnliked = userId ? unlikedSet.has(userId) : false;
    const baselineLikes =
      typeof body.baselineLikes === 'number' && Number.isFinite(body.baselineLikes)
        ? Math.max(0, body.baselineLikes)
        : 0;
    const baseCount = Math.max(Number(social.likes || 0), baselineLikes, likedSet.size);

    if (likeVal) {
      if (userId) {
        likedSet.add(userId);
        unlikedSet.delete(userId);
      }
      if (!userId || !wasLiked) {
        social.likes = Math.max(baseCount + 1, likedSet.size);
      } else {
        social.likes = Math.max(baseCount, likedSet.size);
      }
    } else {
      if (userId) {
        likedSet.delete(userId);
        unlikedSet.add(userId);
      }
      if (!userId || wasLiked) {
        social.likes = Math.max(likedSet.size, Math.max(0, baseCount - 1));
      } else if (!wasExplicitlyUnliked && body.wasBaselineLiked === true && baseCount > likedSet.size) {
        social.likes = Math.max(likedSet.size, baseCount - 1);
      } else {
        social.likes = Math.max(likedSet.size, Number(social.likes || 0));
      }
    }

    social.likedUsers = Array.from(likedSet);
    social.unlikedUsers = Array.from(unlikedSet);
    social.updatedAt = Date.now();
    videoSocialStore[cleanVideoId] = social;
    saveVideoSocialStore(videoSocialStore);

    if (!body.skipUpstream) {
      const reqUserKey = String(req.headers['x-user-api-key'] || '').trim();
      const likeApiKey = reqUserKey.startsWith('mb_live_')
        ? reqUserKey
        : 'mb_live_rajkali_8789_7b31a6fe89d24643';
      void fetch('https://masti-basen.lovable.app/api/v1/social/like', {
        method: 'POST',
        headers: {
          'x-api-key': likeApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mediaId: cleanVideoId,
          userId: userId || 'guest',
          like: likeVal,
        }),
      }).catch((err) => console.warn('[Server] Upstream like sync warning:', err));
    }

    const finalLikesCount = Math.max(Number(social.likes || 0), likedSet.size, likeVal ? 1 : 0);

    return res.json({
      success: true,
      isLiked: likeVal,
      likesCount: finalLikesCount,
      likedUsers: social.likedUsers,
      unlikedUsers: social.unlikedUsers,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/social/bookmark', '/api/v1/social/bookmark'], async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const rawVideoId = String(body.videoId || body.mediaId || body.id || '').trim();
    const cleanVideoId = rawVideoId.replace(/^db-/, '');
    const userId = String(body.userId || body.email || '').trim().toLowerCase();
    const bookmarkVal =
      typeof body.isBookmark === 'boolean'
        ? body.isBookmark
        : typeof body.bookmark === 'boolean'
          ? body.bookmark
          : typeof body.isSaved === 'boolean'
            ? body.isSaved
            : true;

    if (!cleanVideoId) {
      return res.status(400).json({ success: false, error: 'videoId is required' });
    }

    const social = videoSocialStore[cleanVideoId] || {
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      likedUsers: [],
      unlikedUsers: [],
      savedUsers: [],
      unsavedUsers: [],
      sharedUsers: [],
      updatedAt: Date.now(),
    };
    const savedSet = new Set(
      (social.savedUsers || []).map((u) => String(u).trim().toLowerCase()).filter(Boolean),
    );
    const unsavedSet = new Set(
      (social.unsavedUsers || []).map((u) => String(u).trim().toLowerCase()).filter(Boolean),
    );
    const wasSaved = userId ? savedSet.has(userId) : false;
    const wasExplicitlyUnsaved = userId ? unsavedSet.has(userId) : false;
    const baselineSaves =
      typeof body.baselineSaves === 'number' && Number.isFinite(body.baselineSaves)
        ? Math.max(0, body.baselineSaves)
        : 0;
    const baseCount = Math.max(Number(social.saves || 0), baselineSaves, savedSet.size);

    if (bookmarkVal) {
      if (userId) {
        savedSet.add(userId);
        unsavedSet.delete(userId);
      }
      if (!userId || !wasSaved) {
        social.saves = Math.max(baseCount + 1, savedSet.size);
      } else {
        social.saves = Math.max(baseCount, savedSet.size);
      }
    } else {
      if (userId) {
        savedSet.delete(userId);
        unsavedSet.add(userId);
      }
      if (!userId || wasSaved) {
        social.saves = Math.max(savedSet.size, Math.max(0, baseCount - 1));
      } else if (!wasExplicitlyUnsaved && body.wasBaselineSaved === true && baseCount > savedSet.size) {
        social.saves = Math.max(savedSet.size, baseCount - 1);
      } else {
        social.saves = Math.max(savedSet.size, Number(social.saves || 0));
      }
    }

    social.savedUsers = Array.from(savedSet);
    social.unsavedUsers = Array.from(unsavedSet);
    social.updatedAt = Date.now();
    videoSocialStore[cleanVideoId] = social;
    saveVideoSocialStore(videoSocialStore);

    if (!body.skipUpstream) {
      const reqUserKey = String(req.headers['x-user-api-key'] || '').trim();
      const bmApiKey = reqUserKey.startsWith('mb_live_')
        ? reqUserKey
        : 'mb_live_rajkali_8789_7b31a6fe89d24643';
      void fetch('https://masti-basen.lovable.app/api/v1/social/bookmark', {
        method: 'POST',
        headers: {
          'x-api-key': bmApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mediaId: cleanVideoId,
          userId: userId || 'guest',
          isBookmark: bookmarkVal,
        }),
      }).catch((err) => console.warn('[Server] Upstream bookmark sync warning:', err));
    }

    const finalSavesCount = Math.max(Number(social.saves || 0), savedSet.size, bookmarkVal ? 1 : 0);

    return res.json({
      success: true,
      isBookmarked: bookmarkVal,
      isSaved: bookmarkVal,
      savesCount: finalSavesCount,
      savedUsers: social.savedUsers,
      unsavedUsers: social.unsavedUsers,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get(['/api/social/bookmarks/:userId', '/api/v1/social/bookmarks/:userId'], (req: Request, res: Response) => {
  const primary = String(req.params.userId || '').trim().toLowerCase();
  const extraAliases = String(req.query.aliases || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const actorSet = new Set([primary, ...extraAliases].filter(Boolean));
  if (actorSet.size === 0) {
    return res.json({ success: true, bookmarks: [] });
  }
  const bookmarkedVideoIds: string[] = [];
  Object.entries(videoSocialStore).forEach(([videoId, record]) => {
    const savedList = Array.isArray(record?.savedUsers)
      ? record.savedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
      : [];
    if (savedList.some((u) => actorSet.has(u))) {
      bookmarkedVideoIds.push(videoId);
    }
  });
  return res.json({
    success: true,
    userId: primary,
    videoIds: bookmarkedVideoIds,
    bookmarks: bookmarkedVideoIds.map((id) => ({ id, mediaId: id, videoId: id })),
  });
});

app.post(['/api/social/share', '/api/v1/social/share'], async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const rawVideoId = String(body.videoId || body.mediaId || body.id || '').trim();
    const cleanVideoId = rawVideoId.replace(/^db-/, '');
    const userId = String(body.userId || body.email || '').trim().toLowerCase();
    const baselineShares =
      typeof body.baselineShares === 'number' && Number.isFinite(body.baselineShares)
        ? Math.max(0, body.baselineShares)
        : 0;

    if (!cleanVideoId) {
      return res.status(400).json({ success: false, error: 'videoId is required' });
    }

    const social = videoSocialStore[cleanVideoId] || {
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      likedUsers: [],
      unlikedUsers: [],
      savedUsers: [],
      unsavedUsers: [],
      sharedUsers: [],
      updatedAt: Date.now(),
    };
    const sharedSet = new Set(
      (social.sharedUsers || []).map((u) => String(u).trim().toLowerCase()).filter(Boolean),
    );
    if (userId) sharedSet.add(userId);
    const nextShares = Math.max(Number(social.shares || 0), baselineShares) + 1;
    social.shares = nextShares;
    social.sharedUsers = Array.from(sharedSet);
    social.updatedAt = Date.now();
    videoSocialStore[cleanVideoId] = social;
    saveVideoSocialStore(videoSocialStore);

    if (!body.skipUpstream) {
      const reqUserKey = String(req.headers['x-user-api-key'] || '').trim();
      const shareApiKey = reqUserKey.startsWith('mb_live_')
        ? reqUserKey
        : 'mb_live_rajkali_8789_7b31a6fe89d24643';
      void fetch('https://masti-basen.lovable.app/api/v1/social/share', {
        method: 'POST',
        headers: {
          'x-api-key': shareApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mediaId: cleanVideoId,
          userId: userId || 'guest',
          platform: String(body.platform || 'direct'),
        }),
      }).catch((err) => console.warn('[Server] Upstream share sync warning:', err));
    }

    return res.json({
      success: true,
      sharesCount: nextShares,
      sharedUsers: social.sharedUsers,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/social/stats/:videoId', (req: Request, res: Response) => {
  const cleanVideoId = String(req.params.videoId || '').trim().replace(/^db-/, '');
  const social = videoSocialStore[cleanVideoId] || {
    likes: 0,
    comments: 0,
    shares: 0,
    saves: 0,
    likedUsers: [],
    unlikedUsers: [],
    savedUsers: [],
    unsavedUsers: [],
    sharedUsers: [],
  };
  const cList = commentsStore[cleanVideoId] || [];
  const likedUsers = Array.isArray(social.likedUsers) ? social.likedUsers : [];
  const savedUsers = Array.isArray(social.savedUsers) ? social.savedUsers : [];
  const sharedUsers = Array.isArray(social.sharedUsers) ? social.sharedUsers : [];
  res.json({
    success: true,
    likes: Math.max(Number(social.likes || 0), likedUsers.length),
    likedUsers,
    unlikedUsers: Array.isArray(social.unlikedUsers) ? social.unlikedUsers : [],
    saves: Math.max(Number(social.saves || 0), savedUsers.length),
    savedUsers,
    unsavedUsers: Array.isArray(social.unsavedUsers) ? social.unsavedUsers : [],
    shares: Math.max(Number(social.shares || 0), sharedUsers.length),
    sharedUsers,
    comments: Math.max(social.comments || 0, cList.length),
  });
});

app.get('/api/social/stats', (_req: Request, res: Response) => {
  res.json({
    success: true,
    stats: videoSocialStore,
  });
});

const handleServerDeleteVideo = async (
  rawId: string,
  videoUrl?: string,
  userId?: string,
  userEmail?: string,
) => {
  const cleanId = String(rawId || '').trim().replace(/^db-/, '');
  const keys = buildVideoIdentityKeys(cleanId || rawId, videoUrl);
  keys.forEach((k) => {
    deletedVideosStore[k] = true;
    if (videoSongsStore[k]) {
      delete videoSongsStore[k];
    }
    if (videoQualitiesStore[k]) {
      delete videoQualitiesStore[k];
    }
  });
  saveDeletedVideosStore(deletedVideosStore);
  saveVideoSongsStore(videoSongsStore);
  saveVideoQualitiesStore(videoQualitiesStore);
  try {
    const safeDir = path.join(RENDITIONS_DIR, sanitizeRenditionId(cleanId || rawId));
    if (fs.existsSync(safeDir)) {
      fs.rmSync(safeDir, { recursive: true, force: true });
    }
  } catch {}

  let mastiBaseDeleted = false;
  if (cleanId) {
    const queryParts: string[] = [];
    if (userId) queryParts.push(`userId=${encodeURIComponent(userId)}`);
    if (userEmail) queryParts.push(`userEmail=${encodeURIComponent(userEmail)}`);
    const qs = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
    const headers: Record<string, string> = {
      'x-api-key': 'mb_live_rajkali_8789_7b31a6fe89d24643',
      'Content-Type': 'application/json',
    };
    const bodyPayload = JSON.stringify({
      id: cleanId,
      mediaId: cleanId,
      videoId: cleanId,
      ...(userId ? { userId } : {}),
      ...(userEmail ? { userEmail } : {}),
    });

    const targets = [
      `https://masti-basen.lovable.app/api/v1/media/${encodeURIComponent(cleanId)}${qs}`,
      `https://masti-basen.lovable.app/api/videos/${encodeURIComponent(cleanId)}${qs}`,
      `https://masti-basen.lovable.app/api/v1/videos/${encodeURIComponent(cleanId)}${qs}`,
    ];

    const results = await Promise.all(
      targets.map(async (targetUrl) => {
        try {
          const r = await fetch(targetUrl, {
            method: 'DELETE',
            headers,
            body: bodyPayload,
          });
          if (r.ok) return true;
        } catch {}
        return false;
      }),
    );
    mastiBaseDeleted = results.some(Boolean);
  }

  return { cleanId, keys, mastiBaseDeleted };
};

app.post('/api/videos/delete', async (req: Request, res: Response) => {
  try {
    const { videoId, mediaId, id, videoUrl, userId, userEmail } = req.body || {};
    const targetId = String(videoId || mediaId || id || '').trim();
    if (!targetId && !videoUrl) {
      return res.status(400).json({ success: false, error: 'Missing videoId' });
    }
    const result = await handleServerDeleteVideo(
      targetId,
      videoUrl ? String(videoUrl) : undefined,
      userId ? String(userId) : undefined,
      userEmail ? String(userEmail) : undefined,
    );
    try {
      broadcastWsToAll({
        type: 'video:deleted',
        videoId: result.cleanId || targetId,
        keys: result.keys || [],
      });
    } catch {}
    return res.json({
      success: true,
      ...result,
      deletedIds: deletedVideosStore,
    });
  } catch (err: any) {
    console.error('[Server] Video delete error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Delete failed' });
  }
});

app.delete('/api/videos/:id', async (req: Request, res: Response) => {
  try {
    const targetId = String(req.params.id || '').trim();
    const videoUrl = req.query.videoUrl ? String(req.query.videoUrl) : undefined;
    const userId = req.query.userId ? String(req.query.userId) : undefined;
    const userEmail = req.query.userEmail ? String(req.query.userEmail) : undefined;
    const result = await handleServerDeleteVideo(targetId, videoUrl, userId, userEmail);
    try {
      broadcastWsToAll({
        type: 'video:deleted',
        videoId: result.cleanId || targetId,
        keys: result.keys || [],
      });
    } catch {}
    return res.json({
      success: true,
      ...result,
      deletedIds: deletedVideosStore,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Delete failed' });
  }
});

app.get('/api/videos/song-metadata', (_req: Request, res: Response) => {
  return res.json({ success: true, metadata: videoSongsStore });
});

app.post('/api/videos/song-metadata', (req: Request, res: Response) => {
  try {
    const { videoId, videoUrl, song, musicVol, originalSoundVol } = req.body || {};
    if (!song || typeof song !== 'object') {
      return res.status(400).json({ success: false, error: 'Missing song payload' });
    }
    const record: StoredVideoSongRecord = {
      song,
      musicVol: typeof musicVol === 'number' ? musicVol : undefined,
      originalSoundVol: typeof originalSoundVol === 'number' ? originalSoundVol : undefined,
      updatedAt: new Date().toISOString(),
    };
    const keys: string[] = [];
    if (videoId) {
      const rawId = String(videoId).trim();
      const cleanId = rawId.replace(/^db-/, '');
      if (rawId) keys.push(rawId);
      if (cleanId) {
        keys.push(cleanId);
        keys.push(`db-${cleanId}`);
      }
    }
    if (videoUrl) {
      const rawUrl = String(videoUrl).trim();
      if (rawUrl) {
        keys.push(rawUrl);
        keys.push(rawUrl.split('?')[0]);
      }
    }
    keys.forEach((k) => {
      videoSongsStore[k] = record;
    });
    saveVideoSongsStore(videoSongsStore);
    return res.json({ success: true, keys });
  } catch (err: any) {
    console.error('[Server] Could not save video song metadata:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed' });
  }
});

app.post(
  '/api/media/mux',
  express.raw({ type: () => true, limit: '150mb' }),
  async (req: Request, res: Response) => {
    const tmpId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpDir = os.tmpdir();
    const mimeHint = String(req.query.mimeType || req.headers['content-type'] || '').toLowerCase();
    const inExt = mimeHint.includes('webm') ? '.webm' : mimeHint.includes('quicktime') ? '.mov' : '.mp4';
    const inVideoPath = path.join(tmpDir, `masti_in_${tmpId}${inExt}`);
    const inAudioPath = path.join(tmpDir, `masti_aud_${tmpId}.audio`);
    const outVideoPath = path.join(tmpDir, `masti_out_${tmpId}.mp4`);

    const cleanup = () => {
      [inVideoPath, inAudioPath, outVideoPath].forEach((p) => {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {}
      });
    };

    try {
      let videoBuf: Buffer;
      if (Buffer.isBuffer(req.body)) {
        videoBuf = req.body;
      } else if (req.body instanceof Uint8Array || req.body instanceof ArrayBuffer) {
        videoBuf = Buffer.from(req.body as any);
      } else if (typeof req.body === 'string') {
        videoBuf = Buffer.from(req.body, 'binary');
      } else {
        videoBuf = Buffer.alloc(0);
      }
      if (!videoBuf || videoBuf.length < 100) {
        return res.status(400).json({ success: false, error: 'Empty video body' });
      }
      fs.writeFileSync(inVideoPath, videoBuf);

      const audioUrl = String(req.query.audioUrl || '').trim();
      const trimStart = Math.max(0, Number(req.query.trimStart || 0) || 0);
      const rawTrimEnd = req.query.trimEnd !== undefined ? Number(req.query.trimEnd) : NaN;
      const trimEnd = Number.isFinite(rawTrimEnd) && rawTrimEnd > trimStart ? rawTrimEnd : null;
      const musicVol = Math.max(0, Math.min(100, req.query.musicVol !== undefined ? Number(req.query.musicVol) : 100)) / 100;
      const originalSoundVol = Math.max(0, Math.min(100, req.query.originalSoundVol !== undefined ? Number(req.query.originalSoundVol) : 0)) / 100;

      let segments: Array<{ start: number; end: number }> = [];
      if (req.query.segments) {
        try {
          const parsedSegs = JSON.parse(String(req.query.segments));
          if (Array.isArray(parsedSegs)) {
            segments = parsedSegs
              .filter((s: any) => Number.isFinite(Number(s?.start)) && Number.isFinite(Number(s?.end)) && Number(s.end) > Number(s.start))
              .map((s: any) => ({ start: Math.max(0, Number(s.start)), end: Math.min(1, Number(s.end)) }));
          }
        } catch {}
      }

      // Probe input video streams and duration
      let videoCodec = '';
      let videoPixFmt = '';
      let videoProfile = '';
      let videoWidth = 0;
      let videoHeight = 0;
      let videoStartTime = 0;
      let hasVideoAudio = false;
      let rawDuration = 0;
      try {
        const { stdout } = await execFileAsync('ffprobe', [
          '-v', 'quiet',
          '-print_format', 'json',
          '-show_format',
          '-show_streams',
          inVideoPath,
        ]);
        const probe = JSON.parse(stdout || '{}');
        const streams = Array.isArray(probe.streams) ? probe.streams : [];
        const vStream = streams.find((s: any) => s.codec_type === 'video');
        const aStream = streams.find((s: any) => s.codec_type === 'audio');
        videoCodec = String(vStream?.codec_name || '').toLowerCase();
        videoPixFmt = String(vStream?.pix_fmt || '').toLowerCase();
        videoProfile = String(vStream?.profile || '').toLowerCase();
        videoWidth = Number(vStream?.width || 0) || 0;
        videoHeight = Number(vStream?.height || 0) || 0;
        videoStartTime = Number(vStream?.start_time ?? probe?.format?.start_time ?? 0) || 0;
        hasVideoAudio = Boolean(aStream);
        const durCandidates = [
          Number(vStream?.duration),
          Number(probe?.format?.duration),
          Number(aStream?.duration),
        ].filter((n) => Number.isFinite(n) && n > 0.1);
        if (durCandidates.length > 0) {
          rawDuration = durCandidates[0];
        }
      } catch (probeErr) {
        console.warn('[Mux] ffprobe failed:', probeErr);
      }

      let hasAudioFile = false;
      let songAudioDuration = 0;
      if (audioUrl && /^https?:\/\//i.test(audioUrl)) {
        try {
          const audRes = await fetch(audioUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
          if (audRes.ok) {
            const audArr = Buffer.from(await audRes.arrayBuffer());
            if (audArr.length > 100) {
              fs.writeFileSync(inAudioPath, audArr);
              try {
                const { stdout: audProbeRaw } = await execFileAsync('ffprobe', [
                  '-v', 'quiet',
                  '-print_format', 'json',
                  '-show_format',
                  '-show_streams',
                  inAudioPath,
                ]);
                const audProbe = JSON.parse(audProbeRaw || '{}');
                const audStreams = Array.isArray(audProbe.streams) ? audProbe.streams : [];
                const audStream = audStreams.find((s: any) => s.codec_type === 'audio');
                if (audStream) {
                  hasAudioFile = true;
                  const d = Number(audStream?.duration || audProbe?.format?.duration || 0);
                  if (Number.isFinite(d) && d > 0.1) songAudioDuration = d;
                }
              } catch {
                hasAudioFile = true;
              }
            }
          }
        } catch (audErr) {
          console.warn('[Mux] Could not download song audioUrl:', audErr);
        }
      }

      const safeTrimStart =
        songAudioDuration > 0.5 && trimStart >= songAudioDuration - 0.3
          ? (songAudioDuration > 1 ? trimStart % Math.max(1, songAudioDuration - 0.5) : 0)
          : trimStart;
      const safeTrimEnd =
        trimEnd !== null && trimEnd > safeTrimStart
          ? (songAudioDuration > 0.5 ? Math.min(trimEnd, songAudioDuration) : trimEnd)
          : null;

      const hasSegmentEdits =
        rawDuration > 0.2 &&
        segments.length > 0 &&
        (segments.length > 1 || segments[0].start > 0.005 || segments[0].end < 0.995);

      const segmentTotalDuration = hasSegmentEdits
        ? segments.reduce((sum, s) => sum + Math.max(0, (s.end - s.start) * rawDuration), 0)
        : rawDuration;

      // Only stream-copy H.264 when it is guaranteed 8-bit yuv420p browser-safe H.264 with clean timestamps and even dimensions.
      const isBrowserSafeH264 =
        videoCodec === 'h264' &&
        videoPixFmt === 'yuv420p' &&
        !/10|4:2:2|4:4:4/.test(videoProfile) &&
        Math.abs(videoStartTime) <= 0.15 &&
        videoWidth > 0 &&
        videoHeight > 0 &&
        videoWidth % 2 === 0 &&
        videoHeight % 2 === 0;
      const canCopyVideo = !hasSegmentEdits && isBrowserSafeH264;

      const ffArgs: string[] = [
        '-y',
        '-fflags', '+genpts',
        '-i', inVideoPath,
      ];
      if (hasAudioFile) {
        if (safeTrimStart > 0) {
          ffArgs.push('-ss', safeTrimStart.toFixed(3));
        }
        ffArgs.push('-i', inAudioPath);
      }

      const filters: string[] = [];
      let vMap = '0:v:0';
      let aMap = '';

      if (hasSegmentEdits) {
        const vParts: string[] = [];
        const aParts: string[] = [];
        segments.forEach((seg, idx) => {
          const st = (seg.start * rawDuration).toFixed(3);
          const en = (seg.end * rawDuration).toFixed(3);
          filters.push(`[0:v:0]trim=start=${st}:end=${en},setpts=PTS-STARTPTS[vseg${idx}]`);
          vParts.push(`[vseg${idx}]`);
          if (hasVideoAudio && originalSoundVol > 0.01) {
            filters.push(`[0:a:0]atrim=start=${st}:end=${en},asetpts=PTS-STARTPTS[aseg${idx}]`);
            aParts.push(`[aseg${idx}]`);
          }
        });
        filters.push(
          `${vParts.join('')}concat=n=${vParts.length}:v=1:a=0,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[vout]`,
        );
        vMap = '[vout]';
        if (aParts.length > 0) {
          filters.push(`${aParts.join('')}concat=n=${aParts.length}:v=0:a=1[aorig_raw]`);
        }
      } else if (!canCopyVideo) {
        // Normalize HDR / 10-bit / HEVC / VP9 / odd-dimension gallery videos to crisp 8-bit yuv420p H.264
        filters.push('[0:v:0]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p,setpts=PTS-STARTPTS[vout]');
        vMap = '[vout]';
      }

      const origAudioLabel = hasSegmentEdits ? '[aorig_raw]' : '[0:a:0]';

      if (hasAudioFile && musicVol > 0.01) {
        const clipFilter =
          safeTrimEnd !== null && safeTrimEnd > safeTrimStart + 0.1
            ? `atrim=start=0:end=${(safeTrimEnd - safeTrimStart).toFixed(3)},asetpts=PTS-STARTPTS,aloop=loop=-1:size=10000000,`
            : `asetpts=PTS-STARTPTS,aloop=loop=-1:size=10000000,`;
        if (hasVideoAudio && originalSoundVol > 0.01 && (!hasSegmentEdits || filters.some((f) => f.includes('[aorig_raw]')))) {
          filters.push(`${origAudioLabel}volume=${originalSoundVol.toFixed(3)}[aorig_vol]`);
          filters.push(`[1:a:0]${clipFilter}volume=${musicVol.toFixed(3)}[amusic_vol]`);
          filters.push(`[aorig_vol][amusic_vol]amix=inputs=2:duration=first:dropout_transition=0[aout]`);
          aMap = '[aout]';
        } else {
          filters.push(`[1:a:0]${clipFilter}volume=${musicVol.toFixed(3)}[aout]`);
          aMap = '[aout]';
        }
      } else if (hasVideoAudio && originalSoundVol > 0.01) {
        if (Math.abs(originalSoundVol - 1) > 0.02 || hasSegmentEdits) {
          filters.push(`${origAudioLabel}volume=${originalSoundVol.toFixed(3)}[aout]`);
          aMap = '[aout]';
        } else {
          aMap = '0:a:0';
        }
      }

      if (filters.length > 0) {
        ffArgs.push('-filter_complex', filters.join(';'));
      }

      ffArgs.push('-map', vMap);
      if (aMap) {
        ffArgs.push('-map', aMap);
        ffArgs.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '44100');
      } else {
        ffArgs.push('-an');
      }

      // Strip data/chapter streams (e.g., Saavn MP4 bin_data chapter track) so container duration matches video duration
      ffArgs.push('-dn', '-sn', '-map_chapters', '-1');

      if (canCopyVideo) {
        ffArgs.push('-c:v', 'copy');
      } else {
        ffArgs.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p');
      }

      if (hasAudioFile && aMap) {
        ffArgs.push('-shortest');
        if (segmentTotalDuration > 0.2) {
          ffArgs.push('-t', segmentTotalDuration.toFixed(3));
        }
      }
      ffArgs.push('-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', outVideoPath);

      await execFileAsync('ffmpeg', ffArgs, { maxBuffer: 25 * 1024 * 1024 });

      let outDuration = segmentTotalDuration || rawDuration;
      let hasValidOutputVideo = false;
      try {
        const { stdout: outProbeRaw } = await execFileAsync('ffprobe', [
          '-v', 'quiet',
          '-print_format', 'json',
          '-show_format',
          '-show_streams',
          outVideoPath,
        ]);
        const outProbe = JSON.parse(outProbeRaw || '{}');
        const outStreams = Array.isArray(outProbe.streams) ? outProbe.streams : [];
        const outVStream = outStreams.find((s: any) => s.codec_type === 'video');
        hasValidOutputVideo = Boolean(
          outVStream &&
            Number(outVStream.width || 0) > 0 &&
            Number(outVStream.height || 0) > 0,
        );
        const d = Number(outVStream?.duration || outProbe?.format?.duration);
        if (Number.isFinite(d) && d > 0.1) outDuration = d;
      } catch {}

      if (!hasValidOutputVideo) {
        throw new Error('Muxed output missing valid video stream');
      }

      const outBuf = fs.readFileSync(outVideoPath);
      const muxJobId = `mux_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const muxCachePath = path.join(tmpDir, `${muxJobId}.mp4`);
      try {
        fs.copyFileSync(outVideoPath, muxCachePath);
        preparedMuxPaths.set(muxJobId, {
          filePath: muxCachePath,
          createdAt: Date.now(),
        });
        setTimeout(() => {
          const entry = preparedMuxPaths.get(muxJobId);
          if (entry && entry.filePath === muxCachePath) {
            preparedMuxPaths.delete(muxJobId);
            try {
              if (fs.existsSync(muxCachePath)) fs.unlinkSync(muxCachePath);
            } catch {}
          }
        }, 5 * 60 * 1000);
      } catch {}

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('X-Audio-Muxed', hasAudioFile && musicVol > 0.01 && Boolean(aMap) ? '1' : '0');
      res.setHeader('X-Mux-Job-Id', muxJobId);
      if (outDuration > 0) {
        res.setHeader('X-Video-Duration', String(Number(outDuration.toFixed(2))));
      }
      return res.status(200).send(outBuf);
    } catch (err: any) {
      console.error('[Mux] FFmpeg mux error:', err?.stderr || err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || 'Mux failed' });
    } finally {
      cleanup();
    }
  },
);

app.get('/api/videos/qualities', (_req: Request, res: Response) => {
  return res.json({ success: true, qualities: videoQualitiesStore });
});

app.get('/api/media/rendition/:videoId/:qualityFile', (req: Request, res: Response) => {
  const rawVideoId = String(req.params.videoId || '').trim();
  const cleanId = rawVideoId.replace(/^db-/, '');
  const safeId = sanitizeRenditionId(rawVideoId);
  const rawQuality = String(req.params.qualityFile || '').trim();
  const normalizedQuality = rawQuality.endsWith('.mp4') ? rawQuality : `${rawQuality}.mp4`;
  if (!/^(260p|360p|460p|720p|1080p)\.mp4$/.test(normalizedQuality)) {
    return res.status(400).json({ success: false, error: 'Unsupported quality' });
  }
  const qKey = normalizedQuality.replace(/\.mp4$/, '');
  const filePath = path.join(RENDITIONS_DIR, safeId, normalizedQuality);
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(filePath);
  }
  if (cleanId && !cleanId.startsWith('v_') && !cleanId.startsWith('job_')) {
    return res.redirect(
      302,
      `${MASTI_BASE_URL}/api/v1/media/stream/${encodeURIComponent(cleanId)}?quality=${encodeURIComponent(qKey)}`,
    );
  }
  return res.status(404).json({ success: false, error: 'Rendition not found' });
});

const MASTI_BASE_URL = 'https://masti-basen.lovable.app';
const MASTI_BASE_API_KEY = 'mb_live_rajkali_8789_7b31a6fe89d24643';

interface PreparedTranscodeResult {
  jobId: string;
  outDir: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceDuration: number;
  sizes: Record<string, number>;
}

const preparedMuxPaths = new Map<string, { filePath: string; createdAt: number }>();
const preparedTranscodePromises = new Map<string, Promise<PreparedTranscodeResult>>();
const mastiBaseSyncTasks = new Map<string, Promise<void>>();

const parseFpsRatio = (raw?: string): number => {
  const s = String(raw || '').trim();
  if (!s || s === '0/0') return 0;
  const parts = s.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 && Number.isFinite(num / den) ? num / den : 0;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

const extractBufferFromRequestBody = (body: any): Buffer => {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array || body instanceof ArrayBuffer) return Buffer.from(body as any);
  if (typeof body === 'string') return Buffer.from(body, 'binary');
  return Buffer.alloc(0);
};

const transcodeAll5QualitiesToDir = async (
  inVideoPath: string,
  outDir: string,
  jobId: string,
): Promise<PreparedTranscodeResult> => {
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  let hasVideoAudio = false;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let sourceDuration = 0;
  let sourceFps = 0;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      inVideoPath,
    ]);
    const probe = JSON.parse(stdout || '{}');
    const streams = Array.isArray(probe.streams) ? probe.streams : [];
    const vStream = streams.find((s: any) => s.codec_type === 'video');
    const aStream = streams.find((s: any) => s.codec_type === 'audio');
    hasVideoAudio = Boolean(aStream);
    sourceWidth = Number(vStream?.width || 0) || 0;
    sourceHeight = Number(vStream?.height || 0) || 0;
    sourceFps = parseFpsRatio(vStream?.avg_frame_rate) || parseFpsRatio(vStream?.r_frame_rate);
    const dur = Number(probe?.format?.duration || vStream?.duration || 0);
    if (Number.isFinite(dur) && dur > 0.1) sourceDuration = Number(dur.toFixed(3));
  } catch (probeErr) {
    console.warn('[Transcode] ffprobe failed:', probeErr);
  }

  // Cap abnormally high/VFR timestamps (e.g. MediaRecorder WebM 1000fps timebase) to 30fps
  // so FFmpeg does not duplicate thousands of frames and finishes in a couple seconds.
  const needsFpsNormalize =
    inVideoPath.toLowerCase().endsWith('.webm') || sourceFps <= 0 || sourceFps > 60;
  const inputHeadFilter = needsFpsNormalize ? '[0:v]fps=30[vin];[vin]' : '[0:v]';
  const splitLabels = MASTI_QUALITY_PRESETS.map((p) => `[v${p.key}raw]`).join('');
  const splitFilter =
    `${inputHeadFilter}format=yuv420p,split=${MASTI_QUALITY_PRESETS.length}${splitLabels};` +
    MASTI_QUALITY_PRESETS.map(
      (p) =>
        `[v${p.key}raw]scale='if(gt(iw,ih),-2,${p.size})':'if(gt(iw,ih),${p.size},-2)':flags=fast_bilinear,scale=trunc(iw/2)*2:trunc(ih/2)*2[v${p.key}]`,
    ).join(';');

  const ffArgs: string[] = [
    '-y',
    '-threads', '0',
    '-i', inVideoPath,
    '-filter_complex', splitFilter,
  ];

  for (const preset of MASTI_QUALITY_PRESETS) {
    const outPath = path.join(outDir, `${preset.key}.mp4`);
    ffArgs.push(
      '-map', `[v${preset.key}]`,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-crf', preset.crf,
      '-maxrate', preset.maxrate,
      '-bufsize', preset.bufsize,
      '-g', '48',
      '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p',
    );
    if (hasVideoAudio) {
      ffArgs.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', preset.audioBitrate, '-ac', '2', '-ar', '44100');
    } else {
      ffArgs.push('-an');
    }
    ffArgs.push('-dn', '-sn', '-map_chapters', '-1', '-movflags', '+faststart', outPath);
  }

  await execFileAsync('ffmpeg', ffArgs, { maxBuffer: 25 * 1024 * 1024 });

  const sizes: Record<string, number> = {};
  for (const preset of MASTI_QUALITY_PRESETS) {
    const outPath = path.join(outDir, `${preset.key}.mp4`);
    if (fs.existsSync(outPath)) {
      sizes[preset.key] = fs.statSync(outPath).size;
    }
  }

  return {
    jobId,
    outDir,
    sourceWidth,
    sourceHeight,
    sourceDuration,
    sizes,
  };
};

interface MastiBaseSyncAuthContext {
  userEmail?: string;
  firebaseUid?: string;
  mastiBaseUserId?: string;
  authToken?: string;
}

const syncQualitiesToMastiBaseInBackground = (
  cleanId: string,
  safeId: string,
  rawVideoId: string,
  originalUrl: string,
  outDir: string,
  sourceWidth: number,
  sourceHeight: number,
  sourceDuration: number,
  preferredQuality?: string,
  authContext?: MastiBaseSyncAuthContext,
) => {
  if (!cleanId || cleanId.startsWith('v_') || cleanId.startsWith('job_')) return;
  if (mastiBaseSyncTasks.has(cleanId)) return;

  const task = (async () => {
    const mastiSavedSet = new Set<string>();
    let mastiBaseQualityFiles: Record<string, string> | null = null;
    let cachedBearerToken = String(authContext?.authToken || '').trim();

    const resolveMastiBaseBearerToken = async (forceRefresh = false): Promise<string> => {
      if (!forceRefresh && cachedBearerToken) return cachedBearerToken;

      let email = String(authContext?.userEmail || '').trim();
      let firebaseUid = String(authContext?.firebaseUid || '').trim();
      let mastiBaseUserId = String(authContext?.mastiBaseUserId || '').trim();

      if (forceRefresh || !email || !mastiBaseUserId) {
        try {
          const mediaRes = await fetch(
            `${MASTI_BASE_URL}/api/v1/media/${encodeURIComponent(cleanId)}`,
            {
              headers: { 'x-api-key': MASTI_BASE_API_KEY },
            },
          );
          if (mediaRes.ok) {
            const mediaJson = await mediaRes.json().catch(() => null);
            const mediaData = mediaJson?.data || mediaJson?.media || mediaJson;
            if (mediaData && typeof mediaData === 'object') {
              if ((forceRefresh || !email) && typeof mediaData.userEmail === 'string' && mediaData.userEmail.trim()) {
                email = mediaData.userEmail.trim();
              }
              if ((forceRefresh || !firebaseUid) && typeof mediaData.firebaseUid === 'string' && mediaData.firebaseUid.trim()) {
                firebaseUid = mediaData.firebaseUid.trim();
              }
              if ((forceRefresh || !mastiBaseUserId) && typeof mediaData.userId === 'string' && mediaData.userId.trim()) {
                mastiBaseUserId = mediaData.userId.trim();
              }
            }
          }
        } catch {}
      }

      if (!email && !firebaseUid && !mastiBaseUserId) return '';

      try {
        const loginRes = await fetch(`${MASTI_BASE_URL}/api/auth/firebase-login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': MASTI_BASE_API_KEY,
          },
          body: JSON.stringify({
            ...(email ? { email } : {}),
            firebaseUid: firebaseUid || mastiBaseUserId || email,
            ...(mastiBaseUserId ? { mastiBaseUserId } : {}),
          }),
        });
        const loginJson = await loginRes.json().catch(() => null);
        const token = typeof loginJson?.token === 'string' ? loginJson.token.trim() : '';
        if (token) {
          cachedBearerToken = token;
          return token;
        }
      } catch (authErr) {
        console.warn('[Transcode->MastiBase] Owner token fetch warning:', authErr);
      }

      return '';
    };

    // Pre-resolve owner Bearer token before uploading qualities
    await resolveMastiBaseBearerToken(false);

    // Upload the user's selected quality FIRST, then the rest sequentially
    // (sequential upload avoids read-modify-write races on MastiBase qualityFiles).
    const orderedPresets = [...MASTI_QUALITY_PRESETS].sort((a, b) => {
      if (a.key === preferredQuality) return -1;
      if (b.key === preferredQuality) return 1;
      return 0;
    });

    const uploadSingleQualityToMastiBase = async (presetKey: string): Promise<boolean> => {
      const outPath = path.join(outDir, `${presetKey}.mp4`);
      if (!fs.existsSync(outPath)) return false;
      try {
        const buf = fs.readFileSync(outPath);

        const attemptUpload = async (bearerToken: string) => {
          const qForm = new FormData();
          qForm.append(
            'file',
            new Blob([buf], { type: 'video/mp4' }),
            `${cleanId}_${presetKey}.mp4`,
          );
          const headers: Record<string, string> = { 'x-api-key': MASTI_BASE_API_KEY };
          if (bearerToken) {
            headers['Authorization'] = `Bearer ${bearerToken}`;
          }
          return fetch(
            `${MASTI_BASE_URL}/api/v1/media/${encodeURIComponent(cleanId)}/quality/${encodeURIComponent(presetKey)}`,
            {
              method: 'POST',
              headers,
              body: qForm,
            },
          );
        };

        let token = await resolveMastiBaseBearerToken(false);
        let qRes = await attemptUpload(token);
        if ((qRes.status === 401 || qRes.status === 403) && cachedBearerToken !== undefined) {
          token = await resolveMastiBaseBearerToken(true);
          if (token) {
            qRes = await attemptUpload(token);
          }
        }

        const qJson = await qRes.json().catch(() => null);
        if (qRes.ok && qJson?.success !== false) {
          mastiSavedSet.add(presetKey);
          return true;
        }
        console.warn(`[Transcode->MastiBase] Quality ${presetKey} upload rejected:`, qRes.status, qJson);
      } catch (qErr) {
        console.warn(`[Transcode->MastiBase] Quality ${presetKey} upload error:`, qErr);
      }
      return false;
    };

    for (const preset of orderedPresets) {
      await uploadSingleQualityToMastiBase(preset.key);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const missing = orderedPresets.filter((p) => !mastiSavedSet.has(p.key));
      if (missing.length === 0) break;
      for (const preset of missing) {
        await uploadSingleQualityToMastiBase(preset.key);
      }
    }

    if (mastiSavedSet.size > 0) {
      const actualShortSide =
        sourceWidth > 0 && sourceHeight > 0 ? Math.min(sourceWidth, sourceHeight) : 1080;
      const bearerToken = await resolveMastiBaseBearerToken(false);
      try {
        const statusRes = await fetch(
          `${MASTI_BASE_URL}/api/v1/media/${encodeURIComponent(cleanId)}/quality-status`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': MASTI_BASE_API_KEY,
              ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
            },
            body: JSON.stringify({
              status: 'ready',
              sourceShortSide: Math.max(1080, actualShortSide),
            }),
          },
        );
        const statusJson = await statusRes.json().catch(() => null);
        if (statusJson?.data?.qualityFiles && typeof statusJson.data.qualityFiles === 'object') {
          mastiBaseQualityFiles = statusJson.data.qualityFiles;
        }
      } catch (statusErr) {
        console.warn('[Transcode->MastiBase] quality-status update error:', statusErr);
      }

      if (sourceWidth > 0 && sourceHeight > 0) {
        try {
          await fetch(`${MASTI_BASE_URL}/api/v1/media/${encodeURIComponent(cleanId)}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': MASTI_BASE_API_KEY,
              ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
            },
            body: JSON.stringify({
              width: sourceWidth,
              height: sourceHeight,
              ...(sourceDuration > 0 ? { duration: sourceDuration } : {}),
            }),
          });
        } catch {}
      }

      const updatedQualityUrls: Record<string, string> = {};
      const updatedQualities: StoredVideoQualityItem[] = [];
      for (const preset of MASTI_QUALITY_PRESETS) {
        const outPath = path.join(outDir, `${preset.key}.mp4`);
        const existsLocally = fs.existsSync(outPath);
        const statSize = existsLocally ? fs.statSync(outPath).size : undefined;
        const isInMastiBase =
          mastiSavedSet.has(preset.key) &&
          (!mastiBaseQualityFiles || Boolean(mastiBaseQualityFiles[preset.key]));
        const streamUrl = isInMastiBase
          ? `${MASTI_BASE_URL}/api/v1/media/stream/${encodeURIComponent(cleanId)}?quality=${preset.key}`
          : `/api/media/rendition/${encodeURIComponent(safeId)}/${preset.key}.mp4`;
        updatedQualityUrls[preset.key] = streamUrl;
        updatedQualities.push({
          id: preset.key,
          quality: preset.key,
          label: preset.key,
          url: streamUrl,
          ...(statSize ? { bytes: statSize } : {}),
        });
      }
      updatedQualityUrls.auto = `${MASTI_BASE_URL}/api/v1/media/stream/${encodeURIComponent(cleanId)}?quality=auto`;

      const updatedRecord: StoredVideoQualityRecord = {
        videoId: cleanId,
        originalUrl: originalUrl || undefined,
        qualityUrls: updatedQualityUrls,
        qualities: updatedQualities,
        updatedAt: new Date().toISOString(),
      };
      const keys = buildVideoIdentityKeys(rawVideoId, originalUrl);
      keys.forEach((k) => {
        videoQualitiesStore[k] = updatedRecord;
      });
      videoQualitiesStore[safeId] = updatedRecord;
      saveVideoQualitiesStore(videoQualitiesStore);
    }
  })().finally(() => {
    mastiBaseSyncTasks.delete(cleanId);
  });

  mastiBaseSyncTasks.set(cleanId, task);
};

const finalizeQualitiesAndRespond = (
  res: Response,
  rawVideoId: string,
  originalUrl: string,
  prepared: PreparedTranscodeResult,
  preferredQuality?: string,
  authContext?: MastiBaseSyncAuthContext,
) => {
  const cleanId = rawVideoId.replace(/^db-/, '') || `v_${Date.now()}`;
  const safeId = sanitizeRenditionId(cleanId);
  const targetDir = path.join(RENDITIONS_DIR, safeId);

  if (path.resolve(prepared.outDir) !== path.resolve(targetDir)) {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    for (const preset of MASTI_QUALITY_PRESETS) {
      const srcFile = path.join(prepared.outDir, `${preset.key}.mp4`);
      const dstFile = path.join(targetDir, `${preset.key}.mp4`);
      if (fs.existsSync(srcFile)) {
        try {
          if (fs.existsSync(dstFile)) fs.unlinkSync(dstFile);
          fs.renameSync(srcFile, dstFile);
        } catch {
          fs.copyFileSync(srcFile, dstFile);
        }
      }
    }
    try {
      fs.rmSync(prepared.outDir, { recursive: true, force: true });
    } catch {}
  }

  const qualityUrls: Record<string, string> = {};
  const qualities: StoredVideoQualityItem[] = [];
  for (const preset of MASTI_QUALITY_PRESETS) {
    const outPath = path.join(targetDir, `${preset.key}.mp4`);
    if (fs.existsSync(outPath)) {
      const stat = fs.statSync(outPath);
      const localStreamUrl = `/api/media/rendition/${encodeURIComponent(safeId)}/${preset.key}.mp4`;
      qualityUrls[preset.key] = localStreamUrl;
      qualities.push({
        id: preset.key,
        quality: preset.key,
        label: preset.key,
        url: localStreamUrl,
        bytes: stat.size,
      });
    }
  }
  qualityUrls.auto = originalUrl || qualityUrls['460p'] || qualityUrls['260p'] || '';

  const record: StoredVideoQualityRecord = {
    videoId: cleanId,
    originalUrl: originalUrl || undefined,
    qualityUrls,
    qualities,
    updatedAt: new Date().toISOString(),
  };

  const keys = buildVideoIdentityKeys(rawVideoId, originalUrl);
  keys.forEach((k) => {
    videoQualitiesStore[k] = record;
  });
  videoQualitiesStore[safeId] = record;
  saveVideoQualitiesStore(videoQualitiesStore);

  // Immediately upload all 5 qualities to MastiBase in the background so UI responds in <1ms
  syncQualitiesToMastiBaseInBackground(
    cleanId,
    safeId,
    rawVideoId,
    originalUrl,
    targetDir,
    prepared.sourceWidth,
    prepared.sourceHeight,
    prepared.sourceDuration,
    preferredQuality,
    authContext,
  );

  return res.status(200).json({
    success: true,
    videoId: cleanId,
    mastiBaseSyncing: Boolean(cleanId && !cleanId.startsWith('v_')),
    qualityUrls,
    qualities,
    renditions: qualities,
  });
};

app.post(
  '/api/media/transcode-prepare',
  express.raw({ type: () => true, limit: '250mb' }),
  async (req: Request, res: Response) => {
    const rawJobId = String(req.query.jobId || `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).trim();
    const safeJobId = sanitizeRenditionId(rawJobId);
    const muxJobId = String(req.query.muxJobId || '').trim();
    const mimeHint = String(req.query.mimeType || req.headers['content-type'] || '').toLowerCase();
    const inExt = mimeHint.includes('webm') ? '.webm' : mimeHint.includes('quicktime') ? '.mov' : '.mp4';
    const outDir = path.join(RENDITIONS_DIR, safeJobId);

    const existingPromise = preparedTranscodePromises.get(safeJobId);
    if (existingPromise) {
      try {
        const result = await existingPromise;
        return res.status(200).json({ success: true, jobId: safeJobId, sizes: result.sizes });
      } catch (err: any) {
        return res.status(500).json({ success: false, error: err?.message || 'Transcode prepare failed' });
      }
    }

    const muxEntry = muxJobId ? preparedMuxPaths.get(muxJobId) : undefined;
    let inVideoPath = muxEntry && fs.existsSync(muxEntry.filePath) ? muxEntry.filePath : '';
    let shouldUnlinkInput = false;

    if (!inVideoPath) {
      const videoBuf = extractBufferFromRequestBody(req.body);
      if (!videoBuf || videoBuf.length < 100) {
        return res.status(400).json({ success: false, error: 'Empty video input' });
      }
      inVideoPath = path.join(os.tmpdir(), `masti_q_prep_${safeJobId}_${Date.now()}${inExt}`);
      fs.writeFileSync(inVideoPath, videoBuf);
      shouldUnlinkInput = true;
    }

    const jobPromise = transcodeAll5QualitiesToDir(inVideoPath, outDir, safeJobId).finally(() => {
      if (shouldUnlinkInput) {
        try {
          if (fs.existsSync(inVideoPath)) fs.unlinkSync(inVideoPath);
        } catch {}
      }
      if (muxJobId && muxEntry) {
        preparedMuxPaths.delete(muxJobId);
        try {
          if (fs.existsSync(muxEntry.filePath)) fs.unlinkSync(muxEntry.filePath);
        } catch {}
      }
    });

    preparedTranscodePromises.set(safeJobId, jobPromise);
    setTimeout(() => {
      if (preparedTranscodePromises.get(safeJobId) === jobPromise) {
        preparedTranscodePromises.delete(safeJobId);
      }
    }, 10 * 60 * 1000);

    try {
      const result = await jobPromise;
      return res.status(200).json({ success: true, jobId: safeJobId, sizes: result.sizes });
    } catch (err: any) {
      preparedTranscodePromises.delete(safeJobId);
      console.error('[Transcode-Prepare] FFmpeg error:', err?.stderr || err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || 'Transcode prepare failed' });
    }
  },
);

app.post('/api/media/bind-qualities', async (req: Request, res: Response) => {
  const rawJobId = String(req.body?.jobId || req.query.jobId || '').trim();
  const safeJobId = sanitizeRenditionId(rawJobId);
  const rawVideoId = String(req.body?.videoId || req.query.videoId || `v_${Date.now()}`).trim();
  const originalUrl = String(req.body?.videoUrl || req.query.videoUrl || '').trim();
  const preferredQuality = String(req.body?.preferredQuality || req.query.preferredQuality || '').trim();
  const authContext: MastiBaseSyncAuthContext = {
    userEmail: String(req.body?.userEmail || req.query.userEmail || '').trim(),
    firebaseUid: String(req.body?.firebaseUid || req.query.firebaseUid || '').trim(),
    mastiBaseUserId: String(req.body?.mastiBaseUserId || req.query.mastiBaseUserId || '').trim(),
    authToken: String(req.body?.authToken || req.query.authToken || '').trim(),
  };

  const jobPromise = preparedTranscodePromises.get(safeJobId);
  if (!jobPromise) {
    return res.status(404).json({ success: false, error: 'Prepared transcode job not found' });
  }
  try {
    const prepared = await jobPromise;
    preparedTranscodePromises.delete(safeJobId);
    return finalizeQualitiesAndRespond(res, rawVideoId, originalUrl, prepared, preferredQuality, authContext);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Bind qualities failed' });
  }
});

app.post(
  '/api/media/transcode-qualities',
  express.raw({ type: () => true, limit: '250mb' }),
  async (req: Request, res: Response) => {
    const rawVideoId = String(req.query.videoId || `v_${Date.now()}`).trim();
    const cleanId = rawVideoId.replace(/^db-/, '') || `v_${Date.now()}`;
    const safeId = sanitizeRenditionId(cleanId);
    const originalUrl = String(req.query.videoUrl || '').trim();
    const preferredQuality = String(req.query.preferredQuality || '').trim();
    const authContext: MastiBaseSyncAuthContext = {
      userEmail: String(req.query.userEmail || '').trim(),
      firebaseUid: String(req.query.firebaseUid || '').trim(),
      mastiBaseUserId: String(req.query.mastiBaseUserId || '').trim(),
      authToken: String(req.query.authToken || '').trim(),
    };
    const muxJobId = String(req.query.muxJobId || '').trim();
    const mimeHint = String(req.query.mimeType || req.headers['content-type'] || '').toLowerCase();
    const inExt = mimeHint.includes('webm') ? '.webm' : mimeHint.includes('quicktime') ? '.mov' : '.mp4';
    const tmpDir = os.tmpdir();
    const inVideoPath = path.join(tmpDir, `masti_q_in_${safeId}_${Date.now()}${inExt}`);
    const outDir = path.join(RENDITIONS_DIR, safeId);
    let shouldUnlinkInput = false;

    const cleanupInput = () => {
      if (!shouldUnlinkInput) return;
      try {
        if (fs.existsSync(inVideoPath)) fs.unlinkSync(inVideoPath);
      } catch {}
    };

    try {
      const muxEntry = muxJobId ? preparedMuxPaths.get(muxJobId) : undefined;
      let inputPathToUse = muxEntry && fs.existsSync(muxEntry.filePath) ? muxEntry.filePath : '';

      if (!inputPathToUse) {
        let videoBuf = extractBufferFromRequestBody(req.body);
        if ((!videoBuf || videoBuf.length < 100) && originalUrl && /^https?:\/\//i.test(originalUrl)) {
          const fetched = await fetch(originalUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
          if (fetched.ok) {
            videoBuf = Buffer.from(await fetched.arrayBuffer());
          }
        }
        if (!videoBuf || videoBuf.length < 100) {
          return res.status(400).json({ success: false, error: 'Empty video input for transcoding' });
        }
        fs.writeFileSync(inVideoPath, videoBuf);
        inputPathToUse = inVideoPath;
        shouldUnlinkInput = true;
      }

      const prepared = await transcodeAll5QualitiesToDir(inputPathToUse, outDir, safeId);
      if (muxJobId && muxEntry) {
        preparedMuxPaths.delete(muxJobId);
        try {
          if (fs.existsSync(muxEntry.filePath)) fs.unlinkSync(muxEntry.filePath);
        } catch {}
      }
      return finalizeQualitiesAndRespond(res, rawVideoId, originalUrl, prepared, preferredQuality, authContext);
    } catch (err: any) {
      console.error('[Transcode] FFmpeg quality transcode error:', err?.stderr || err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || 'Quality transcode failed' });
    } finally {
      cleanupInput();
    }
  },
);

app.get('/api/videos/feed', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  try {
    const page = req.query.page || '1';
    const limit = req.query.limit || '20';
    const rawViewerId = String(req.query.viewerId || '').trim();
    const viewerParam = rawViewerId ? `&viewerId=${encodeURIComponent(rawViewerId)}` : '';
    const reqUserApiKey = String(req.headers['x-user-api-key'] || req.query.viewerApiKey || '').trim();
    const hasUserScopedApiKey = Boolean(
      reqUserApiKey &&
        reqUserApiKey.startsWith('mb_live_') &&
        reqUserApiKey !== 'mb_live_rajkali_8789_7b31a6fe89d24643',
    );
    const upstreamApiKey = reqUserApiKey.startsWith('mb_live_')
      ? reqUserApiKey
      : 'mb_live_rajkali_8789_7b31a6fe89d24643';
    const upstream = await fetch(
      `https://masti-basen.lovable.app/api/videos/feed?page=${page}&limit=${limit}${viewerParam}&_t=${Date.now()}`,
      {
        cache: 'no-store',
        headers: {
          'x-api-key': upstreamApiKey,
          'Content-Type': 'application/json',
        },
      }
    );
    if (!upstream.ok) {
      return res.status(upstream.status).json({ success: false, data: [] });
    }
    const data = await upstream.json();
    const viewerNorm = rawViewerId.toLowerCase();
    const viewerAliasSet = new Set(
      expandRealAliases([rawViewerId]).map(normFollowKey).filter(Boolean),
    );
    if (viewerNorm) viewerAliasSet.add(normFollowKey(viewerNorm));

    const viewerFollowingKeys = new Set<string>();
    if (viewerAliasSet.size > 0) {
      followsStore.forEach((rawRec) => {
        if (isSelfFollowRecord(rawRec) || isGenericAnonymousFollowRecord(rawRec)) return;
        const fAliases = [
          ...(rawRec.followerAliases ?? []),
          rawRec.followerUserId,
          rawRec.followerId,
          rawRec.followerEmail,
          rawRec.followerUid,
        ]
          .map(normFollowKey)
          .filter(Boolean);
        if (!fAliases.some((a) => viewerAliasSet.has(a))) return;
        const tAliases = [
          ...(rawRec.followeeAliases ?? []),
          rawRec.followeeId,
          rawRec.followeeBackendId,
          rawRec.followeeEmail,
        ]
          .map(normFollowKey)
          .filter(Boolean);
        if (isTombstonedFollowPair(fAliases, tAliases)) return;
        tAliases.forEach((a) => viewerFollowingKeys.add(a));
      });
    }

    const listKey = Array.isArray(data?.data) ? 'data' : Array.isArray(data?.videos) ? 'videos' : null;
    if (listKey && Array.isArray(data[listKey])) {
      data[listKey] = data[listKey]
        .filter((item: any) => !isServerVideoDeleted(item))
        .map((item: any) => {
          const idStr = String(item?.id || '').trim();
          const cleanId = idStr.replace(/^db-/, '');
          const itemUrl = String(item?.videoUrl || item?.url || item?.mediaUrl || '').trim();
          const saved =
            videoSongsStore[idStr] ||
            videoSongsStore[cleanId] ||
            videoSongsStore[`db-${cleanId}`] ||
            videoSongsStore[itemUrl] ||
            videoSongsStore[itemUrl.split('?')[0]];
          const savedQualities = findSavedVideoQualityRecord(item);
          const mergedQualityUrls: Record<string, string> = {
            ...(savedQualities?.qualityUrls || {}),
            ...(item?.qualityUrls && typeof item.qualityUrls === 'object' ? item.qualityUrls : {}),
          };
          const byQuality = new Map<string, any>();
          if (Array.isArray(savedQualities?.qualities)) {
            savedQualities.qualities.forEach((q: any) => {
              const qKey = String(q?.quality || q?.id || '').trim();
              if (qKey) byQuality.set(qKey, q);
            });
          }
          if (Array.isArray(item?.qualities)) {
            item.qualities.forEach((q: any) => {
              const qKey = String(q?.quality || q?.id || '').trim();
              if (qKey && q?.url) {
                byQuality.set(qKey, q);
                if (!mergedQualityUrls[qKey]) mergedQualityUrls[qKey] = String(q.url);
              }
            });
          }
          MASTI_QUALITY_PRESETS.forEach((preset) => {
            const url = mergedQualityUrls[preset.key];
            if (url && !byQuality.has(preset.key)) {
              byQuality.set(preset.key, {
                id: preset.key,
                quality: preset.key,
                label: preset.key,
                url,
              });
            }
          });
          const mergedQualitiesList = Array.from(byQuality.values());
          const localSocial =
            videoSocialStore[cleanId] || videoSocialStore[idStr];
          const localCommentsList = commentsStore[cleanId] || commentsStore[idStr] || [];
          const hasUpstreamComments =
            typeof item?.commentsCount === 'number' ||
            typeof item?.comments === 'number' ||
            typeof item?.social?.comments === 'number';
          const upstreamLikes = Number(item?.social?.likes ?? item?.likesCount ?? item?.likes ?? 0) || 0;
          const upstreamSaves = Number(item?.social?.saves ?? item?.savesCount ?? item?.saves ?? 0) || 0;
          const upstreamShares = Number(item?.social?.shares ?? item?.sharesCount ?? item?.shares ?? 0) || 0;
          const localLikedUsers = Array.isArray(localSocial?.likedUsers)
            ? localSocial!.likedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localUnlikedUsers = Array.isArray(localSocial?.unlikedUsers)
            ? localSocial!.unlikedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localSavedUsers = Array.isArray(localSocial?.savedUsers)
            ? localSocial!.savedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localUnsavedUsers = Array.isArray(localSocial?.unsavedUsers)
            ? localSocial!.unsavedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const localSharedUsers = Array.isArray(localSocial?.sharedUsers)
            ? localSocial!.sharedUsers.map((u) => String(u).trim().toLowerCase()).filter(Boolean)
            : [];
          const hasLocalLikeHistory = Boolean(
            localSocial &&
              (localLikedUsers.length > 0 ||
                localUnlikedUsers.length > 0 ||
                Number(localSocial.likes || 0) > 0),
          );
          const hasLocalSaveHistory = Boolean(
            localSocial &&
              (localSavedUsers.length > 0 ||
                localUnsavedUsers.length > 0 ||
                Number(localSocial.saves || 0) > 0),
          );
          const totalCommentsCount = Math.max(
            hasUpstreamComments ? Number(item?.social?.comments ?? item?.commentsCount ?? item?.comments ?? 0) : 0,
            localSocial?.comments || 0,
            localCommentsList.length,
          );
          const totalLikesCount = hasLocalLikeHistory
            ? Math.max(Number(localSocial?.likes || 0), localLikedUsers.length)
            : upstreamLikes;
          const totalSavesCount = hasLocalSaveHistory
            ? Math.max(Number(localSocial?.saves || 0), localSavedUsers.length)
            : upstreamSaves;
          const totalSharesCount = Math.max(
            Number(localSocial?.shares || 0),
            localSharedUsers.length,
            upstreamShares,
          );
          const canTrustUpstreamViewerFlags = Boolean(
            viewerNorm && (hasUserScopedApiKey || isAdminIdentity(viewerNorm)),
          );
          const viewerIsLiked = viewerNorm
            ? localLikedUsers.some((u) => viewerAliasSet.has(normFollowKey(u)) || u === viewerNorm)
              ? true
              : localUnlikedUsers.some((u) => viewerAliasSet.has(normFollowKey(u)) || u === viewerNorm)
                ? false
                : canTrustUpstreamViewerFlags
                  ? Boolean(item?.social?.isLiked || item?.isLiked)
                  : false
            : false;
          const viewerIsSaved = viewerNorm
            ? localSavedUsers.some((u) => viewerAliasSet.has(normFollowKey(u)) || u === viewerNorm)
              ? true
              : localUnsavedUsers.some((u) => viewerAliasSet.has(normFollowKey(u)) || u === viewerNorm)
                ? false
                : canTrustUpstreamViewerFlags
                  ? Boolean(item?.social?.isBookmarked || item?.social?.isSaved || item?.isBookmarked || item?.isSaved)
                  : false
            : false;
          const creatorAliases = [
            item?.userId,
            item?.ownerEmail,
            item?.profile?.id,
            item?.profile?.email,
            item?.profile?.username,
            item?.profile?.userId,
            item?.profile?.name,
          ]
            .map(normFollowKey)
            .filter(Boolean);
          const viewerIsFollowingCreator = viewerNorm
            ? viewerFollowingKeys.size > 0 && creatorAliases.some((a) => viewerFollowingKeys.has(a))
              ? true
              : canTrustUpstreamViewerFlags
                ? Boolean(item?.social?.isFollowingCreator || item?.social?.isFollowing || item?.isFollowingCreator || item?.isFollowing)
                : false
            : false;
          return {
            ...item,
            likes: totalLikesCount,
            likesCount: totalLikesCount,
            isLiked: viewerIsLiked,
            saves: totalSavesCount,
            savesCount: totalSavesCount,
            isSaved: viewerIsSaved,
            isBookmarked: viewerIsSaved,
            shares: totalSharesCount,
            sharesCount: totalSharesCount,
            isFollowing: viewerIsFollowingCreator,
            isFollowingCreator: viewerIsFollowingCreator,
            comments: totalCommentsCount,
            commentsCount: totalCommentsCount,
            social: {
              ...(item?.social || {}),
              likes: totalLikesCount,
              isLiked: viewerIsLiked,
              viewerLikedConfirmed: true,
              saves: totalSavesCount,
              isSaved: viewerIsSaved,
              isBookmarked: viewerIsSaved,
              viewerSavedConfirmed: true,
              shares: totalSharesCount,
              isFollowing: viewerIsFollowingCreator,
              isFollowingCreator: viewerIsFollowingCreator,
              viewerFollowingConfirmed: true,
              comments: totalCommentsCount,
            },
            ...(saved?.song
              ? {
                  song: saved.song,
                  musicCover: saved.song.cover || item.musicCover,
                  musicVol: saved.musicVol ?? item.musicVol,
                  originalSoundVol: saved.originalSoundVol ?? item.originalSoundVol,
                }
              : {}),
            ...(Object.keys(mergedQualityUrls).length > 0 ? { qualityUrls: mergedQualityUrls } : {}),
            ...(mergedQualitiesList.length > 0
              ? { qualities: mergedQualitiesList, renditions: mergedQualitiesList }
              : {}),
          };
        });
    }
    return res.status(200).json(data);
  } catch (err: any) {
    console.error('[Server Proxy] Feed error:', err);
    return res.status(200).json({ success: true, count: 0, data: [] });
  }
});

app.get('/api/videos/download', async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '').trim();
  const rawName = String(req.query.filename || `masti_video_${Date.now()}.mp4`).trim();
  const cleanName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_') || `masti_video_${Date.now()}.mp4`;
  const safeFilename = cleanName.toLowerCase().endsWith('.mp4') ? cleanName : `${cleanName}.mp4`;

  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    return res.status(400).json({ success: false, error: 'Valid http(s) video URL is required.' });
  }

  try {
    const upstream = await fetch(rawUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
      },
      redirect: 'follow',
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({ success: false, error: `Upstream returned ${upstream.status}` });
    }

    const upstreamType = String(upstream.headers.get('content-type') || '').toLowerCase();
    const contentType = upstreamType.startsWith('video/') ? upstreamType : 'video/mp4';
    const contentLength = upstream.headers.get('content-length');

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    if (upstream.body && typeof (Readable as any).fromWeb === 'function') {
      const nodeStream = (Readable as any).fromWeb(upstream.body as any);
      nodeStream.on('error', (streamErr: any) => {
        console.warn('[Server] Video download stream error:', streamErr);
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buffer);
  } catch (err: any) {
    console.error('[Server] Video download proxy error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: err?.message || 'Video download failed' });
    }
    res.end();
  }
});

function decryptSaavnUrl(enc: string | undefined): string | null {
  try {
    if (!enc) return null;
    const key = CryptoJS.enc.Utf8.parse("38346591");
    const decrypted = CryptoJS.DES.decrypt(
      { ciphertext: CryptoJS.enc.Base64.parse(enc) },
      key,
      { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
    );
    const url = decrypted.toString(CryptoJS.enc.Utf8);
    if (!url || !url.startsWith('http')) return null;
    return url.replace('_96.mp4', '_160.mp4');
  } catch (e) {
    return null;
  }
}

app.get('/api/music/search', async (req: Request, res: Response) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ success: true, results: [] });

  try {
    // 1. Search JioSaavn for 100% full songs
    const saavnUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(q)}&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=25&p=1`;
    const saavnPromise = fetch(saavnUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } })
      .then(r => r.json())
      .then(data => {
        const results = (data.results || []).map((r: any) => {
          const enc = r.more_info?.encrypted_media_url;
          const audioUrl = decryptSaavnUrl(enc);
          const durSec = parseInt(r.more_info?.duration || '0', 10);
          return {
            id: 'saavn_' + r.id,
            title: (r.title || '').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&'),
            artist: (r.more_info?.singers || r.subtitle || '').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&'),
            duration: durSec > 0 ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}` : '3:00',
            trackTimeMillis: durSec * 1000,
            cover: (r.image || '').replace('150x150', '350x350').replace('50x50', '350x350'),
            genre: r.language || 'Music',
            audioUrl: audioUrl,
            isFullSong: true,
          };
        }).filter((s: any) => Boolean(s.audioUrl));
        return results;
      })
      .catch((err) => {
        console.warn('[Server] Saavn search error:', err);
        return [];
      });

    // 2. Search iTunes as parallel fallback
    const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=15&country=in`;
    const itunesPromise = fetch(itunesUrl)
      .then(r => r.json())
      .then(data => {
        return (data.results || [])
          .filter((r: any) => r.previewUrl)
          .map((r: any) => ({
            id: 'itunes_' + r.trackId,
            title: r.trackName,
            artist: r.artistName,
            trackTimeMillis: r.trackTimeMillis,
            duration: r.trackTimeMillis
              ? Math.floor(r.trackTimeMillis / 60000) + ':' + String(Math.floor((r.trackTimeMillis % 60000) / 1000)).padStart(2, '0')
              : '—',
            cover: (r.artworkUrl100 || r.artworkUrl60 || '').replace('100x100', '300x300'),
            genre: r.primaryGenreName || 'Music',
            audioUrl: r.previewUrl,
            isItunes: true,
          }));
      })
      .catch((err) => {
        console.warn('[Server] iTunes search error:', err);
        return [];
      });

    const [saavnResults, itunesResults] = await Promise.all([saavnPromise, itunesPromise]);

    // Full songs from JioSaavn come first, followed by non-duplicate iTunes songs
    const combined = [...saavnResults];
    for (const ir of itunesResults) {
      const exists = combined.some(
        s => s.title.toLowerCase() === ir.title.toLowerCase()
      );
      if (!exists) {
        combined.push(ir);
      }
    }

    return res.json({ success: true, results: combined });
  } catch (err: any) {
    console.error('[Music Search] Server Error:', err);
    return res.json({ success: false, results: [] });
  }
});

app.get('/privacy-policy', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policy - Masti Video</title>
  <style>
    body { background:#0a0a0c; color:#f4f4f5; font-family:system-ui,-apple-system,sans-serif; max-width:760px; margin:0 auto; padding:28px 20px 64px; line-height:1.65; }
    h1 { font-size:26px; margin-bottom:6px; color:#fff; }
    h2 { font-size:18px; margin-top:26px; color:#fff; }
    p, li { color:#d4d4d8; font-size:14.5px; }
    .muted { color:#a1a1aa; font-size:13px; margin-bottom:24px; }
    a { color:#38bdf8; }
  </style>
</head>
<body>
  <h1>Privacy Policy</h1>
  <p class="muted">Effective Date: November 2026 &middot; App: Masti Video (com.mastivideo.app2)</p>
  <p>Official Privacy Policy URL: <a href="https://masti-video.lovable.app/privacy-policy" target="_blank" rel="noopener noreferrer">https://masti-video.lovable.app/privacy-policy</a></p>
  <p>Masti Video ("we", "our", "us") respects your privacy and is committed to protecting your personal information. This Privacy Policy explains how we collect, use, store, and delete data when you use the Masti Video mobile application and web service.</p>
  <h2>1. Information We Collect</h2>
  <ul>
    <li><strong>Account Information:</strong> Email address, phone number (for OTP sign-in), Firebase UID, display name, username/handle, bio, social links, and profile photo.</li>
    <li><strong>User-Generated Content:</strong> Short videos, captions, comments, likes, follows, bookmarks, and direct chat messages you create or share.</li>
    <li><strong>Device &amp; Permissions:</strong> Camera and Microphone (only when recording videos or voice/video calls), Photos &amp; Videos library access (when uploading media or saving downloads), and Notification permission (for likes, comments, follows, and messages).</li>
    <li><strong>Advertising:</strong> Google AdMob may collect advertising identifiers and diagnostic signals on Android to serve and measure ads in accordance with Google Play and AdMob policies.</li>
  </ul>
  <h2>2. How We Use Information</h2>
  <p>We use your information strictly to authenticate your account, deliver short-video feeds, enable creator profiles, process support tickets, enforce safety moderation (block/report), and display ads.</p>
  <h2>3. Safety, Reporting &amp; Moderation</h2>
  <p>Users can report objectionable videos, profiles, or messages and block abusive accounts directly inside the app. Blocked accounts are immediately hidden from your feed and chats.</p>
  <h2>4. Account &amp; Data Deletion</h2>
  <p>You can permanently delete your account directly inside the app under <strong>Settings &rarr; Delete Account</strong>. Upon confirmation, your authentication credentials and local session data are removed immediately.</p>
  <h2>5. Contact Us</h2>
  <p>For privacy inquiries or data removal requests, contact our support team inside the app via <strong>Settings &rarr; Help &amp; Support &rarr; Chat with Support</strong>, visit <a href="https://masti-video.lovable.app/privacy-policy" target="_blank" rel="noopener noreferrer">https://masti-video.lovable.app/privacy-policy</a>, or email <strong>rajkalikumar8789@gmail.com</strong>.</p>
</body>
</html>`);
});

app.get('/terms', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Terms of Service - Masti Video</title>
  <style>
    body { background:#0a0a0c; color:#f4f4f5; font-family:system-ui,-apple-system,sans-serif; max-width:760px; margin:0 auto; padding:28px 20px 64px; line-height:1.65; }
    h1 { font-size:26px; margin-bottom:6px; color:#fff; }
    h2 { font-size:18px; margin-top:26px; color:#fff; }
    p, li { color:#d4d4d8; font-size:14.5px; }
    .muted { color:#a1a1aa; font-size:13px; margin-bottom:24px; }
  </style>
</head>
<body>
  <h1>Terms of Service</h1>
  <p class="muted">Effective Date: November 2026 &middot; Masti Video (com.mastivideo.app2)</p>
  <p>By accessing or using Masti Video, you agree to be bound by these Terms of Service.</p>
  <h2>1. Community Guidelines &amp; Acceptable Use</h2>
  <ul>
    <li>We maintain <strong>zero tolerance</strong> for objectionable content, hate speech, harassment, sexually explicit content, child exploitation, violence, spam, or illegal activities.</li>
    <li>You may only upload videos, audio, and images for which you own the rights or have permission to share.</li>
  </ul>
  <h2>2. Reporting &amp; Enforcement</h2>
  <p>Users may report violating videos, profiles, or chats and block other users at any time. Masti Video reserves the right to remove violating content, revoke verification badges, or suspend accounts that breach these terms.</p>
  <h2>3. Account Termination</h2>
  <p>You may delete your account at any time from <strong>Settings &rarr; Delete Account</strong>.</p>
</body>
</html>`);
});

app.get('/manifest.json', (_req: Request, res: Response) => {
  const manifestPath = path.resolve('public/manifest.json');
  if (fs.existsSync(manifestPath)) {
    res.setHeader('Content-Type', 'application/json');
    res.sendFile(manifestPath);
  } else {
    res.status(404).json({ error: 'Manifest not found' });
  }
});

// ── Vite Dev Middleware, WebSocket Server & Prod Static Handling ───────────
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve('dist'));

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, host: '0.0.0.0' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve('dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve('dist/index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/chat' });

  wss.on('connection', (ws: WebSocket) => {
    const unregisterSocket = () => {
      const meta = wsClientMeta.get(ws);
      if (!meta) return;
      meta.aliases.forEach((alias) => {
        wsListeners.get(alias)?.delete(ws);
        if (wsListeners.get(alias)?.size === 0) {
          wsListeners.delete(alias);
        }
      });
      wsClientMeta.delete(ws);
      const stillOnline = meta.aliases.filter((a) => isAliasOnline([a]));
      const wentOffline = meta.aliases.filter((a) => !stillOnline.includes(a));
      if (wentOffline.length > 0) {
        broadcastWsToAll({
          type: 'presence:update',
          aliases: wentOffline,
          isOnline: false,
        });
      }
    };

    ws.on('message', (rawData) => {
      let msg: any = null;
      try {
        msg = JSON.parse(String(rawData || ''));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        try {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        } catch {}
        return;
      }

      if (msg.type === 'auth:identify') {
        unregisterSocket();
        const aliases = expandRealAliases([
          msg.primaryId,
          msg.userId,
          msg.email,
          msg.authUid,
          msg.mastiBaseUserId,
          ...(Array.isArray(msg.aliases) ? msg.aliases : []),
        ]);
        const primaryId = normalizeId(msg.primaryId || aliases[0] || '');
        if (aliases.length === 0) return;

        wsClientMeta.set(ws, {
          primaryId,
          aliases,
          name: msg.name,
          avatar: msg.avatar,
        });
        aliases.forEach((alias) => {
          if (!wsListeners.has(alias)) wsListeners.set(alias, new Set());
          wsListeners.get(alias)!.add(ws);
        });

        upsertDirectoryUser({
          primaryId,
          userId: msg.userId || primaryId,
          name: msg.name || msg.userId || primaryId,
          avatar: msg.avatar || '',
          email: msg.email,
          authUid: msg.authUid,
          mastiBaseUserId: msg.mastiBaseUserId,
          aliases,
          isVerified: msg.isVerified,
        });

        try {
          ws.send(JSON.stringify({
            type: 'presence:snapshot',
            onlineAliases: getAllOnlineAliases(),
          }));
        } catch {}

        broadcastWsToAll({
          type: 'presence:update',
          aliases,
          isOnline: true,
        }, ws);
        return;
      }

      if (msg.type === 'chat:send') {
        const result = processChatMessageSend(msg.payload || msg);
        try {
          ws.send(JSON.stringify({
            type: 'chat:ack',
            ok: result.ok,
            clientId: msg.payload?.clientId || msg.clientId,
            message: result.message,
            error: result.error,
          }));
        } catch {}
        return;
      }

      if (msg.type === 'chat:typing') {
        const senderAliases = expandRealAliases([
          msg.senderId,
          ...(Array.isArray(msg.senderAliases) ? msg.senderAliases : []),
        ]);
        const recipientAliases = expandRealAliases([
          msg.recipientId,
          ...(Array.isArray(msg.recipientAliases) ? msg.recipientAliases : []),
        ]);
        if (recipientAliases.length > 0) {
          broadcastWsToAliases(recipientAliases, {
            type: 'chat:typing',
            conversationId: msg.conversationId,
            senderId: normalizeId(msg.senderId),
            senderAliases,
            isTyping: Boolean(msg.isTyping),
          }, ws);
        }
        return;
      }

      if (msg.type === 'chat:read') {
        const mySet = new Set(expandRealAliases(Array.isArray(msg.readerAliases) ? msg.readerAliases : [msg.readerId]));
        const peerAliases = expandRealAliases(Array.isArray(msg.peerAliases) ? msg.peerAliases : [msg.peerId]);
        const peerSet = new Set(peerAliases);
        let changed = false;
        Object.entries(store.messages).forEach(([cid, list]) => {
          list.forEach((m) => {
            if (m.read) return;
            const sKeys = expandChatAliases([m.senderId, ...(m.senderAliases || [])]);
            const rKeys = expandChatAliases([m.recipientId, ...(m.recipientAliases || [])]);
            const matchConv = Boolean(msg.conversationId && cid === msg.conversationId);
            const matchDir =
              mySet.size > 0 && rKeys.some((k) => mySet.has(k)) &&
              (peerSet.size === 0 || sKeys.some((k) => peerSet.has(k)));
            if ((matchConv && mySet.size > 0 && !sKeys.some((k) => mySet.has(k))) || matchDir) {
              m.read = true;
              changed = true;
            }
          });
        });
        if (changed) {
          saveChatStore(store);
        }
        if (peerAliases.length > 0) {
          broadcastWsToAliases(peerAliases, {
            type: 'chat:read',
            conversationId: msg.conversationId,
            readerAliases: Array.from(mySet),
          });
        }
      }
    });

    ws.on('close', unregisterSocket);
    ws.on('error', unregisterSocket);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[Masti] HTTP + WebSocket Server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
