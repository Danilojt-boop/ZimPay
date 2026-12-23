import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getAuth,
  signInAnonymously,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
  reauthenticateWithCredential,
  EmailAuthProvider
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore, doc, collection, getDoc, getDocs, setDoc, query, orderBy, limit, onSnapshot } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

const PORTEIRO_URL = "https://zinpay-porteiro.macedodanilo043.workers.dev";
const DEFAULT_TENANT_ID = "personal_owner";
let db = null, auth = null, cloudUser = null, unsubUserData = null, unsubPublic = null, unsubBilling = null, cloudReadyPromise = null;

function updateCloudBadge(text, isOnline) {
  const elBadge = document.getElementById('cloudSyncStatus');
  if (!elBadge) return;
  elBadge.textContent = text;
  elBadge.className = isOnline ? 'font-semibold text-emerald-400' : 'font-semibold text-amber-300';
}

const defaultFirebaseConfig = {
  apiKey: "AIzaSyBAZ6p3lhpWNJ3d-2ahBbsuOgJNm6w0v2A",
  authDomain: "zinpay-f45b0.firebaseapp.com",
  projectId: "zinpay-f45b0",
  storageBucket: "zinpay-f45b0.firebasestorage.app",
  messagingSenderId: "483594484710",
  appId: "1:483594484710:web:c9a084068457491342b427"
};

const tenantPublicConfigRef = (t = DEFAULT_TENANT_ID) => doc(db, 'tenants', t, 'publicConfig', 'current');
const tenantBillingControlRef = (t = DEFAULT_TENANT_ID) => doc(db, 'tenants', t, 'control', 'billing');
const tenantProfileRef = (t, p) => doc(db, 'tenants', t || DEFAULT_TENANT_ID, 'profiles', p);
const tenantTxHistoryCol = (t = DEFAULT_TENANT_ID) => collection(db, 'tenants', t || DEFAULT_TENANT_ID, 'txHistory');
const tenantInstHistoryCol = (t = DEFAULT_TENANT_ID) => collection(db, 'tenants', t || DEFAULT_TENANT_ID, 'instHistory');
const tenantTxHistoryDoc = (t, origId) => doc(db, 'tenants', t || DEFAULT_TENANT_ID, 'txHistory', String(origId || '').replace(/^txh_/, ''));
const tenantInstHistoryDoc = (t, docId) => doc(db, 'tenants', t || DEFAULT_TENANT_ID, 'instHistory', docId);

async function initCloudBridge() {
  try {
    const firebaseConfig = (typeof __firebase_config !== 'undefined' && __firebase_config) ? JSON.parse(__firebase_config) : defaultFirebaseConfig;
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) await signInWithCustomToken(auth, __initial_auth_token);
    else await signInAnonymously(auth);
    cloudUser = auth.currentUser;
    if (!cloudUser) { updateCloudBadge('Local (sem sessão nuvem)', false); return; }
    updateCloudBadge('Conectado (Firestore Canônico + Event Billing)', true);

    const pubRef = tenantPublicConfigRef(DEFAULT_TENANT_ID);
    const pubSnap = await getDoc(pubRef).catch(() => null);
    if (pubSnap && pubSnap.exists() && window.__zpApplyCloudPublic) window.__zpApplyCloudPublic(pubSnap.data());
    if (unsubPublic) unsubPublic();
    unsubPublic = onSnapshot(pubRef, (snap) => { if (snap.exists() && window.__zpApplyCloudPublic) window.__zpApplyCloudPublic(snap.data()); }, () => {});

    let billingSeq = 0;
    const billRef = tenantBillingControlRef(DEFAULT_TENANT_ID);
    if (unsubBilling) unsubBilling();
    unsubBilling = onSnapshot(billRef, { includeMetadataChanges: true }, (snap) => {
      if (!snap.exists()) return;
      const seq = ++billingSeq;
      const data = snap.data() || {};
      const meta = { seq, fromCache: !!snap.metadata?.fromCache, hasPendingWrites: !!snap.metadata?.hasPendingWrites, source: snap.metadata?.fromCache ? 'snapshot_cache' : 'snapshot' };
      if (window.__zpOnSnapshotBilling) window.__zpOnSnapshotBilling(DEFAULT_TENANT_ID, data, meta);
      else if (window.__zpApplyCanonicalBilling) window.__zpApplyCanonicalBilling(DEFAULT_TENANT_ID, data);
    }, () => {});

    if (window.__zpFetchEntitlement) window.__zpFetchEntitlement(DEFAULT_TENANT_ID).catch(() => {});
  } catch (err) { updateCloudBadge('Local (offline)', false); }
}

cloudReadyPromise = initCloudBridge();
window.__zpCloudWaitReady = () => cloudReadyPromise || Promise.resolve();

window.__zpAdminLoginFirebase = async function (email, password) {
  await window.__zpCloudWaitReady();
  if (!auth) throw new Error("Firebase Auth não inicializado.");
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const idToken = await cred.user.getIdToken(true);
  const res = await fetch(PORTEIRO_URL, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${idToken}` }, body: JSON.stringify({ action: "admin_verify" }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.isAdmin === false) {
    await firebaseSignOut(auth).catch(() => {});
    await signInAnonymously(auth).catch(() => {});
    throw new Error(data.error || "Conta sem permissão de administrador.");
  }
  cloudUser = auth.currentUser;
  return { uid: cred.user.uid, email: cred.user.email || email };
};

window.__zpAdminLogoutFirebase = async function () {
  if (!auth) return;
  await firebaseSignOut(auth).catch(() => {});
  await signInAnonymously(auth).catch(() => {});
  cloudUser = auth.currentUser;
};

async function reauthWithEmailPassword(currentPassword) {
  const user = auth?.currentUser;
  if (!user || !user.email) return false;
  const cred = EmailAuthProvider.credential(user.email, String(currentPassword || ''));
  await reauthenticateWithCredential(user, cred);
  return true;
}

window.__zpRequestPasswordReset = async function (email) {
  await window.__zpCloudWaitReady();
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw new Error('Informe um e-mail válido.');
  if (auth) {
    await sendPasswordResetEmail(auth, normalized);
  }
  if (auth?.currentUser) {
    await window.chamarPorteiro({
      action: 'auth_recovery_audit',
      tenantId: DEFAULT_TENANT_ID,
      event: 'auth.password_reset_requested',
      target: normalized,
      revokeSensitiveSessions: true
    }).catch(() => {});
  }
  return true;
};

window.__zpStartEmailChange = async function (currentPassword, newEmail) {
  await window.__zpCloudWaitReady();
  const cleanEmail = String(newEmail || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('Informe um novo e-mail válido.');
  const user = auth?.currentUser;
  let oldEmail = user?.email || '';
  let providerConfirmed = false;
  if (user && user.email) {
    await reauthWithEmailPassword(currentPassword);
    oldEmail = user.email;
    await verifyBeforeUpdateEmail(user, cleanEmail);
    providerConfirmed = true;
  }
  if (auth?.currentUser) {
    await window.chamarPorteiro({
      action: 'auth_email_change_started',
      tenantId: DEFAULT_TENANT_ID,
      oldEmail,
      newEmail: cleanEmail,
      notifyOldEmail: true,
      revokeSensitiveSessions: true
    }).catch(() => {});
  }
  return { providerConfirmed, oldEmail, newEmail: cleanEmail };
};

window.__zpFinalizeEmailProfileSync = async function (profileId, confirmedEmail) {
  await window.__zpCloudWaitReady();
  const cleanEmail = String(confirmedEmail || '').trim().toLowerCase();
  if (!db || !auth?.currentUser || !profileId || !cleanEmail) return false;
  await setDoc(tenantProfileRef(DEFAULT_TENANT_ID, profileId), {
    email: cleanEmail,
    emailVerifiedAt: Date.now(),
    updatedAt: Date.now()
  }, { merge: true });
  if (window.chamarPorteiro) {
    await window.chamarPorteiro({
      action: 'auth_recovery_audit',
      tenantId: DEFAULT_TENANT_ID,
      event: 'auth.email_changed',
      target: profileId,
      after: { email: cleanEmail }
    }).catch(() => {});
  }
  return true;
};

window.__zpRequestPhoneChangeOtp = async function (currentPassword, newPhoneE164) {
  await window.__zpCloudWaitReady();
  if (auth?.currentUser?.email && currentPassword) {
    await reauthWithEmailPassword(currentPassword);
  }
  if (auth?.currentUser) {
    try {
      return await window.chamarPorteiro({
        action: 'auth_phone_otp_request',
        tenantId: DEFAULT_TENANT_ID,
        newPhone: newPhoneE164,
        ttlSeconds: 300,
        maxAttempts: 5
      });
    } catch (e) {}
  }
  return { fallbackLocal: true, ttlSeconds: 300, maxAttempts: 5 };
};

window.__zpConfirmPhoneChangeOtp = async function (profileId, newPhoneE164, otpCode) {
  await window.__zpCloudWaitReady();
  if (auth?.currentUser) {
    try {
      const res = await window.chamarPorteiro({
        action: 'auth_phone_otp_verify',
        tenantId: DEFAULT_TENANT_ID,
        profileId,
        newPhone: newPhoneE164,
        code: String(otpCode || '').trim(),
        auditEvent: 'auth.phone_change_verified'
      });
      if (res && res.verified) return res;
    } catch (e) {}
  }
  return { verified: false, fallbackLocal: true };
};

window.__zpFetchEntitlement = async function (tenantId = DEFAULT_TENANT_ID) {
  await window.__zpCloudWaitReady();
  let claims = {}, token = null;
  if (auth && auth.currentUser) {
    try { const r = await auth.currentUser.getIdTokenResult(); claims = r?.claims || {}; token = r?.token || null; } catch (e) {}
  }
  try {
    const res = await fetch(`${PORTEIRO_URL}/me/entitlement?tenantId=${encodeURIComponent(tenantId)}`, { method: "GET", headers: token ? { "Authorization": `Bearer ${token}` } : {} });
    if (res.ok) {
      const data = await res.json();
      if (data && window.__zpApplyServerEntitlement) { window.__zpApplyServerEntitlement(tenantId, data, claims); return data; }
    }
  } catch (e) {}
  try {
    if (auth && auth.currentUser) {
      const data = await window.chamarPorteiro({ action: "me_entitlement", tenantId });
      if (data && (data.status || data.entitlement) && window.__zpApplyServerEntitlement) {
        window.__zpApplyServerEntitlement(tenantId, data.entitlement || data, claims);
        return data.entitlement || data;
      }
    }
  } catch (e) {}
  if (window.__zpMarkEntitlementSynced) window.__zpMarkEntitlementSynced(claims);
  return null;
};

window.chamarPorteiro = async function (payload = {}) {
  await window.__zpCloudWaitReady();
  if (!auth || !auth.currentUser) throw new Error("Sessão Firebase não iniciada para o Porteiro.");
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(PORTEIRO_URL, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${idToken}` }, body: JSON.stringify(payload) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
  return data;
};

window.__zpCloudSavePublic = async function (payload) {
  await window.__zpCloudWaitReady();
  if (!auth || !auth.currentUser) return false;
  try {
    await window.chamarPorteiro({
      action: 'sync_public_config',
      tenantId: DEFAULT_TENANT_ID,
      publicConfig: {
        provider: payload?.settings?.provider || 'asaas',
        pixKey: payload?.settings?.pixKey || 'pix@zinpay.app',
        whatsapp: payload?.settings?.whatsapp || '5583999990000',
        broadcasts: payload?.settings?.broadcasts || [],
        broadcastReceipts: payload?.broadcastReceipts || {},
        updatedAt: payload?.updatedAt || Date.now()
      }
    });
    return true;
  } catch (err) { return false; }
};

window.__zpCloudRefreshPublic = async function () {
  await window.__zpCloudWaitReady();
  if (!db || !cloudUser) return false;
  try {
    const snap = await getDoc(tenantPublicConfigRef(DEFAULT_TENANT_ID));
    if (snap.exists() && window.__zpApplyCloudPublic) { window.__zpApplyCloudPublic(snap.data()); return true; }
  } catch (err) {}
  return false;
};

window.__zpCloudSaveUserData = async function (profileId, data) {
  await window.__zpCloudWaitReady();
  if (!db || !cloudUser || !profileId) return false;
  try {
    const safeData = Object.assign({}, data || {});
    const txHist = Array.isArray(safeData.transactionsHistory) ? safeData.transactionsHistory : [];
    const instHist = Array.isArray(safeData.installmentsHistory) ? safeData.installmentsHistory : [];
    const archivedTxCount = Number.isFinite(Number(safeData.archivedTxCount)) ? Number(safeData.archivedTxCount) : txHist.length;
    const lastArchivedAt = safeData.lastArchivedAt || null;
    delete safeData.role; delete safeData.status; delete safeData.deletedAt; delete safeData.tenantId; delete safeData.billing; delete safeData.transactionsHistory; delete safeData.installmentsHistory;
    await setDoc(tenantProfileRef(DEFAULT_TENANT_ID, profileId), { tenantId: DEFAULT_TENANT_ID, archivedTxCount, lastArchivedAt, data: JSON.stringify(safeData), updatedAt: Date.now() }, { merge: true });
    if (window.__zpCloudArchiveHistoryBatch) await window.__zpCloudArchiveHistoryBatch(profileId, txHist.slice(0, 25), instHist.slice(0, 25));
    return true;
  } catch (err) { return false; }
};

window.__zpCloudArchiveHistoryBatch = async function (profileId, txItems, instItems) {
  await window.__zpCloudWaitReady();
  if (!db || !cloudUser || !profileId) return false;
  try {
    const nowEpoch = Date.now();
    for (const item of (txItems || [])) {
      const origId = (item && (item.originalId || item.id)) ? String(item.originalId || item.id) : '';
      if (!origId) continue;
      await setDoc(tenantTxHistoryDoc(DEFAULT_TENANT_ID, origId), { tenantId: DEFAULT_TENANT_ID, profileId, originalId: origId, archivedAt: item.archivedAt || nowEpoch, archiveReason: item.archiveReason || 'limit_50', summary: { date: item.date || '', amount: Number(item.amount || 0), title: item.desc || 'Transação', status: 'archived', type: item.type || 'expense', category: item.category || 'Outros' }, payload: Object.assign({}, item, { id: origId, originalId: origId }) }, { merge: true });
    }
    for (const plan of (instItems || [])) {
      if (!plan || !plan.id) continue;
      await setDoc(tenantInstHistoryDoc(DEFAULT_TENANT_ID, 'insth_' + String(plan.id)), { tenantId: DEFAULT_TENANT_ID, profileId, originalId: plan.id, archivedAt: plan.archivedAt || nowEpoch, archiveReason: plan.archiveReason || 'completed_installments', summary: { date: plan.completedAt || '', amount: Number(plan.total || 0), title: plan.desc || 'Parcelamento', status: 'completed', type: 'installment', category: plan.category || 'Outros' }, payload: plan }, { merge: true });
    }
    return true;
  } catch (err) { return false; }
};

window.__zpCloudFetchHistoryPage = async function ({ tenantId = DEFAULT_TENANT_ID, profileId = null, scope = 'tx', cursor = null, pageSize = 20 } = {}) {
  await window.__zpCloudWaitReady();
  if (!db || !cloudUser) return null;
  try {
    const colRef = scope === 'inst' ? tenantInstHistoryCol(tenantId) : tenantTxHistoryCol(tenantId);
    const constraints = [orderBy('archivedAt', 'desc')];
    if (cursor !== null && cursor !== undefined) {
      const cursorNum = Number(cursor);
      if (Number.isFinite(cursorNum) && cursorNum > 0) {
        const { startAfter } = await import("https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js");
        constraints.push(startAfter(cursorNum));
      }
    }
    constraints.push(limit(Math.max(1, Math.min(100, Number(pageSize) || 20)) + 1));
    const snap = await getDocs(query(colRef, ...constraints));
    const rows = [];
    snap.forEach((d) => {
      const raw = d.data() || {};
      if (profileId && raw.profileId && raw.profileId !== profileId) return;
      const p = raw.payload || {};
      rows.push(Object.assign({}, p, { id: p.id || raw.originalId || d.id, originalId: raw.originalId || p.id || d.id, archivedAt: raw.archivedAt || Date.now(), archiveReason: raw.archiveReason || (scope === 'inst' ? 'completed_installments' : 'limit_50'), summary: raw.summary || null }));
    });
    const hasMore = rows.length > pageSize;
    const items = hasMore ? rows.slice(0, pageSize) : rows;
    return { items, nextCursor: hasMore && items.length ? (items[items.length - 1].archivedAt || null) : null, hasMore };
  } catch (err) { return null; }
};

window.__zpCloudSubscribeUserData = async function (profileId) {
  await window.__zpCloudWaitReady();
  if (unsubUserData) { unsubUserData(); unsubUserData = null; }
  if (!db || !cloudUser || !profileId) return;
  try {
    const userDocRef = tenantProfileRef(DEFAULT_TENANT_ID, profileId);
    const snap = await getDoc(userDocRef);
    if (snap.exists() && snap.data()?.data && window.__zpApplyCloudUserData) window.__zpApplyCloudUserData(profileId, JSON.parse(snap.data().data));
    unsubUserData = onSnapshot(userDocRef, (docSnap) => { if (docSnap.exists() && docSnap.data()?.data && window.__zpApplyCloudUserData) window.__zpApplyCloudUserData(profileId, JSON.parse(docSnap.data().data)); }, () => {});
  } catch (err) {}
};
