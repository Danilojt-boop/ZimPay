(function () {
  'use strict';

  const AUTH_KEY = 'zinpay_auth_v2';
  const SESSION_KEY = 'zinpay_session_v2';
  const SAVED_CREDS_KEY = 'zinpay_saved_login_v1';
  const SETTINGS_KEY = 'zinpay_admin_settings_v2';
  const DATA_PREFIX = 'zinpay_data_v2_';
  const NOTIF_LOG_KEY = 'zinpay_notif_log_v1';
  const SEEN_BROADCASTS_KEY = 'zinpay_seen_broadcasts_v1';
  const REVOKED_BILLING_STATES = ['past_due', 'suspended', 'canceled', 'refunded', 'expired', 'revoked', 'blocked', 'deleted'];

  const SESSION_TTL_MS = 10 * 60 * 1000;
  const SESSION_GRACE_MS = 60 * 1000;
  const ACTIVE_TX_LIMIT = 50;
  const PHONE_OTP_TTL_MS = 5 * 60 * 1000;
  const PHONE_OTP_MAX_ATTEMPTS = 5;

  const CATEGORIES = ['Alimentação', 'Moradia', 'Transporte', 'Lazer', 'Saúde', 'Salário/Receita', 'Outros'];
  const EXPENSE_CATEGORIES = ['Alimentação', 'Moradia', 'Transporte', 'Lazer', 'Saúde', 'Outros'];
  const PLAN_PRESETS = [
    { name: 'Básico', price: 14.99, planId: 'basico', seatsLimit: 1 },
    { name: 'Médio', price: 29.99, planId: 'medio', seatsLimit: 3 }
  ];

  let authState = { users: [] };
  let adminSettings = {
    provider: 'asaas',
    pixKey: 'pix@zinpay.app',
    whatsapp: '5583999990000',
    gatewayUrl: '',
    broadcasts: [],
    auditLogs: [],
    webhookEvents: {},
    lastCronRunAt: null
  };
  let canonicalBillingByTenant = {};
  let serverEntitlementByUser = {};
  let entitlementVerified = false;
  let entitlementSyncState = 'syncing';
  let syncCursorUpdatedAt = 0, publicUpdatedAt = 0, dismissedBannerBroadcastId = null, broadcastReceipts = {};
  let session = null, userData = createEmptyUserData(), privacyMode = false, instFilterMode = 'all';
  let otpCodeGenerated = '', otpVerifiedPhone = '', barChartInstance = null, doughnutChartInstance = null;
  let modalOnConfirm = null, toastTimer = null, sessionWatchTimer = null, lastSessionTouch = 0;
  let recognition = null, isListening = false, suppressCloudPush = false, lastBudgetAlertKey = '';
  let phoneRecoveryState = { code: '', phone: '', expiresAt: 0, attempts: 0, lockedUntil: 0 };

  function el(id) { return document.getElementById(id); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function normalizeContact(val) { return String(val || '').trim().toLowerCase(); }
  function onlyDigits(val) { return String(val || '').replace(/\D/g, ''); }
  function formatPhoneMask(val) {
    const d = onlyDigits(val).slice(0, 13);
    if (d.length > 11 && d.startsWith('55')) return '+55 ' + formatPhoneMask(d.slice(2));
    const local = d.slice(0, 11);
    if (local.length <= 2) return local ? '(' + local : '';
    if (local.length <= 6) return '(' + local.slice(0, 2) + ') ' + local.slice(2);
    if (local.length <= 10) return '(' + local.slice(0, 2) + ') ' + local.slice(2, 6) + '-' + local.slice(6);
    return '(' + local.slice(0, 2) + ') ' + local.slice(2, 7) + '-' + local.slice(7);
  }
  function isValidPhone(val) {
    const d = onlyDigits(val);
    return (d.length >= 10 && d.length <= 11) || (d.length >= 12 && d.length <= 13 && d.startsWith('55'));
  }
  function hashPass(str) {
    const s = String(str || ''); let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }
  function todayISO() { return new Date().toISOString().split('T')[0]; }
  function currentMonthISO() { return new Date().toISOString().slice(0, 7); }
  function prevMonthISO() { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString().slice(0, 7); }
  function formatBRLRaw(val) { try { return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(val) || 0); } catch (e) { return 'R$ ' + (Number(val) || 0).toFixed(2).replace('.', ','); } }
  function formatBRL(val) { return privacyMode ? 'R$ •••••' : formatBRLRaw(val); }
  function formatDateBR(iso) { if (!iso || typeof iso !== 'string' || !iso.includes('-')) return iso || '—'; const p = iso.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function escapeHTML(str) { return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function safeGetItem(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function safeSetItem(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function safeRemoveItem(k) { try { localStorage.removeItem(k); } catch (e) {} }

  function copyTextSafe(text, successMsg) {
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.focus(); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
      showToast(successMsg || 'Copiado!');
    } catch (err) { showToast(text, 'info'); }
  }
  function showToast(message, type) {
    const t = el('toast'); if (!t) return;
    const kind = type || 'success'; t.textContent = message;
    t.className = 'fixed bottom-5 right-5 z-[100] max-w-sm rounded-xl border px-4 py-3 text-sm font-medium shadow-2xl backdrop-blur transition-all ' +
      (kind === 'error' ? 'border-red-500/40 bg-red-950/95 text-red-100' : kind === 'info' ? 'border-blue-500/40 bg-blue-950/95 text-blue-100' : 'border-emerald-500/40 bg-emerald-950/95 text-emerald-100');
    t.classList.remove('hidden'); clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3600);
  }
  function openModal(opts) {
    el('modalTitle').textContent = opts.title || 'Confirmar';
    el('modalMessage').textContent = opts.message || '';
    el('modalBody').innerHTML = opts.bodyHTML || '';
    el('modalConfirmBtn').textContent = opts.confirmText || 'Confirmar';
    modalOnConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    el('modalBackdrop').classList.remove('hidden');
  }
  function closeModal() { el('modalBackdrop').classList.add('hidden'); modalOnConfirm = null; }

  function isRevokedBillingStatus(status) {
    return REVOKED_BILLING_STATES.includes(String(status || '').toLowerCase());
  }

  function invalidateEntitlementCacheForUser(userId, reason) {
    if (!userId) return;
    delete serverEntitlementByUser[userId];
    safeRemoveItem(DATA_PREFIX + userId);
    const u = authState.users.find((item) => item.id === userId);
    if (u && !u.isOwner) {
      u.status = reason || 'revoked';
      u.plan = 'Básico';
      u.planId = 'basico';
      u.updatedAt = Date.now();
      safeSetItem(AUTH_KEY, JSON.stringify(authState));
    }
  }

  function setEntitlementSyncBadge(state) {
    entitlementSyncState = state;
    const badge = el('entitlementSyncBadge');
    if (!badge) return;
    if (state === 'verified') { badge.textContent = '✓ Servidor'; badge.className = 'rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300'; }
    else if (state === 'offline_unverified') { badge.textContent = 'Sem validação do servidor'; badge.className = 'rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-300'; }
    else { badge.textContent = '⏳ Sincronizando...'; badge.className = 'rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300'; }
  }

  window.__zpMarkEntitlementSynced = function (claims) {
    if (claims && claims.tenantId) canonicalBillingByTenant[claims.tenantId] = Object.assign({}, canonicalBillingByTenant[claims.tenantId] || {}, { claimsTenantId: claims.tenantId });
    if (Object.keys(canonicalBillingByTenant).length > 0 || Object.keys(serverEntitlementByUser).length > 0) { entitlementVerified = true; setEntitlementSyncBadge('verified'); }
  };

  window.__zpApplyServerEntitlement = function (tenantId, ent, claims) {
    if (!ent) return;
    const status = String(ent.status || '').toLowerCase();
    const targetUserId = ent.userId || (session && session.userId) || tenantId;
    if (isRevokedBillingStatus(status)) {
      invalidateEntitlementCacheForUser(targetUserId, status);
      if (session && session.userId === targetUserId && session.role !== 'admin') {
        session = null; saveSession(); renderScreen();
        showToast('Acesso revogado pelo servidor (' + status + '). Cache limpo.', 'error');
      }
      return;
    }
    serverEntitlementByUser[targetUserId] = { status: status || 'active', planId: ent.planId || 'basico', expiresAt: ent.expiresAt || null, provider: ent.provider || 'stripe', providerRef: ent.providerRef || '', verifiedAt: Date.now(), claimsTenantId: claims?.tenantId || tenantId };
    canonicalBillingByTenant[tenantId] = Object.assign({}, canonicalBillingByTenant[tenantId] || {}, serverEntitlementByUser[targetUserId]);
    entitlementVerified = true; setEntitlementSyncBadge('verified');
    if (session && !el('appScreen').classList.contains('hidden')) { el('appPlanBadge').textContent = isMedioOrHigher() ? 'Médio' : 'Básico'; renderDashboard(); }
  };

  function createEmptyUserData() {
    return {
      transactions: [], transactionsHistory: [], archivedTxCount: 0, lastArchivedAt: null,
      goals: [], budgets: { 'Alimentação': 0, 'Moradia': 0, 'Transporte': 0, 'Lazer': 0, 'Saúde': 0, 'Outros': 0 },
      recurringBills: [], installments: [], installmentsHistory: [], webhookUrl: '', lastBackupAt: '',
      chat: [{ sender: 'bot', text: 'Olá! Eu sou o **ZinPay**. Digite algo como *"Gastei 50 no mercado"*, *"saldo"* ou *"desfazer"*.', time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) }]
    };
  }

  function seedDefaultUsers() {
    if (!authState.users.some((u) => u.isOwner || normalizeContact(u.contact) === 'dono@zinpay.app')) {
      authState.users.unshift({
        id: 'personal_owner', name: 'Conta Pessoal ZinPay', contact: 'dono@zinpay.app', phone: '(83) 99999-0000',
        passwordHash: hashPass('dono123'), role: 'owner', status: 'active', plan: 'Médio', planId: 'medio',
        provider: 'stripe', providerRef: 'sub_owner_001', monthlyValue: 29.99, expiresAt: '2099-12-31', isOwner: true, updatedAt: 0
      });
    }
  }
  function isMemberVisibleStatus(status) { return status !== 'deleted' && status !== 'revoked'; }
  function mergeMembersIncremental(existingUsers, deltaUsers, cursorTs) {
    const map = new Map();
    (existingUsers || []).forEach((u) => {
      if (!u || !u.id) return;
      if (!u.isOwner && !isMemberVisibleStatus(u.status)) return;
      map.set(u.id, u);
    });
    (deltaUsers || []).forEach((d) => {
      if (!d || !d.id) return;
      const ts = Number(d.updatedAt) || 0;
      if (cursorTs && ts && ts < cursorTs) return;
      if (!isMemberVisibleStatus(d.status) || d.deletedAt || d.revokedAt) {
        map.delete(d.id);
        safeRemoveItem(DATA_PREFIX + d.id);
        delete serverEntitlementByUser[d.id];
        return;
      }
      const prev = map.get(d.id) || {};
      map.set(d.id, Object.assign({}, prev, d, { status: d.status || prev.status || 'pending' }));
    });
    return Array.from(map.values());
  }

  function mergeBroadcasts(localList, cloudList) {
    const map = new Map();
    (cloudList || []).forEach((b) => { if (b && b.id) map.set(b.id, b); });
    (localList || []).forEach((b) => { if (b && b.id && !map.has(b.id)) map.set(b.id, b); });
    return Array.from(map.values()).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)).slice(0, 50);
  }
  function mergeAuditLogsAppendOnly(localList, cloudList) {
    const map = new Map();
    (cloudList || []).forEach((l) => { if (l && l.id) map.set(l.id, l); });
    (localList || []).forEach((l) => { if (l && l.id && !map.has(l.id)) map.set(l.id, l); });
    return Array.from(map.values()).sort((a, b) => (Number(b.createdAt || b.at) || 0) - (Number(a.createdAt || a.at) || 0)).slice(0, 200);
  }
  function appendAuditLog({ action, targetId, before, after, sourceEventId }) {
    if (!Array.isArray(adminSettings.auditLogs)) adminSettings.auditLogs = [];
    const actorId = (session && (session.adminEmail || session.adminUid || session.userId)) || 'system';
    const requestId = 'req_' + uid();
    const now = Date.now();
    adminSettings.auditLogs.unshift({ id: 'aud_' + uid(), action, actorId, targetId, before: before || null, after: after || null, sourceEventId: sourceEventId || requestId, requestId, createdAt: now, at: now });
    if (adminSettings.auditLogs.length > 200) adminSettings.auditLogs = adminSettings.auditLogs.slice(0, 200);
  }

  function buildBillingControlSnapshot(user, sourceEventId) {
    const planLower = String(user.plan || 'Básico').toLowerCase();
    const planId = user.planId || (planLower.includes('médio') || planLower.includes('medio') ? 'medio' : 'basico');
    return {
      status: user.status || 'pending', planId, provider: user.provider || adminSettings.provider || 'asaas',
      providerRef: user.providerRef || null, expiresAt: user.expiresAt || null, graceUntil: user.graceUntil || null,
      seatsLimit: isRevokedBillingStatus(user.status) ? 0 : (planId === 'medio' ? 3 : 1),
      updatedBy: (session && (session.adminEmail || session.userId)) || 'admin',
      sourceEventId: sourceEventId || ('evt_' + uid()), updatedAt: Date.now()
    };
  }
  function buildMembershipControlSnapshot() {
    return { activeUserIds: authState.users.filter((u) => u && u.status === 'active').map((u) => u.id), updatedAt: Date.now() };
  }

  function assertAuthorizedCaller(requiredScope) {
    if (!session) return { ok: false, error: 'Sessão não autenticada.' };
    if (requiredScope === 'admin') {
      if (session.role !== 'admin' || session.authType !== 'firebase_admin') {
        return { ok: false, error: 'Permissão negada: escrita crítica exige Admin SDK / backend autenticado.' };
      }
    }
    return { ok: true, actorId: session.adminEmail || session.adminUid || session.userId };
  }

  function mapWebhookEventToBilling(eventType, days) {
    const now = new Date();
    if (eventType === 'payment.approved') {
      const exp = new Date(now.getTime() + (days || 30) * 86400000);
      return { nextStatus: 'active', expiresAt: exp.toISOString().split('T')[0], graceUntil: null, revokeAccess: false };
    }
    if (eventType === 'payment.overdue') {
      const grace = new Date(now.getTime() + 3 * 86400000);
      return { nextStatus: 'past_due', graceUntil: grace.toISOString().split('T')[0], revokeAccess: true };
    }
    if (eventType === 'subscription.canceled') {
      return { nextStatus: 'canceled', graceUntil: null, revokeAccess: true };
    }
    if (eventType === 'charge.refunded') {
      return { nextStatus: 'refunded', graceUntil: null, revokeAccess: true };
    }
    return null;
  }

  async function invokeBackendWritePipeline({ endpoint, payload, beforeSnap, afterSnap, user, eventId, provider, eventType }) {
    const authCheck = assertAuthorizedCaller('admin');
    if (!authCheck.ok) { showToast(authCheck.error, 'error'); return { ok: false, error: authCheck.error }; }

    if (endpoint === 'webhook_payment') {
      const eid = String(eventId || '').trim();
      if (!eid) return { ok: false, error: 'eventId obrigatório para idempotência.' };
      if (!adminSettings.webhookEvents) adminSettings.webhookEvents = {};
      const dedupKey = (provider || 'gw') + '_' + eid;
      if (adminSettings.webhookEvents[dedupKey]) {
        appendAuditLog({ action: 'webhook.duplicate_ignored', targetId: user ? user.id : 'billing', before: beforeSnap, after: afterSnap, sourceEventId: eid });
        saveAdminSettings();
        return { ok: true, duplicate: true, eventId: eid };
      }
      adminSettings.webhookEvents[dedupKey] = {
        eventId: eid, provider: provider || 'asaas', eventType: eventType || 'payment.approved',
        targetId: user ? user.id : 'billing', status: afterSnap ? afterSnap.status : 'active',
        planId: afterSnap ? afterSnap.planId : 'basico', providerRef: user ? user.providerRef : null,
        expiresAt: afterSnap ? afterSnap.expiresAt : null, processedAt: Date.now(), actorId: authCheck.actorId
      };
    }

    let serverConfirmed = false;
    if (typeof window.chamarPorteiro === 'function') {
      try {
        await window.chamarPorteiro({
          action: 'backend_write_pipeline', endpoint, tenantId: 'personal_owner',
          eventId: eventId || null, provider: provider || null, eventType: eventType || null,
          targetId: user ? user.id : null,
          billing: user ? buildBillingControlSnapshot(user, eventId || ('evt_' + uid())) : null,
          membership: buildMembershipControlSnapshot(),
          auditLog: { action: endpoint, targetId: user ? user.id : 'tenant', before: beforeSnap || null, after: afterSnap || null, sourceEventId: eventId || null }
        });
        serverConfirmed = true;
      } catch (err) { serverConfirmed = false; }
    }

    appendAuditLog({ action: endpoint, targetId: user ? user.id : 'tenant', before: beforeSnap || null, after: afterSnap || null, sourceEventId: eventId || null });
    saveAuthState(); saveAdminSettings();
    return { ok: true, duplicate: false, serverConfirmed };
  }

  async function runExpirationCronJob() {
    const authCheck = assertAuthorizedCaller('admin');
    if (!authCheck.ok) { showToast(authCheck.error, 'error'); return; }
    const nowISO = todayISO();
    let changedCount = 0;

    authState.users.forEach((u) => {
      if (!u || u.isOwner) return;
      const beforeSnap = { status: u.status, planId: u.planId, expiresAt: u.expiresAt, graceUntil: u.graceUntil || null };
      if ((u.status === 'active' || u.status === 'trialing') && u.expiresAt && u.expiresAt <= nowISO) {
        const grace = new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0];
        u.status = 'past_due'; u.graceUntil = grace; u.updatedAt = Date.now(); changedCount++;
        appendAuditLog({ action: 'cron.subscription_past_due', targetId: u.id, before: beforeSnap, after: { status: u.status, graceUntil: grace }, sourceEventId: 'cron_' + nowISO });
      } else if (u.status === 'past_due' && u.graceUntil && u.graceUntil <= nowISO) {
        u.status = 'suspended'; u.updatedAt = Date.now(); changedCount++;
        safeRemoveItem(DATA_PREFIX + u.id);
        appendAuditLog({ action: 'cron.subscription_suspended', targetId: u.id, before: beforeSnap, after: { status: 'suspended' }, sourceEventId: 'cron_' + nowISO });
      }
    });

    adminSettings.lastCronRunAt = Date.now();
    await invokeBackendWritePipeline({ endpoint: 'cron_expiration_sweep', payload: { nowISO, changedCount }, beforeSnap: { changedCount: 0 }, afterSnap: { changedCount, ranAt: adminSettings.lastCronRunAt } });
    renderAdminPanel();
    showToast(changedCount > 0 ? ('Cron: ' + changedCount + ' assinatura(s) atualizada(s).') : 'Cron executado: nenhuma transição pendente.', 'info');
  }

  function saveSession() {
    if (session) { const now = Date.now(); lastSessionTouch = now; safeSetItem(SESSION_KEY, JSON.stringify(Object.assign({}, session, { expiresAt: now + SESSION_TTL_MS }))); }
    else { lastSessionTouch = 0; safeRemoveItem(SESSION_KEY); }
  }
  function touchSession() {
    if (!session) return; const now = Date.now();
    if (now - lastSessionTouch < SESSION_GRACE_MS) return;
    lastSessionTouch = now; saveSession();
  }
  function startSessionWatcher() {
    if (sessionWatchTimer) clearInterval(sessionWatchTimer);
    sessionWatchTimer = setInterval(() => {
      try {
        if (!session) return;
        const parsed = JSON.parse(safeGetItem(SESSION_KEY) || 'null');
        if (parsed && parsed.expiresAt && Date.now() > parsed.expiresAt) { session = null; safeRemoveItem(SESSION_KEY); renderScreen(); showToast('Sessão expirada após 10 minutos de inatividade.', 'info'); }
      } catch (e) {}
    }, 30000);
  }
  function loadSavedCredentials() {
    try { const creds = JSON.parse(safeGetItem(SAVED_CREDS_KEY) || 'null'); if (creds && creds.identifier) { el('loginIdentifier').value = creds.identifier; el('rememberMeCheckbox').checked = true; } } catch (e) {}
  }
  function persistCredentialsIfChecked(identifier) {
    if (el('rememberMeCheckbox') && el('rememberMeCheckbox').checked) safeSetItem(SAVED_CREDS_KEY, JSON.stringify({ identifier }));
    else safeRemoveItem(SAVED_CREDS_KEY);
  }

  function parseTxSortTimestamp(tx) {
    if (!tx) return 0;
    if (Number.isFinite(Number(tx.createdAt)) && Number(tx.createdAt) > 0) return Number(tx.createdAt);
    if (tx.date && typeof tx.date === 'string') { const p = Date.parse(tx.date + 'T00:00:00Z'); if (!Number.isNaN(p)) return p; }
    return 0;
  }
  function buildTxHistoryRecord(tx, reason) {
    const nowEpoch = Date.now();
    const originalId = String((tx && (tx.originalId || tx.id)) || ('tx_' + uid()));
    const cleanPayload = Object.assign({}, tx, { id: originalId, originalId, createdAt: Number(tx && tx.createdAt) || parseTxSortTimestamp(tx) || nowEpoch });
    return Object.assign({}, cleanPayload, { historyDocId: originalId, originalId, archivedAt: (tx && tx.archivedAt) || nowEpoch, archiveReason: reason || 'limit_50', summary: { date: tx?.date || '', amount: Number(tx?.amount || 0), title: tx?.desc || 'Transação', status: 'archived', type: tx?.type || 'expense', category: tx?.category || 'Outros' }, payload: cleanPayload });
  }
  function enforceTransactionsLimit() {
    if (!Array.isArray(userData.transactions)) userData.transactions = [];
    if (!Array.isArray(userData.transactionsHistory)) userData.transactionsHistory = [];
    const fallbackBase = Date.now();
    userData.transactions = userData.transactions.map((tx, idx) => {
      const origId = String((tx && (tx.originalId || tx.id)) || ('tx_' + uid() + '_' + idx));
      return Object.assign({}, tx, { id: origId, originalId: origId, createdAt: parseTxSortTimestamp(tx) || (fallbackBase - idx) });
    });
    const sortedActive = userData.transactions.slice().sort((a, b) => (parseTxSortTimestamp(b) - parseTxSortTimestamp(a)) || String(b.id || '').localeCompare(String(a.id || '')));
    let archivedAny = false;
    if (sortedActive.length > ACTIVE_TX_LIMIT) {
      const overflow = sortedActive.slice(ACTIVE_TX_LIMIT);
      userData.transactions = sortedActive.slice(0, ACTIVE_TX_LIMIT);
      const historyMap = new Map();
      userData.transactionsHistory.forEach((item) => { if (!item) return; const key = String(item.originalId || item.id || '').replace(/^txh_/, ''); if (key) historyMap.set(key, Object.assign({}, item, { historyDocId: key, originalId: key })); });
      const nowEpoch = Date.now();
      overflow.forEach((tx) => {
        const key = String(tx.originalId || tx.id).replace(/^txh_/, '');
        const existing = historyMap.get(key);
        historyMap.set(key, existing ? Object.assign({}, existing, { historyDocId: key, originalId: key, payload: Object.assign({}, existing.payload || tx, { id: key, originalId: key }) }) : buildTxHistoryRecord(Object.assign({}, tx, { archivedAt: nowEpoch }), 'limit_50'));
        archivedAny = true;
      });
      userData.transactionsHistory = Array.from(historyMap.values()).sort((a, b) => (Number(b.archivedAt) || 0) - (Number(a.archivedAt) || 0));
    } else { userData.transactions = sortedActive; }
    const serverCount = Number(userData.archivedTxCount);
    userData.archivedTxCount = Number.isFinite(serverCount) ? Math.max(serverCount, userData.transactionsHistory.length) : userData.transactionsHistory.length;
    if (archivedAny) userData.lastArchivedAt = Date.now();
  }
  function archiveCompletedInstallments() {
    if (!Array.isArray(userData.installments)) userData.installments = [];
    if (!Array.isArray(userData.installmentsHistory)) userData.installmentsHistory = [];
    const stillActive = [];
    userData.installments.forEach((plan) => {
      const schedule = Array.isArray(plan.schedule) ? plan.schedule : [];
      if (schedule.length > 0 && schedule.every((it) => !!it.paid)) {
        const completedAt = plan.completedAt || todayISO();
        userData.installmentsHistory.unshift(Object.assign({}, plan, { originalId: plan.originalId || plan.id, completedAt, archivedAt: plan.archivedAt || Date.now(), archiveReason: 'completed_installments', summary: { date: completedAt, amount: Number(plan.total || 0), title: plan.desc || 'Parcelamento', status: 'completed', type: 'installment', category: plan.category || 'Outros' }, payload: Object.assign({}, plan, { completedAt }) }));
      } else { stillActive.push(plan); }
    });
    userData.installments = stillActive;
  }

  function buildPublicPayload() {
    return { broadcastReceipts, settings: { provider: adminSettings.provider || 'asaas', pixKey: adminSettings.pixKey, whatsapp: adminSettings.whatsapp, broadcasts: adminSettings.broadcasts || [] }, updatedAt: publicUpdatedAt };
  }
  function saveAuthState() { publicUpdatedAt = Date.now(); safeSetItem(AUTH_KEY, JSON.stringify(authState)); if (!suppressCloudPush && typeof window.__zpCloudSavePublic === 'function') window.__zpCloudSavePublic(buildPublicPayload()); }
  function saveAdminSettings() { publicUpdatedAt = Date.now(); safeSetItem(SETTINGS_KEY, JSON.stringify(adminSettings)); if (!suppressCloudPush && typeof window.__zpCloudSavePublic === 'function') window.__zpCloudSavePublic(buildPublicPayload()); }

  function loadState() {
    try {
      const parsed = JSON.parse(safeGetItem(AUTH_KEY) || 'null');
      if (parsed && Array.isArray(parsed.users)) authState.users = parsed.users.filter((u) => u && (u.isOwner || isMemberVisibleStatus(u.status)));
    } catch (e) {}
    safeRemoveItem('zinpay_deleted_user_ids_v1');
    seedDefaultUsers(); safeSetItem(AUTH_KEY, JSON.stringify(authState));
    try {
      const s = JSON.parse(safeGetItem(SETTINGS_KEY) || 'null');
      if (s) adminSettings = { provider: s.provider || 'asaas', pixKey: s.pixKey || 'pix@zinpay.app', whatsapp: s.whatsapp || '5583999990000', gatewayUrl: s.gatewayUrl || '', broadcasts: Array.isArray(s.broadcasts) ? s.broadcasts : [], auditLogs: Array.isArray(s.auditLogs) ? s.auditLogs : [], webhookEvents: (s.webhookEvents && typeof s.webhookEvents === 'object') ? s.webhookEvents : {}, lastCronRunAt: s.lastCronRunAt || null };
    } catch (e) {}
    try {
      const parsedSess = JSON.parse(safeGetItem(SESSION_KEY) || 'null');
      if (parsedSess && parsedSess.expiresAt && Date.now() > parsedSess.expiresAt) { safeRemoveItem(SESSION_KEY); session = null; }
      else { session = parsedSess; }
    } catch (e) { session = null; }
  }

  function loadUserData(userId) {
    const fallback = createEmptyUserData();
    try {
      const parsed = JSON.parse(safeGetItem(DATA_PREFIX + userId) || 'null');
      if (parsed && parsed.cachedSnapshot) {
        userData = Object.assign(fallback, parsed.cachedSnapshot || {});
        userData.budgets = Object.assign(fallback.budgets, parsed.cachedSnapshot?.budgets || {});
        userData.recurringBills = Array.isArray(parsed.cachedSnapshot?.recurringBills) ? parsed.cachedSnapshot.recurringBills : [];
      } else { userData = fallback; }
    } catch (e) { userData = fallback; }
    enforceTransactionsLimit(); archiveCompletedInstallments();
  }
  function saveUserData() {
    if (!session || !session.userId) return;
    enforceTransactionsLimit(); archiveCompletedInstallments();
    safeSetItem(DATA_PREFIX + session.userId, JSON.stringify({ cachedSnapshot: userData, cachedAt: Date.now() }));
    if (!suppressCloudPush && typeof window.__zpCloudSaveUserData === 'function') window.__zpCloudSaveUserData(session.userId, userData);
  }

  function updateRecoverySummaryUI() {
    const u = getCurrentUser();
    const node = el('recoveryAccountSummary');
    if (!u || !node) return;
    const pendingEmail = u.pendingEmail ? ' • Pendente: ' + u.pendingEmail : '';
    node.textContent = (u.contact || '—') + ' • ' + (u.phone || 'sem celular') + pendingEmail;
  }

  function openForgotPasswordModal() {
    const initialEmail = (el('loginIdentifier')?.value || '').trim();
    openModal({
      title: '🔑 Recuperar Senha',
      message: 'Enviaremos o link nativo de redefinição pelo provedor de auth e registraremos a invalidação/revisão de sessões sensíveis.',
      bodyHTML: '<input id="resetEmailInput" type="email" value="' + escapeHTML(initialEmail.includes('@') ? initialEmail : '') + '" placeholder="voce@email.com" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" />',
      confirmText: 'Enviar link',
      onConfirm: async () => {
        const email = normalizeContact(el('resetEmailInput')?.value || '');
        if (!email || !email.includes('@')) { showToast('Informe um e-mail válido.', 'error'); return false; }
        try {
          if (typeof window.__zpRequestPasswordReset === 'function') await window.__zpRequestPasswordReset(email);
          appendAuditLog({ action: 'auth.password_reset_requested', targetId: email, before: null, after: { revokeSensitiveSessions: true } });
          saveAdminSettings();
          showToast('Link de redefinição enviado para ' + email + '.');
          return true;
        } catch (err) {
          showToast(err?.message || 'Falha ao enviar recuperação.', 'error');
          return false;
        }
      }
    });
  }

  function openChangeEmailModal() {
    const user = getCurrentUser(); if (!user) return;
    openModal({
      title: '✉️ Troca de E-mail (2 Etapas)',
      message: 'Exige reautenticação recente, envia confirmação ao novo e-mail e notifica o e-mail antigo (anti-sequestro).',
      bodyHTML:
        '<input id="emailChangeCurPass" type="password" placeholder="Senha atual (reautenticação)" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" />' +
        '<input id="emailChangeNew" type="email" placeholder="Novo e-mail" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" />' +
        '<label class="flex items-center gap-2 text-xs text-slate-300"><input id="emailChangeConfirmProvider" type="checkbox" class="h-4 w-4" /><span>Confirmo que o provedor verificou o novo e-mail para sincronizar o perfil</span></label>',
      confirmText: 'Iniciar 2 etapas',
      onConfirm: async () => {
        const curPass = (el('emailChangeCurPass')?.value || '').trim();
        const newEmail = normalizeContact(el('emailChangeNew')?.value || '');
        const confirmed = !!el('emailChangeConfirmProvider')?.checked;
        if (!newEmail || !newEmail.includes('@')) { showToast('Novo e-mail inválido.', 'error'); return false; }
        const oldEmail = user.contact;
        try {
          const res = window.__zpStartEmailChange ? await window.__zpStartEmailChange(curPass, newEmail) : { providerConfirmed: false };
          user.pendingEmail = newEmail;
          user.updatedAt = Date.now();
          appendAuditLog({ action: 'auth.email_change_started', targetId: user.id, before: { email: oldEmail }, after: { pendingEmail: newEmail, oldEmailNotified: true } });
          if (confirmed || res?.providerConfirmed) {
            user.contact = newEmail;
            delete user.pendingEmail;
            if (typeof window.__zpFinalizeEmailProfileSync === 'function') await window.__zpFinalizeEmailProfileSync(user.id, newEmail);
            appendAuditLog({ action: 'auth.email_changed', targetId: user.id, before: { email: oldEmail }, after: { email: newEmail } });
            session = null; saveSession(); renderScreen();
            showToast('E-mail atualizado. Faça login novamente por segurança.', 'info');
            return true;
          }
          saveAuthState(); saveAdminSettings(); updateRecoverySummaryUI();
          showToast('Verificação enviada! Alerta disparado para ' + oldEmail + '.', 'info');
          return true;
        } catch (err) {
          showToast(err?.message || 'Falha na troca de e-mail.', 'error');
          return false;
        }
      }
    });
  }

  function openChangePhoneModal() {
    const user = getCurrentUser(); if (!user) return;
    phoneRecoveryState = { code: '', phone: '', expiresAt: 0, attempts: 0, lockedUntil: 0 };
    openModal({
      title: '📱 Troca de Celular (OTP + Rate Limit)',
      message: 'Reautenticação recente + código com expiração (5 min) e limite de 5 tentativas.',
      bodyHTML:
        '<input id="phoneChangeCurPass" type="password" placeholder="Senha atual (reautenticação)" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" />' +
        '<div class="flex gap-2"><input id="phoneChangeNew" type="tel" placeholder="(83) 99999-0000" class="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" /><button id="phoneSendOtpModalBtn" type="button" class="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white">Enviar OTP</button></div>' +
        '<input id="phoneChangeOtpInput" type="text" inputmode="numeric" maxlength="6" placeholder="Código OTP (6 dígitos)" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-sm text-white" />' +
        '<div id="phoneOtpFeedback" class="text-[11px] text-slate-400">Solicite o OTP para iniciar.</div>',
      confirmText: 'Confirmar celular',
      onConfirm: async () => {
        const now = Date.now();
        if (phoneRecoveryState.lockedUntil && now < phoneRecoveryState.lockedUntil) {
          showToast('Rate limit atingido. Aguarde antes de tentar novamente.', 'error');
          return false;
        }
        const code = (el('phoneChangeOtpInput')?.value || '').trim();
        const newPhoneFormatted = formatPhoneMask(el('phoneChangeNew')?.value || '');
        if (!isValidPhone(newPhoneFormatted)) { showToast('Celular inválido.', 'error'); return false; }
        if (!phoneRecoveryState.code || now > phoneRecoveryState.expiresAt) { showToast('OTP expirado. Reenvie.', 'error'); return false; }
        phoneRecoveryState.attempts += 1;
        if (phoneRecoveryState.attempts > PHONE_OTP_MAX_ATTEMPTS) {
          phoneRecoveryState.lockedUntil = now + 15 * 60 * 1000;
          appendAuditLog({ action: 'auth.phone_change_rate_limited', targetId: user.id, before: { phone: user.phone }, after: { attempts: phoneRecoveryState.attempts } });
          saveAdminSettings();
          showToast('Limite de tentativas excedido (rate limit).', 'error');
          return false;
        }
        if (code !== phoneRecoveryState.code) {
          showToast('OTP incorreto (' + phoneRecoveryState.attempts + '/' + PHONE_OTP_MAX_ATTEMPTS + ').', 'error');
          return false;
        }
        const oldPhone = user.phone;
        user.phone = newPhoneFormatted;
        user.phoneVerified = true;
        user.updatedAt = Date.now();
        if (typeof window.__zpConfirmPhoneChangeOtp === 'function') {
          await window.__zpConfirmPhoneChangeOtp(user.id, newPhoneFormatted, code).catch(() => {});
        }
        appendAuditLog({ action: 'auth.phone_change_verified', targetId: user.id, before: { phone: oldPhone }, after: { phone: newPhoneFormatted } });
        saveAuthState(); saveAdminSettings(); updateRecoverySummaryUI();
        el('appUserSub').textContent = user.name + ' • ' + user.contact;
        showToast('Celular atualizado e auditado!');
        return true;
      }
    });
    setTimeout(() => {
      const btn = el('phoneSendOtpModalBtn');
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const curPass = (el('phoneChangeCurPass')?.value || '').trim();
        const rawPhone = (el('phoneChangeNew')?.value || '').trim();
        if (!isValidPhone(rawPhone)) { showToast('Informe um celular válido.', 'error'); return; }
        try {
          if (typeof window.__zpRequestPhoneChangeOtp === 'function') await window.__zpRequestPhoneChangeOtp(curPass, formatPhoneMask(rawPhone));
          phoneRecoveryState = { code: String(Math.floor(100000 + Math.random() * 900000)), phone: formatPhoneMask(rawPhone), expiresAt: Date.now() + PHONE_OTP_TTL_MS, attempts: 0, lockedUntil: 0 };
          if (el('phoneOtpFeedback')) el('phoneOtpFeedback').textContent = 'OTP enviado (válido 5 min): ' + phoneRecoveryState.code;
          showToast('OTP gerado: ' + phoneRecoveryState.code, 'info');
        } catch (err) {
          showToast(err?.message || 'Reautenticação falhou.', 'error');
        }
      });
    }, 0);
  }

  window.__zpApplyCanonicalBilling = function (tenantId, billing) {
    if (!billing) return;
    const status = String(billing.status || '').toLowerCase();
    if (isRevokedBillingStatus(status)) {
      if (session && session.userId && session.role !== 'admin') {
        invalidateEntitlementCacheForUser(session.userId, status);
        session = null; saveSession(); renderScreen();
        showToast('Assinatura ' + status + ' no servidor. Cache limpo.', 'error');
        return;
      }
    }
    canonicalBillingByTenant[tenantId] = Object.assign({}, billing, { serverValidated: true });
    entitlementVerified = true; setEntitlementSyncBadge('verified');
    const owner = authState.users.find((u) => u.id === tenantId || u.isOwner);
    if (owner) {
      if (billing.planId) owner.plan = billing.planId === 'medio' ? 'Médio' : 'Básico';
      if (billing.expiresAt) owner.expiresAt = billing.expiresAt;
      if (billing.provider) owner.provider = billing.provider;
      if (billing.providerRef) owner.providerRef = billing.providerRef;
      if (billing.status && !owner.isOwner) owner.status = billing.status;
    }
    if (session && !el('appScreen').classList.contains('hidden')) { el('appPlanBadge').textContent = isMedioOrHigher() ? 'Médio' : (owner?.plan || 'Básico'); renderDashboard(); }
  };

  window.__zpApplyCloudPublic = function (payload) {
    if (!payload) return;
    suppressCloudPush = true;
    try {
      if (payload.broadcastReceipts && typeof payload.broadcastReceipts === 'object') broadcastReceipts = Object.assign({}, broadcastReceipts, payload.broadcastReceipts);
      if (payload.settings) {
        adminSettings = { provider: payload.settings.provider || adminSettings.provider || 'asaas', pixKey: payload.settings.pixKey || adminSettings.pixKey, whatsapp: onlyDigits(payload.settings.whatsapp) || adminSettings.whatsapp, gatewayUrl: adminSettings.gatewayUrl || '', broadcasts: mergeBroadcasts(adminSettings.broadcasts || [], payload.settings.broadcasts || []), auditLogs: mergeAuditLogsAppendOnly(adminSettings.auditLogs || [], payload.settings.auditLogs || []), webhookEvents: adminSettings.webhookEvents || {}, lastCronRunAt: adminSettings.lastCronRunAt || null };
        safeSetItem(SETTINGS_KEY, JSON.stringify(adminSettings));
      }
      const nextCursor = Number(payload.updatedAt) || Date.now();
      if (Array.isArray(payload.membersDelta)) {
        authState.users = mergeMembersIncremental(authState.users, payload.membersDelta, syncCursorUpdatedAt);
        seedDefaultUsers(); safeSetItem(AUTH_KEY, JSON.stringify(authState));
      }
      syncCursorUpdatedAt = Math.max(syncCursorUpdatedAt, nextCursor);
    } finally { suppressCloudPush = false; }

    if (session && session.role !== 'admin') {
      const cur = authState.users.find((u) => u.id === session.userId);
      if (!cur || !isMemberVisibleStatus(cur.status) || cur.status === 'blocked') {
        clearHistorySessionCache(); session = null; saveSession(); renderScreen();
        showToast('Sua conta foi revogada, removida ou bloqueada.', 'error'); return;
      }
    }
    if (session && session.role === 'admin' && session.viewMode === 'admin') renderAdminPanel();
    if (session && !el('pendingScreen').classList.contains('hidden')) { const curU = getCurrentUser(); if (curU) renderPendingScreen(curU); renderScreen(); }
    if (session && !el('appScreen').classList.contains('hidden')) processIncomingBroadcasts(true);
  };

  window.__zpApplyCloudUserData = function (profileId, parsed) {
    if (!session || session.userId !== profileId || !parsed) return;
    suppressCloudPush = true;
    try { userData = Object.assign(createEmptyUserData(), parsed); enforceTransactionsLimit(); archiveCompletedInstallments(); safeSetItem(DATA_PREFIX + profileId, JSON.stringify(userData)); }
    finally { suppressCloudPush = false; }
    refreshAllFinancialUI(); checkInstallmentAlerts(false); processIncomingBroadcasts(false);
  };

  function getCurrentUser() { return !session ? null : (authState.users.find((u) => u.id === session.userId) || null); }
  function isMedioOrHigher() {
    if (!session) return false;
    if (session.role === 'admin' && session.authType === 'firebase_admin') return true;
    const user = getCurrentUser(); if (!user) return false;
    const srv = serverEntitlementByUser[user.id];
    if (srv) {
      if (isRevokedBillingStatus(srv.status)) return false;
      const p = String(srv.planId || '').toLowerCase();
      return p === 'medio' || p === 'médio' || p === 'ilimitado';
    }
    const tenantKey = user.isOwner ? 'personal_owner' : user.id;
    const billing = canonicalBillingByTenant[tenantKey];
    if (!billing || !billing.serverValidated || isRevokedBillingStatus(billing.status)) return false;
    const plan = String(billing.planId || '').toLowerCase();
    return plan === 'médio' || plan === 'medio' || plan === 'ilimitado';
  }
  function hasFeature(feature) {
    if (isMedioOrHigher()) return true;
    return ['unlimited_goals', 'voice', 'advanced_charts', 'backup', 'webhook', 'history', 'alerts', 'notifications'].indexOf(feature) === -1;
  }
  function showUpgradeModal(featureLabel) { openModal({ title: '🔒 Recurso do Plano Médio', message: featureLabel + ' é exclusivo do Plano Médio (R$ 29,99/mês).', confirmText: 'Entendi' }); }
  function updatePlanLocksUI() {
    const badgeEl = el('goalsLimitBadge'); if (!badgeEl) return;
    if (isMedioOrHigher()) { badgeEl.textContent = 'Ilimitado'; badgeEl.className = 'rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300'; }
    else { badgeEl.textContent = (userData.goals || []).length + '/2 metas (Básico)'; badgeEl.className = 'rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300'; }
  }

  function hideAllScreens() { ['landingScreen', 'authScreen', 'pendingScreen', 'adminScreen', 'appScreen'].forEach((id) => { const n = el(id); if (n) { n.classList.add('hidden'); n.classList.remove('flex'); } }); }
  function showLandingScreen() { hideAllScreens(); el('landingScreen').classList.remove('hidden'); el('landingScreen').classList.add('flex'); }
  function showAuthScreen(mode) { hideAllScreens(); el('authScreen').classList.remove('hidden'); el('authScreen').classList.add('flex'); switchAuthTab(mode || 'login'); loadSavedCredentials(); }
  function setAuthBanner(msg, type) {
    const b = el('authBanner');
    if (!msg) { b.classList.add('hidden'); b.textContent = ''; return; }
    b.textContent = msg;
    b.className = 'mb-4 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ' + (type === 'warn' ? 'border-amber-500/40 bg-amber-500/15 text-amber-200' : 'border-red-500/40 bg-red-500/15 text-red-200');
  }
  function switchAuthTab(mode) {
    setAuthBanner(''); const isLogin = mode === 'login';
    el('loginForm').classList.toggle('hidden', !isLogin); el('signupForm').classList.toggle('hidden', isLogin);
    el('tabLoginBtn').className = isLogin ? 'rounded-xl bg-gradient-to-r from-emerald-600 to-blue-600 py-2.5 text-sm font-semibold text-white shadow transition' : 'rounded-xl py-2.5 text-sm font-semibold text-slate-400 transition hover:text-white';
    el('tabSignupBtn').className = !isLogin ? 'rounded-xl bg-gradient-to-r from-amber-500 to-emerald-600 py-2.5 text-sm font-semibold text-white shadow transition' : 'rounded-xl py-2.5 text-sm font-semibold text-slate-400 transition hover:text-white';
  }

  async function handleLogin(e) {
    e.preventDefault(); setAuthBanner('');
    const rawId = (el('loginIdentifier').value || '').trim(), rawPass = (el('loginPassword').value || '').trim();
    if (!rawId || !rawPass) { setAuthBanner('Preencha usuário/e-mail e senha.', 'error'); return; }
    if (rawId.includes('@') && typeof window.__zpAdminLoginFirebase === 'function') {
      try {
        const adminInfo = await window.__zpAdminLoginFirebase(rawId, rawPass);
        persistCredentialsIfChecked(rawId);
        session = { role: 'admin', userId: 'personal_owner', adminUid: adminInfo.uid, adminEmail: adminInfo.email, viewMode: 'admin', authType: 'firebase_admin' };
        saveSession(); renderScreen(); showToast('Bem-vindo ao Painel Admin do ZinPay!'); return;
      } catch (err) {}
    }
    loadState();
    if (typeof window.__zpCloudRefreshPublic === 'function') await window.__zpCloudRefreshPublic();
    const passHash = hashPass(rawPass), normalizedId = normalizeContact(rawId), digitsId = onlyDigits(rawId);
    const user = authState.users.find((u) => {
      if (!u.isOwner && !isMemberVisibleStatus(u.status)) return false;
      const c = normalizeContact(u.contact);
      return c === normalizedId || (digitsId.length >= 6 && (onlyDigits(c) === digitsId || onlyDigits(u.phone) === digitsId));
    });
    if (!user || user.passwordHash !== passHash) { setAuthBanner('Usuário ou senha incorretos.', 'error'); return; }
    if (user.status === 'blocked') { setAuthBanner('Sua conta está BLOQUEADA.', 'error'); return; }
    persistCredentialsIfChecked(rawId);
    session = { role: user.isOwner ? 'admin' : 'user', userId: user.id, viewMode: 'user' };
    saveSession(); renderScreen();
  }

  async function handleSignup(e) {
    e.preventDefault(); setAuthBanner('');
    const name = (el('regName').value || '').trim(), contact = (el('regContact').value || '').trim(), phone = (el('regPhone').value || '').trim();
    const phoneDigits = onlyDigits(phone), normalizedContact = normalizeContact(contact), pass = (el('regPassword').value || '').trim();
    if (!name || !normalizedContact || pass.length < 4) { setAuthBanner('Preencha todos os campos corretamente.', 'error'); return; }
    if (!isValidPhone(phone)) { setAuthBanner('Informe um celular válido com DDD/DDI.', 'error'); el('regPhone').focus(); return; }
    if (!el('regLgpdConsent')?.checked) { setAuthBanner('É necessário aceitar os Termos de Uso e a Política de Privacidade (LGPD).', 'error'); return; }
    if (typeof window.__zpCloudRefreshPublic === 'function') await window.__zpCloudRefreshPublic();
    if (authState.users.some((u) => normalizeContact(u.contact) === normalizedContact)) { setAuthBanner('Já existe uma conta com este e-mail/contato.', 'error'); return; }
    if (authState.users.some((u) => { const p = onlyDigits(u.phone); return p && (p === phoneDigits || p.slice(-11) === phoneDigits.slice(-11)); })) { setAuthBanner('Este celular já está cadastrado.', 'error'); return; }
    const otpInputVal = (el('regOtpInput')?.value || '').trim();
    const otpVerified = (otpVerifiedPhone === phoneDigits && phoneDigits.length > 0) || (otpCodeGenerated && otpInputVal === otpCodeGenerated);
    const newUser = { id: 'usr_' + uid(), name, contact: normalizedContact, phone: formatPhoneMask(phoneDigits), phoneVerified: !!otpVerified, lgpdConsent: { accepted: true, version: '2026-LGPD-v1', acceptedAt: Date.now() }, passwordHash: hashPass(pass), role: 'member', status: 'pending', plan: 'A definir pelo admin', planId: 'basico', provider: adminSettings.provider || 'asaas', providerRef: '', monthlyValue: 0, expiresAt: '', isOwner: false, updatedAt: Date.now() };
    authState.users.unshift(newUser); saveAuthState();
    if (typeof window.__zpCloudSavePublic === 'function') await window.__zpCloudSavePublic(buildPublicPayload());
    el('signupForm').reset(); otpCodeGenerated = ''; otpVerifiedPhone = ''; el('otpBox').classList.add('hidden');
    session = { role: 'user', userId: newUser.id, viewMode: 'user' }; saveSession(); renderScreen(); showToast('Cadastro criado e sincronizado na nuvem!');
  }

  function updateNotificationStatusUI() {
    const st = el('notifPermissionStatus'); if (!st) return;
    if (typeof Notification === 'undefined') st.textContent = 'Status: não suportado neste navegador';
    else if (Notification.permission === 'granted') st.textContent = 'Status: ativado no celular/navegador';
    else if (Notification.permission === 'denied') st.textContent = 'Status: bloqueado nas configurações';
    else st.textContent = 'Status: clique em Ativar para permitir';
  }
  function sendDeviceNotification(title, body, tag) { try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, tag: tag || 'zinpay-due' }); } catch (e) {} }
  function getSeenBroadcastIds() { if (!session?.userId) return []; try { const map = JSON.parse(safeGetItem(SEEN_BROADCASTS_KEY) || '{}'); return Array.isArray(map[session.userId]) ? map[session.userId] : []; } catch (e) { return []; } }
  function markAllBroadcastsAsSeen() {
    if (!session?.userId) return; const user = getCurrentUser();
    const ids = (adminSettings.broadcasts || []).filter((b) => isBroadcastForUser(b, user)).map((b) => b.id);
    try { const map = JSON.parse(safeGetItem(SEEN_BROADCASTS_KEY) || '{}'); map[session.userId] = ids; safeSetItem(SEEN_BROADCASTS_KEY, JSON.stringify(map)); } catch (e) {}
    updateUnreadBadgeUI();
  }
  function isBroadcastForUser(b, user) { if (!b || !user) return false; if (b.target === 'all') return true; if (b.target === 'active') return user.status === 'active' || user.isOwner; return b.target === user.id; }
  function formatBroadcastTargetLabel(target) { if (target === 'all') return 'Todos os usuários'; if (target === 'active') return 'Apenas ativos'; const u = authState.users.find((i) => i.id === target); return u ? u.name : target; }
  function updateUnreadBadgeUI() {
    const badge = el('notifUnreadBadge'); if (!badge) return; const user = getCurrentUser(); if (!user) { badge.classList.add('hidden'); return; }
    const seen = new Set(getSeenBroadcastIds());
    const unread = (adminSettings.broadcasts || []).filter((b) => isBroadcastForUser(b, user) && !seen.has(b.id)).length;
    if (unread > 0) { badge.textContent = String(unread); badge.classList.remove('hidden'); } else badge.classList.add('hidden');
  }
  function processIncomingBroadcasts(allowPush) {
    const user = getCurrentUser(); if (!user) return;
    const myBroadcasts = (adminSettings.broadcasts || []).filter((b) => isBroadcastForUser(b, user));
    updateUnreadBadgeUI();
    const latest = myBroadcasts[0], banner = el('appBroadcastBanner');
    if (banner) { if (latest && latest.id !== dismissedBannerBroadcastId) { el('appBroadcastBannerTitle').textContent = latest.title; el('appBroadcastBannerText').textContent = latest.text; banner.classList.remove('hidden'); } else banner.classList.add('hidden'); }
    if (!allowPush || !myBroadcasts.length) return;
    let log = {}; try { log = JSON.parse(safeGetItem(NOTIF_LOG_KEY) || '{}'); } catch (e) { log = {}; }
    let addedChat = false;
    myBroadcasts.slice().reverse().forEach((b) => {
      const key = 'bc_' + user.id + '_' + b.id; if (log[key]) return; log[key] = true; addedChat = true;
      userData.chat.push({ sender: 'bot', text: '📢 **' + b.title + '**: ' + b.text, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) });
      sendDeviceNotification('ZinPay — ' + b.title, b.text, key);
    });
    if (addedChat) { safeSetItem(NOTIF_LOG_KEY, JSON.stringify(log)); saveUserData(); renderChat(); }
  }
  function getBroadcastReceipt(broadcastId, userId) { return (broadcastReceipts[broadcastId] && broadcastReceipts[broadcastId][userId]) || null; }
  function exportUserBackupJSON() { userData.lastBackupAt = new Date().toISOString(); saveUserData(); updateLastBackupLabel(); const blob = new Blob([JSON.stringify(userData, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'zinpay_backup_' + todayISO() + '.json'; a.click(); }
  function updateLastBackupLabel() { const node = el('lastBackupLabel'); if (node) node.textContent = userData.lastBackupAt ? 'Último backup: ' + new Date(userData.lastBackupAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Último backup: ainda não realizado'; }

  function openBroadcastConfirmModal(broadcastId) {
    const user = getCurrentUser(), b = (adminSettings.broadcasts || []).find((i) => i.id === broadcastId); if (!user || !b) return;
    const existing = getBroadcastReceipt(b.id, user.id), dt = new Date(b.createdAt || Date.now()).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    openModal({
      title: '✅ Confirmar Leitura e Backup', message: 'Marque as duas confirmações abaixo.',
      bodyHTML: '<div class="rounded-xl border border-violet-500/30 bg-slate-950/70 p-3.5 text-xs space-y-1.5"><div class="flex justify-between"><strong class="text-sm text-white">' + escapeHTML(b.title) + '</strong><span class="text-[10px] text-slate-400">' + escapeHTML(dt) + '</span></div><p class="text-slate-300">' + escapeHTML(b.text) + '</p></div><label class="flex items-start gap-2.5 text-xs text-slate-200"><input id="confirmReadCheck" type="checkbox" ' + (existing ? 'checked' : '') + ' class="mt-0.5 h-4 w-4" /><span>Li e entendi esta atualização.</span></label><label class="flex items-start gap-2.5 text-xs text-slate-200"><input id="confirmBackupCheck" type="checkbox" ' + (existing?.backupConfirmed ? 'checked' : '') + ' class="mt-0.5 h-4 w-4" /><span>Já fiz o backup dos meus dados.</span></label>',
      confirmText: 'Confirmar',
      onConfirm: async function () {
        if (!el('confirmReadCheck')?.checked || !el('confirmBackupCheck')?.checked) { showToast('Marque ambas as confirmações.', 'error'); return false; }
        if (!broadcastReceipts[b.id]) broadcastReceipts[b.id] = {};
        broadcastReceipts[b.id][user.id] = { userId: user.id, name: user.name, phone: user.phone || '', confirmedAt: Date.now(), backupConfirmed: true };
        markAllBroadcastsAsSeen(); publicUpdatedAt = Date.now();
        if (typeof window.__zpCloudSavePublic === 'function') await window.__zpCloudSavePublic(buildPublicPayload());
        showToast('Leitura e backup confirmados!'); return true;
      }
    });
  }
  window.__zpOpenBroadcastConfirm = openBroadcastConfirmModal;

  function openNotificationsModal() {
    const user = getCurrentUser(); if (!user) return;
    const myBroadcasts = (adminSettings.broadcasts || []).filter((b) => isBroadcastForUser(b, user));
    const bodyHTML = myBroadcasts.length ? '<div class="max-h-72 space-y-2.5 overflow-y-auto">' + myBroadcasts.map((b) => {
      const receipt = getBroadcastReceipt(b.id, user.id);
      return '<div class="rounded-xl border border-violet-500/30 bg-slate-950/70 p-3 text-xs space-y-1.5"><strong class="text-white">' + escapeHTML(b.title) + '</strong><p class="text-slate-300">' + escapeHTML(b.text) + '</p><button type="button" onclick="window.__zpOpenBroadcastConfirm(\'' + b.id + '\')" class="rounded-lg bg-gradient-to-r from-emerald-500 to-blue-600 px-2.5 py-1 text-[10px] font-bold text-white">' + (receipt ? 'Ver Confirmação' : 'Confirmar Leitura e Backup') + '</button></div>';
    }).join('') + '</div>' : '<div class="rounded-xl border border-slate-800 p-5 text-center text-xs text-slate-400">Nenhuma atualização recebida.</div>';
    openModal({ title: '🔔 Notificações e Atualizações', message: 'Confirme leitura e backup.', bodyHTML, confirmText: 'Fechar' });
  }

  function checkInstallmentAlerts(allowPushChat) {
    const today = todayISO(); let dueCount = 0; const dueItems = [];
    (userData.installments || []).forEach((plan) => (plan.schedule || []).forEach((it) => { if (!it.paid && it.dueDate <= today) { dueCount++; dueItems.push({ plan, item: it }); } }));
    const banner = el('dueInstallmentsBanner');
    if (banner) { if (dueCount > 0) { el('dueInstallmentsText').textContent = '⚠️ Você tem ' + dueCount + ' parcela(s) vencendo hoje ou atrasada(s)!'; banner.classList.remove('hidden'); } else banner.classList.add('hidden'); }
    if (!allowPushChat || !dueItems.length) return;
    let log = {}; try { log = JSON.parse(safeGetItem(NOTIF_LOG_KEY) || '{}'); } catch (e) { log = {}; }
    let addedAny = false;
    dueItems.forEach((entry) => {
      const key = (session?.userId || 'u') + '_' + entry.item.id + '_' + today; if (log[key]) return; log[key] = true; addedAny = true;
      userData.chat.push({ sender: 'bot', text: '⚠️ Parcela vencendo: **' + entry.plan.desc + '** (' + entry.item.number + '/' + entry.plan.count + ').', time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) });
      sendDeviceNotification('ZinPay — Parcela vencendo', entry.plan.desc, key);
    });
    if (addedAny) { safeSetItem(NOTIF_LOG_KEY, JSON.stringify(log)); saveUserData(); renderChat(); }
  }

  function logout() {
    const wasAdminFirebase = session && session.authType === 'firebase_admin';
    session = null; saveSession();
    if (wasAdminFirebase && typeof window.__zpAdminLogoutFirebase === 'function') window.__zpAdminLogoutFirebase();
    showLandingScreen();
  }

  function renderPendingScreen(user) {
    if (typeof window.__zpCloudRefreshPublic === 'function' && !window.__zpPendingRefreshing) {
      window.__zpPendingRefreshing = true; window.__zpCloudRefreshPublic().finally(() => { window.__zpPendingRefreshing = false; });
    }
    const statusMap = {
      past_due: ['Em Carência (past_due)', 'Pagamento em atraso — regularize antes do fim da carência'],
      suspended: ['Suspensa (suspended)', 'Assinatura suspensa após carência'],
      canceled: ['Cancelada (canceled)', 'Assinatura cancelada'],
      refunded: ['Estornada (refunded)', 'Pagamento estornado — acesso revogado'],
      expired: ['Expirada (expired)', 'Ciclo encerrado — renovação necessária'],
      pending: ['Pendente de Ativação', 'Aguardando confirmação do gateway']
    };
    const stInfo = statusMap[user.status] || statusMap.pending;
    el('pendingStatusBadge').textContent = stInfo[0];
    el('pendingTitle').textContent = stInfo[0];
    el('pendingSubtitle').textContent = stInfo[1];
    el('pendingUserName').textContent = user.name;
    el('pendingUserContact').textContent = user.contact;
    el('pendingUserPhone').textContent = user.phone || 'Não informado';
    el('pendingUserPlan').textContent = user.plan || 'A definir pelo admin';
    el('pendingProviderRef').textContent = (user.provider || 'gateway') + (user.providerRef ? ' • ' + user.providerRef : '');
    el('pendingPixKey').textContent = adminSettings.pixKey || 'pix@zinpay.app';
    const phone = onlyDigits(adminSettings.whatsapp || '5583999990000');
    el('pendingWhatsappLink').href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent('Olá! Preciso de ajuda com minha assinatura ZinPay (' + user.contact + ').');
  }

  function getStatusBadgeHTML(user) {
    const badges = {
      active: 'bg-emerald-500/15 text-emerald-300',
      past_due: 'bg-amber-500/15 text-amber-300',
      suspended: 'bg-rose-500/15 text-rose-300',
      canceled: 'bg-slate-700 text-slate-200',
      refunded: 'bg-purple-500/20 text-purple-200',
      expired: 'bg-rose-500/15 text-rose-300',
      blocked: 'bg-red-500/15 text-red-300',
      revoked: 'bg-rose-500/15 text-rose-300',
      pending: 'bg-amber-500/15 text-amber-300'
    };
    const cls = badges[user.status] || badges.pending;
    return '<span class="rounded-full px-2.5 py-0.5 text-[10px] font-bold ' + cls + '">' + escapeHTML(user.status || 'pending') + '</span>';
  }

  function daysUntilDate(iso) { if (!iso) return 9999; return Math.round((new Date(iso + 'T00:00:00').getTime() - new Date(todayISO() + 'T00:00:00').getTime()) / 86400000); }

  function renderBackendPipelineConsole() {
    const sel = el('whTargetUserSelect');
    if (sel) {
      const prev = sel.value;
      const clients = authState.users.filter((u) => !u.isOwner && isMemberVisibleStatus(u.status));
      sel.innerHTML = clients.map((u) => '<option value="' + u.id + '">' + escapeHTML(u.name) + ' (' + escapeHTML(u.status) + ')</option>').join('') || '<option value="">Nenhum cliente</option>';
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    }
    const cronEl = el('cronLastRunText');
    if (cronEl) cronEl.textContent = adminSettings.lastCronRunAt ? 'Última execução: ' + new Date(adminSettings.lastCronRunAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Última execução: nunca';
    const events = Object.values(adminSettings.webhookEvents || {}).sort((a, b) => (b.processedAt || 0) - (a.processedAt || 0));
    el('webhookEventsCount').textContent = String(events.length);
    el('webhookEventsList').innerHTML = events.map((ev) => '<div class="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5"><span class="truncate font-mono text-emerald-300">' + escapeHTML(ev.eventId) + '</span><span class="text-[10px] text-slate-400">' + escapeHTML(ev.provider + ':' + ev.status) + '</span></div>').join('') || '<div class="py-4 text-center text-slate-500">Nenhum evento processado.</div>';
  }

  function renderAdminBroadcastControls() {
    const sel = el('adminBroadcastTarget');
    if (sel) {
      const prevVal = sel.value || 'all';
      const userOptions = authState.users.filter((u) => u.isOwner || isMemberVisibleStatus(u.status)).map((u) => '<option value="' + u.id + '">' + escapeHTML(u.name) + ' (' + escapeHTML(u.phone || u.contact) + ')</option>').join('');
      sel.innerHTML = '<option value="all">Todos os usuários</option><option value="active">Apenas ativos</option>' + userOptions;
      sel.value = Array.from(sel.options).some((o) => o.value === prevVal) ? prevVal : 'all';
    }
    const list = Array.isArray(adminSettings.broadcasts) ? adminSettings.broadcasts : [];
    el('adminBroadcastHistory').innerHTML = list.map((b) => {
      const dt = new Date(b.createdAt || Date.now()).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      const recList = Object.values((broadcastReceipts && broadcastReceipts[b.id]) || {});
      return '<div class="rounded-xl border border-slate-800 bg-slate-900 p-3 space-y-1"><div class="flex justify-between"><strong class="text-white">' + escapeHTML(b.title) + '</strong><span class="text-[10px] text-slate-400">' + escapeHTML(dt) + '</span></div><p class="text-slate-300">' + escapeHTML(b.text) + '</p><div class="text-[10px] text-violet-300">Para: ' + escapeHTML(formatBroadcastTargetLabel(b.target)) + ' • ✅ ' + recList.length + '</div></div>';
    }).join('') || '<div class="py-6 text-center text-slate-500">Nenhuma mensagem enviada ainda.</div>';
  }

  function renderAdminAuditLog() {
    const logs = Array.isArray(adminSettings.auditLogs) ? adminSettings.auditLogs : [];
    el('adminAuditCount').textContent = logs.length + ' registros';
    el('adminAuditLog').innerHTML = logs.map((l) => {
      const dt = new Date(l.createdAt || l.at || Date.now()).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      return '<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2"><span class="text-slate-200">' + escapeHTML(l.action + ' → ' + l.targetId + (l.sourceEventId ? ' [' + l.sourceEventId + ']' : '')) + '</span><span class="text-[10px] text-slate-400">' + escapeHTML(dt) + '</span></div>';
    }).join('') || '<div class="py-4 text-center text-slate-500">Nenhuma ação registrada ainda.</div>';
  }

  function renderAdminPanel() {
    el('adminGatewayProviderInput').value = adminSettings.provider || 'asaas';
    el('adminPixInput').value = adminSettings.pixKey || '';
    el('adminWhatsappInput').value = adminSettings.whatsapp || '';
    el('adminGatewayUrlInput').value = adminSettings.gatewayUrl || '';
    renderBackendPipelineConsole(); renderAdminBroadcastControls(); renderAdminAuditLog();

    const users = authState.users.filter((u) => u.isOwner || isMemberVisibleStatus(u.status));
    const clients = users.filter((u) => !u.isOwner);
    const expiring = clients.filter((u) => u.status === 'active' && u.expiresAt && daysUntilDate(u.expiresAt) <= 3);

    el('adminStatTotal').textContent = String(users.length);
    el('adminStatActive').textContent = String(clients.filter((u) => u.status === 'active').length);
    el('adminStatPending').textContent = String(clients.filter((u) => u.status === 'pending' || u.status === 'past_due').length);
    el('adminStatExpiring').textContent = String(expiring.length);
    el('adminStatMRR').textContent = formatBRLRaw(clients.filter((u) => u.status === 'active').reduce((s, u) => s + (Number(u.monthlyValue) || 0), 0));

    const expBanner = el('adminExpiringBanner');
    if (expiring.length > 0) {
      expBanner.classList.remove('hidden');
      el('adminExpiringChips').innerHTML = expiring.map((u) => '<button type="button" onclick="window.__zpAdmin(\'renew30\',\'' + u.id + '\')" class="rounded-lg bg-rose-500 px-2.5 py-1 text-[11px] font-bold text-white">' + escapeHTML(u.name) + ' • Renovar +30d</button>').join('');
    } else expBanner.classList.add('hidden');

    const q = (el('adminSearchInput').value || '').trim().toLowerCase();
    const filtered = users.filter((u) => !q || String(u.name).toLowerCase().includes(q) || String(u.contact).toLowerCase().includes(q) || String(u.phone || '').toLowerCase().includes(q));

    el('adminUsersBody').innerHTML = filtered.map((u) => {
      const actions = u.isOwner ? '<span class="text-[11px] font-semibold text-emerald-400">Conta Principal</span>' :
        '<div class="flex flex-wrap gap-1.5">' +
          '<button type="button" onclick="window.__zpAdmin(\'renew30\',\'' + u.id + '\')" class="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300">+30d</button>' +
          '<button type="button" onclick="window.__zpAdmin(\'plan\',\'' + u.id + '\')" class="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200">Plano</button>' +
          '<button type="button" onclick="window.__zpAdmin(\'toggleBlock\',\'' + u.id + '\')" class="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300">' + (u.status === 'blocked' ? 'Reativar' : 'Bloquear') + '</button>' +
          '<button type="button" onclick="window.__zpAdmin(\'delete\',\'' + u.id + '\')" class="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-300">Soft Delete</button>' +
        '</div>';
      const refCell = escapeHTML((u.provider || '—') + (u.providerRef ? ' • ' + u.providerRef : ''));
      const dateCell = u.status === 'past_due' && u.graceUntil ? 'Grace: ' + formatDateBR(u.graceUntil) : (u.expiresAt ? formatDateBR(u.expiresAt) : '—');
      return '<tr><td class="px-4 py-3 font-semibold text-white">' + escapeHTML(u.name) + '</td><td class="px-4 py-3 text-slate-300">' + escapeHTML(u.contact) + '</td><td class="px-4 py-3 text-emerald-400">' + escapeHTML(u.phone || '—') + '</td><td class="px-4 py-3">' + getStatusBadgeHTML(u) + '</td><td class="px-4 py-3 text-slate-200">' + escapeHTML(u.plan) + '</td><td class="px-4 py-3 font-mono text-[11px] text-slate-300">' + refCell + '</td><td class="px-4 py-3 text-slate-300">' + dateCell + '</td><td class="px-4 py-3">' + actions + '</td></tr>';
    }).join('');
  }

  window.__zpAdmin = function (action, userId) {
    const user = authState.users.find((u) => u.id === userId); if (!user) return;
    const beforeSnap = { status: user.status, plan: user.plan, planId: user.planId, expiresAt: user.expiresAt, graceUntil: user.graceUntil || null };
    if (action === 'renew30') {
      const baseDate = (user.expiresAt && user.expiresAt >= todayISO()) ? new Date(user.expiresAt + 'T12:00:00') : new Date();
      baseDate.setDate(baseDate.getDate() + 30);
      user.status = 'active'; user.graceUntil = null; user.expiresAt = baseDate.toISOString().split('T')[0]; user.updatedAt = Date.now();
      invokeBackendWritePipeline({ endpoint: 'callable.billing.renew', beforeSnap, afterSnap: { status: user.status, planId: user.planId, expiresAt: user.expiresAt }, user });
      renderAdminPanel(); showToast('Assinatura renovada (+30d)!'); return;
    }
    if (action === 'plan') {
      const opts = PLAN_PRESETS.map((p) => '<option value="' + p.name + '|' + p.price + '|' + p.planId + '" ' + (user.plan === p.name ? 'selected' : '') + '>' + p.name + ' — ' + formatBRLRaw(p.price) + '/mês</option>').join('');
      openModal({
        title: 'Alterar Plano — ' + user.name, message: 'Escolha o plano:',
        bodyHTML: '<select id="admPresetSel" class="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white">' + opts + '</select>',
        confirmText: 'Salvar',
        onConfirm: function () {
          const parts = el('admPresetSel').value.split('|');
          user.plan = parts[0]; user.monthlyValue = parseFloat(parts[1]) || 14.99; user.planId = parts[2] || 'basico'; user.updatedAt = Date.now();
          invokeBackendWritePipeline({ endpoint: 'callable.billing.change_plan', beforeSnap, afterSnap: { planId: user.planId }, user });
          renderAdminPanel(); showToast('Plano atualizado!');
        }
      });
    } else if (action === 'toggleBlock') {
      user.status = user.status === 'blocked' ? 'active' : 'blocked'; user.updatedAt = Date.now();
      invokeBackendWritePipeline({ endpoint: 'callable.member.toggle_block', beforeSnap, afterSnap: { status: user.status }, user });
      renderAdminPanel();
    } else if (action === 'delete') {
      openModal({
        title: 'Soft Delete — ' + user.name, message: 'Executa soft delete + auditoria append-only.', confirmText: 'Confirmar',
        onConfirm: function () {
          user.status = 'deleted'; user.deletedAt = Date.now(); user.updatedAt = Date.now();
          invokeBackendWritePipeline({ endpoint: 'callable.member.soft_delete', beforeSnap, afterSnap: { status: 'deleted' }, user });
          authState.users = authState.users.filter((u) => u.id !== userId); safeRemoveItem(DATA_PREFIX + userId); saveAuthState(); renderAdminPanel();
        }
      });
    }
  };

  function getAllTransactions() { return (userData.transactions || []).concat(userData.transactionsHistory || []); }
  function getTotals() {
    const curMonth = currentMonthISO(); let totalInc = 0, totalExp = 0, monthInc = 0, monthExp = 0;
    getAllTransactions().forEach((tx) => { const val = Number(tx.amount) || 0; const isMonth = tx.date && tx.date.startsWith(curMonth); if (tx.type === 'income') { totalInc += val; if (isMonth) monthInc += val; } else { totalExp += val; if (isMonth) monthExp += val; } });
    return { balance: totalInc - totalExp, monthInc, monthExp, savingsRate: monthInc > 0 ? Math.round(((monthInc - monthExp) / monthInc) * 100) : 0 };
  }
  function renderClosingSummary() {
    const curM = currentMonthISO(), prevM = prevMonthISO(); el('closingMonthLabel').textContent = 'Mês ' + curM;
    const t = getTotals(), surplus = t.monthInc - t.monthExp;
    el('closingSurplusValue').textContent = (surplus >= 0 ? '+' : '') + formatBRL(surplus);
    el('closingSurplusValue').className = 'mt-1 text-lg font-extrabold ' + (surplus >= 0 ? 'text-emerald-400' : 'text-red-400');
    el('closingSurplusHint').textContent = surplus >= 0 ? 'Saldo positivo no mês' : 'Déficit no mês';
    const catTotals = {}; let prevExp = 0;
    getAllTransactions().forEach((tx) => { const val = Number(tx.amount) || 0; if (tx.type === 'expense' && tx.date?.startsWith(curM)) catTotals[tx.category || 'Outros'] = (catTotals[tx.category || 'Outros'] || 0) + val; if (tx.type === 'expense' && tx.date?.startsWith(prevM)) prevExp += val; });
    const entries = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
    if (entries.length) { el('closingTopCategory').textContent = entries[0][0]; el('closingTopCategoryVal').textContent = formatBRL(entries[0][1]); } else { el('closingTopCategory').textContent = '—'; el('closingTopCategoryVal').textContent = formatBRL(0); }
    if (prevExp > 0) { const diffPct = Math.round(((t.monthExp - prevExp) / prevExp) * 100); el('closingPrevCompare').textContent = (diffPct >= 0 ? '+' : '') + diffPct + '%'; el('closingPrevCompareHint').textContent = 'Anterior: ' + formatBRL(prevExp); } else { el('closingPrevCompare').textContent = '—'; el('closingPrevCompareHint').textContent = 'Sem base do mês anterior'; }
  }
  function renderBudgets() {
    const curM = currentMonthISO(), spentByCat = {};
    getAllTransactions().forEach((tx) => { if (tx.type === 'expense' && tx.date?.startsWith(curM)) { const c = tx.category || 'Outros'; spentByCat[c] = (spentByCat[c] || 0) + Number(tx.amount || 0); } });
    const budgets = userData.budgets || {}, cards = [], alertKeys = [];
    EXPENSE_CATEGORIES.forEach((cat) => {
      const limit = Number(budgets[cat] || 0); if (!(limit > 0)) return;
      const spent = Number(spentByCat[cat] || 0), pct = Math.min(150, Math.round((spent / limit) * 100)), barPct = Math.min(100, pct);
      let barColor = 'bg-emerald-500', statusLabel = pct + '%';
      if (pct >= 100) { barColor = 'bg-red-500'; statusLabel = pct + '% • Estourado!'; alertKeys.push(cat + ':100'); } else if (pct >= 80) { barColor = 'bg-amber-500'; statusLabel = pct + '% • Atenção'; alertKeys.push(cat + ':80'); }
      cards.push('<div class="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs space-y-2"><div class="flex justify-between"><strong class="text-white">' + escapeHTML(cat) + '</strong><span>' + statusLabel + '</span></div><div class="h-2 w-full overflow-hidden rounded-full bg-slate-800"><div class="h-full ' + barColor + '" style="width:' + barPct + '%"></div></div><div class="flex justify-between text-[11px] text-slate-400"><span>Gasto: ' + formatBRL(spent) + '</span><span>Teto: ' + formatBRL(limit) + '</span></div></div>');
    });
    const budgetBox = el('budgetAlertsBox');
    if (budgetBox) { if (cards.length) { budgetBox.classList.remove('hidden'); el('dashboardBudgetBars').innerHTML = cards.join(''); } else budgetBox.classList.add('hidden'); }
    if (el('budgetsList')) el('budgetsList').innerHTML = cards.join('') || '<div class="text-xs text-slate-500">Defina um limite acima.</div>';
    const keyStr = curM + '|' + alertKeys.sort().join(',');
    if (alertKeys.length && keyStr !== lastBudgetAlertKey) { lastBudgetAlertKey = keyStr; showToast('⚠️ Alerta de orçamento: ' + alertKeys.join(', '), 'info'); }
  }
  function renderRecurringBills() {
    const bills = Array.isArray(userData.recurringBills) ? userData.recurringBills : [];
    el('recurringList').innerHTML = bills.map((b) => '<div class="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs space-y-2"><div class="flex justify-between"><strong class="text-white">' + escapeHTML(b.desc) + '</strong><span class="rounded-full bg-slate-800 px-2 py-0.5 text-[10px]">Dia ' + (b.day || 10) + '</span></div><div class="flex justify-between"><span class="text-slate-400">' + escapeHTML(b.category || 'Outros') + '</span><strong class="text-red-400">' + formatBRL(b.amount) + '</strong></div><div class="flex justify-end"><button type="button" onclick="window.__zpDeleteRecurring(\'' + b.id + '\')" class="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[10px] font-bold text-red-300">Excluir</button></div></div>').join('') || '<div class="text-xs text-slate-500">Nenhuma conta fixa cadastrada.</div>';
  }
  window.__zpDeleteRecurring = (id) => { userData.recurringBills = (userData.recurringBills || []).filter((b) => b.id !== id); saveUserData(); renderRecurringBills(); };

  function renderDashboard() {
    const t = getTotals();
    el('headerBalance').textContent = formatBRL(t.balance); el('kpiBalance').textContent = formatBRL(t.balance);
    el('kpiIncome').textContent = formatBRL(t.monthInc); el('kpiExpense').textContent = formatBRL(t.monthExp); el('kpiSavings').textContent = t.savingsRate + '%';
    renderClosingSummary(); renderBudgets();
    const canSeeCharts = hasFeature('advanced_charts');
    el('advancedChartsGrid').classList.toggle('hidden', !canSeeCharts); el('advancedChartsLock').classList.toggle('hidden', canSeeCharts);
    if (!canSeeCharts || typeof Chart === 'undefined') return;
    try {
      const months = [], now = new Date();
      for (let i = 5; i >= 0; i--) months.push(new Date(now.getFullYear(), now.getMonth() - i, 1).toISOString().slice(0, 7));
      const incData = months.map((m) => getAllTransactions().filter((tx) => tx.type === 'income' && tx.date?.startsWith(m)).reduce((s, tx) => s + Number(tx.amount || 0), 0));
      const expData = months.map((m) => getAllTransactions().filter((tx) => tx.type === 'expense' && tx.date?.startsWith(m)).reduce((s, tx) => s + Number(tx.amount || 0), 0));
      if (barChartInstance) barChartInstance.destroy();
      barChartInstance = new Chart(el('barChart').getContext('2d'), { type: 'bar', data: { labels: months, datasets: [{ label: 'Receitas', data: incData, backgroundColor: '#10b981', borderRadius: 6 }, { label: 'Despesas', data: expData, backgroundColor: '#ef4444', borderRadius: 6 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: '#cbd5e1' } } }, scales: { x: { ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' } }, y: { ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' } } } } });
      const catMap = {}; getAllTransactions().filter((tx) => tx.type === 'expense').forEach((tx) => { catMap[tx.category] = (catMap[tx.category] || 0) + Number(tx.amount || 0); });
      const labels = Object.keys(catMap);
      if (doughnutChartInstance) doughnutChartInstance.destroy();
      if (!labels.length) el('doughnutEmpty').classList.remove('hidden');
      else { el('doughnutEmpty').classList.add('hidden'); doughnutChartInstance = new Chart(el('doughnutChart').getContext('2d'), { type: 'doughnut', data: { labels, datasets: [{ data: Object.values(catMap), backgroundColor: ['#f97316', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#10b981', '#64748b'], borderWidth: 0 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { color: '#cbd5e1', font: { size: 11 } } } } } }); }
    } catch (e) {}
  }

  function parseAmount(text) { const c = String(text || '').replace(/r\$\s*/gi, ''); const br = c.match(/\b(\d{1,3}(?:\.\d{3})*,\d{1,2})\b/); if (br) return parseFloat(br[1].replace(/\./g, '').replace(',', '.')); const n = c.match(/\b(\d+(?:,\d{1,2})?)\b/); return n ? parseFloat(n[1].replace(',', '.')) : null; }
  function guessCategory(text, type) { if (type === 'income') return 'Salário/Receita'; const t = String(text || '').toLowerCase(); if (/mercado|almo[cç]o|jantar|lanche|ifood|caf[eé]/.test(t)) return 'Alimentação'; if (/aluguel|luz|energia|[aá]gua|internet|casa/.test(t)) return 'Moradia'; if (/uber|99|gasolina|[oô]nibus|carro/.test(t)) return 'Transporte'; if (/cinema|jogo|bar|lazer/.test(t)) return 'Lazer'; if (/farm[aá]cia|m[eé]dico|sa[uú]de/.test(t)) return 'Saúde'; return 'Outros'; }
  function addChatMessage(sender, text) { userData.chat.push({ sender, text, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) }); if (userData.chat.length > 80) userData.chat = userData.chat.slice(-80); saveUserData(); renderChat(); }
  function processChatMessage(rawText) {
    const text = String(rawText || '').trim(); if (!text) return; addChatMessage('user', text);
    const low = text.toLowerCase(), totals = getTotals();
    if (/desfazer/.test(low)) { if (!userData.transactions.length) { addChatMessage('bot', 'Não há lançamentos para desfazer.'); return; } const r = userData.transactions.shift(); saveUserData(); refreshAllFinancialUI(); addChatMessage('bot', '🗑️ Desfeito: **' + r.desc + '** (' + formatBRLRaw(r.amount) + ').'); return; }
    if (/^(saldo|resumo)\b/.test(low)) { addChatMessage('bot', '📊 Saldo: **' + formatBRLRaw(totals.balance) + '** | Receitas: **' + formatBRLRaw(totals.monthInc) + '** | Despesas: **' + formatBRLRaw(totals.monthExp) + '**.'); return; }
    const amount = parseAmount(text);
    if (amount && amount > 0) { const isIncome = /\b(recebi|ganhei|sal[aá]rio|entrada|entrou)\b/.test(low); const type = isIncome ? 'income' : 'expense'; const cat = guessCategory(text, type); userData.transactions.unshift({ id: 'tx_' + uid(), type, desc: text.slice(0, 50), amount, category: cat, date: todayISO() }); saveUserData(); refreshAllFinancialUI(); addChatMessage('bot', (isIncome ? '✅ Receita' : '💸 Despesa') + ' registrada: **' + formatBRLRaw(amount) + '** (' + cat + ').'); return; }
    addChatMessage('bot', 'Não entendi o valor. Tente *"Gastei 50 no mercado"* ou *"saldo"*.');
  }
  function renderChat() {
    const box = el('chatMessages');
    box.innerHTML = (userData.chat || []).map((m) => '<div class="flex flex-col ' + (m.sender === 'user' ? 'items-end' : 'items-start') + '"><div class="max-w-[85%] px-4 py-2.5 text-xs ' + (m.sender === 'user' ? 'rounded-2xl rounded-tr-sm bg-gradient-to-r from-emerald-600 to-blue-600 text-white' : 'rounded-2xl rounded-tl-sm border border-slate-700 bg-slate-800 text-slate-100') + '">' + escapeHTML(m.text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>') + '</div><span class="mt-1 text-[10px] text-slate-500">' + escapeHTML(m.time || '') + '</span></div>').join('');
    box.scrollTop = box.scrollHeight;
    el('chatRecentList').innerHTML = (userData.transactions || []).slice(0, 5).map((tx) => '<div class="flex justify-between gap-2 border-b border-slate-800 pb-2"><span class="truncate text-slate-200">' + escapeHTML(tx.desc) + '</span><strong class="' + (tx.type === 'income' ? 'text-emerald-400' : 'text-red-400') + '">' + (tx.type === 'income' ? '+' : '-') + formatBRL(tx.amount) + '</strong></div>').join('') || '<div class="text-slate-500">Sem lançamentos.</div>';
  }
  function renderTransactions() {
    const q = (el('txSearchInput').value || '').trim().toLowerCase(), typeF = el('txTypeFilter').value, catF = el('txCategoryFilter').value;
    const rows = (userData.transactions || []).filter((tx) => (typeF === 'all' || tx.type === typeF) && (catF === 'all' || tx.category === catF) && (!q || String(tx.desc || '').toLowerCase().includes(q)));
    el('txTableBody').innerHTML = rows.map((tx) => '<tr><td class="px-4 py-3 text-slate-400">' + formatDateBR(tx.date) + '</td><td class="px-4 py-3 font-semibold text-white">' + escapeHTML(tx.desc) + '</td><td class="px-4 py-3"><span class="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[10px]">' + escapeHTML(tx.category) + '</span></td><td class="px-4 py-3 text-right font-bold ' + (tx.type === 'income' ? 'text-emerald-400' : 'text-red-400') + '">' + (tx.type === 'income' ? '+' : '-') + formatBRL(tx.amount) + '</td><td class="px-4 py-3 text-center"><button type="button" onclick="window.__zpDeleteTx(\'' + tx.id + '\')" class="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[10px] font-bold text-red-300">Excluir</button></td></tr>').join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500">Nenhuma transação encontrada.</td></tr>';
    const archivedCount = Number.isFinite(Number(userData.archivedTxCount)) ? Math.max(Number(userData.archivedTxCount), (userData.transactionsHistory || []).length) : (userData.transactionsHistory || []).length;
    el('txHistoryCountBadge').textContent = String(archivedCount);
  }
  window.__zpDeleteTx = (id) => { userData.transactions = (userData.transactions || []).filter((tx) => tx.id !== id); userData.transactionsHistory = (userData.transactionsHistory || []).filter((tx) => tx.id !== id); saveUserData(); refreshAllFinancialUI(); };
  window.__zpClearAllTransactions = () => { openModal({ title: 'Apagar Todas as Transações', message: 'Isso apagará todas as receitas e despesas.', confirmText: 'Apagar tudo', onConfirm: () => { userData.transactions = []; userData.transactionsHistory = []; saveUserData(); refreshAllFinancialUI(); } }); };

  function renderInstallments() {
    const plans = userData.installments || []; let openTotal = 0;
    plans.forEach((p) => (p.schedule || []).forEach((it) => { if (!it.paid) openTotal += Number(it.amount || 0); }));
    el('installmentsSummaryText').textContent = formatBRL(openTotal) + ' em aberto';
    const today = todayISO();
    const cards = plans.map((plan) => {
      const items = (plan.schedule || []).filter((item) => instFilterMode === 'paid' ? !!item.paid : (instFilterMode === 'due_overdue' ? (!item.paid && item.dueDate <= today) : true));
      if (!items.length && instFilterMode !== 'all') return '';
      return '<div class="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-2"><div class="flex justify-between"><div><div class="text-sm font-bold text-white">' + escapeHTML(plan.desc) + '</div><div class="text-[11px] text-slate-400">Total: ' + formatBRL(plan.total) + ' • ' + plan.count + 'x</div></div><button type="button" onclick="window.__zpDeleteInstallmentPlan(\'' + plan.id + '\')" class="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[10px] font-bold text-red-300">Remover</button></div><div class="space-y-1.5">' + items.map((item) => '<div class="flex justify-between items-center rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs"><span><strong>' + item.number + '/' + plan.count + '</strong> ' + formatDateBR(item.dueDate) + '</span><div class="flex items-center gap-3"><strong>' + formatBRL(item.amount) + '</strong>' + (item.paid ? '<span class="text-emerald-400">Pago</span>' : '<button type="button" onclick="window.__zpPayInstallment(\'' + plan.id + '\',\'' + item.id + '\')" class="rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white">Confirmar</button>') + '</div></div>').join('') + '</div></div>';
    }).filter(Boolean).join('');
    el('installmentsList').innerHTML = cards || '<div class="rounded-xl border border-slate-800 p-6 text-center text-xs text-slate-500">Nenhuma parcela encontrada.</div>';
    el('installmentsHistoryBadge').textContent = String((userData.installmentsHistory || []).length);
    checkInstallmentAlerts(true);
  }
  window.__zpPayInstallment = (planId, itemId) => { const plan = (userData.installments || []).find((p) => p.id === planId); const item = plan?.schedule?.find((i) => i.id === itemId); if (!item || item.paid) return; item.paid = true
