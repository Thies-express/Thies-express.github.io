    // Sécurité : repli d'image délégué (les attributs onerror inline sont bloqués par la CSP)
    document.addEventListener('error', function (event) {
      const target = event.target;
      if (target && target.tagName === 'IMG' && target.dataset) {
        const fallback = target.dataset.fallback;
        if (fallback) {
          target.removeAttribute('data-fallback');
          target.src = fallback;
        }
      }
    }, true);

    (function () {
      const STORAGE_ADS_KEY = 'thies_express_ads_v2';
      const STORAGE_ACCOUNT_KEY = 'thies_express_account_v1';
      const STORAGE_USERS_KEY = 'thies_express_users_v1';
      const STORAGE_TRAFFIC_KEY = 'thies_express_traffic_v1';
      const STORAGE_ADMIN_CREDS_KEY = 'thies_express_admin_creds_v1';
      const STORAGE_SAVED_SEARCHES_KEY = 'thiesExpressSavedSearches';

      // Migration unique : copie les anciennes clés « expat_thies_* »
      // vers les nouvelles clés « thies_express_* » avant tout chargement,
      // pour ne perdre ni les annonces en cache ni la session admin.
      try {
        [
          ['expat_thies_ads_v2', STORAGE_ADS_KEY],
          ['expat_thies_account_v1', STORAGE_ACCOUNT_KEY],
          ['expat_thies_users_v1', STORAGE_USERS_KEY],
          ['expat_thies_traffic_v1', STORAGE_TRAFFIC_KEY],
          ['expat_thies_admin_creds_v1', STORAGE_ADMIN_CREDS_KEY],
          ['expatThiesSavedSearches', STORAGE_SAVED_SEARCHES_KEY]
        ].forEach(([legacyKey, newKey]) => {
          const legacyValue = localStorage.getItem(legacyKey);
          if (legacyValue !== null && localStorage.getItem(newKey) === null) {
            localStorage.setItem(newKey, legacyValue);
          }
          localStorage.removeItem(legacyKey);
        });
      } catch (err) { /* localStorage indisponible : on continue sans migration */ }
      const SB_URL = 'https://dsdcofgwbnmafziwnytc.supabase.co';
      const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRzZGNvZmd3Ym5tYWZ6aXdueXRjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2NjY1MzQsImV4cCI6MjExMzI0MjUzNH0.EW_1BugV3ArVFHb-F-sLrSB1LSqcpAdzoS8FCEwZZEw';
      const AUTH_SESSION_KEY = 'thies_express_auth_session';

      // ===== Photos via Cloudflare Worker + R2 (réduit l'egress Supabase) =====
      const PHOTO_WORKER_URL = 'https://thies-photos.gocheikh1.workers.dev';
      const PHOTO_SECRET = '92f303491f915369dff84fcbbed8f286521047b4e9769bf6';
      const PHOTO_PUBLIC_BASE = 'https://pub-528bc54840df41e58030365f74bbb884.r2.dev';

      // ===== Helpers partagés =====
      // Normalise un numéro au format international 221xxxxxxxxx (évite les liens wa.me/221221...)
      function buildWhatsAppNumber(phone) {
        let digits = String(phone || '').replace(/\D+/g, '');
        if (digits.startsWith('00221')) digits = digits.slice(2);
        if (!digits) return '';
        return digits.startsWith('221') ? digits : '221' + digits;
      }
      // Neutralise les formules Excel dans un export CSV (injection =, +, -, @)
      function escapeCsvCell(val) {
        let s = String(val == null ? '' : val);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
      }
      // N'autorise que les URLs d'images sûres (https ou data:image)
      function isSafeImageUrl(url) {
        const s = String(url || '').trim();
        return /^https:\/\//i.test(s) || /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(s);
      }

      async function uploadPhotoToR2(dataUrl, key) {
        const blob = await (await fetch(dataUrl)).blob();
        const res = await fetch(PHOTO_WORKER_URL + '/photos/' + encodeURIComponent(key), {
          method: 'POST',
          headers: { 'X-Upload-Secret': PHOTO_SECRET, 'Content-Type': 'image/jpeg' },
          body: blob
        });
        if (!res.ok) throw new Error('Envoi de la photo impossible (' + res.status + ')');
        return PHOTO_PUBLIC_BASE + '/' + encodeURIComponent(key);
      }

      async function photosToR2(list) {
        const stamp = Date.now();
        const out = [];
        for (let i = 0; i < list.length; i++) {
          const photo = list[i];
          if (typeof photo === 'string' && photo.startsWith('data:')) {
            try {
              out.push(await uploadPhotoToR2(photo, 'p-' + stamp + '-' + i + '.jpg'));
              continue;
            } catch (err) {
              console.error('Upload R2 impossible, repli base64 pour la photo', i, err);
              out.push(photo);
            }
          } else {
            out.push(photo);
          }
        }
        return out;
      }

      // ===== Supabase Auth (e-mail/mot de passe) — nouveaux comptes =====
      function loadAuthSession() {
        try { return JSON.parse(localStorage.getItem(AUTH_SESSION_KEY) || 'null'); } catch (e) { return null; }
      }
      function saveAuthSession(session) {
        try {
          if (session) localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
          else localStorage.removeItem(AUTH_SESSION_KEY);
        } catch (e) { /* stockage indisponible */ }
      }
      async function authRequest(path, body) {
        const res = await fetch(`${SB_URL}/auth/v1/${path}`, {
          method: 'POST',
          headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error_description || data.msg || data.message || `Auth (${res.status})`);
        return data;
      }
      async function signUpAuth(email, password) {
        const data = await authRequest('signup', { email, password });
        if (data.access_token) saveAuthSession({ access_token: data.access_token, refresh_token: data.refresh_token, user: data.user });
        return data.user;
      }
      async function signInAuth(email, password) {
        const data = await authRequest('token?grant_type=password', { email, password });
        saveAuthSession({ access_token: data.access_token, refresh_token: data.refresh_token, user: data.user });
        return data.user;
      }
      function signOutAuth() { saveAuthSession(null); }

      // ===== Migration progressive vers Supabase Auth (vendeurs téléphone) =====
      // Un compte Auth est créé/vérifié en arrière-plan à chaque connexion réussie,
      // avec un e-mail synthétique {numéro}.vendeur@thiesexpress.com.
      // La session Auth n'est PAS conservée (évite les 401 après expiration du jeton)
      // ; seul l'identifiant auth.uid() est lié à la ligne accounts.
      function synthVendeurEmail(phoneKey) {
        return phoneKey + '.vendeur@thiesexpress.com';
      }
      async function ensureVendeurAuth(phoneKey, plainPassword) {
        try {
          if (!phoneKey || !plainPassword || String(plainPassword).length < 6) return;
          const email = synthVendeurEmail(phoneKey);
          let user = null;
          try {
            const data = await authRequest('token?grant_type=password', { email, password: plainPassword });
            user = data && data.user;
          } catch (eSignin) {
            try {
              const data = await authRequest('signup', { email, password: plainPassword });
              user = data && data.user;
            } catch (eSignup) { console.warn('Migration Auth vendeur ignorée:', eSignup && eSignup.message); return; }
          }
          if (user && user.id) {
            await sbUpdate('accounts', `phone_key=eq.${encodeURIComponent(phoneKey)}`, { user_id: user.id }).catch(() => {});
          }
        } catch (e) { /* non bloquant : la connexion continue normalement */ }
      }
      const ADMIN_MAX_ATTEMPTS = 4;
      const ADMIN_LOCKOUT_MS = 2 * 60 * 1000;

      let adminFailedAttempts = 0;
      let adminLockedUntil = 0;
      let adminSessionTimeout = null;
      const ADMIN_SESSION_MS = 15 * 60 * 1000;

      const CATEGORIES = [
        'Toutes',
        'Véhicules',
        'Immobilier',
        'High-Tech & Téléphones',
        'Électroménager',
        'Mode & Accessoires',
        'Agroalimentaire',
        'Beauté & Santé',
        'BTP & Matériaux',
        'Bébé & Enfant',
        'Emploi & Services',
        'Prestation de service',
        'Divers'
      ];

      // ===== Catégorie « Prestation de service » : annonces sans prix =====
      // Le prix est stocké à 0 en base (colonne NOT NULL) mais n'est jamais affiché :
      // on montre « Prix à convenir » à la place.
      const NO_PRICE_CATEGORY = 'Prestation de service';
      function isNoPriceCategory(cat) { return cat === NO_PRICE_CATEGORY; }
      function adPriceLabel(ad) { return isNoPriceCategory(ad.category) ? 'Prix à convenir' : formatFCFA(ad.price); }
      function syncPriceFieldVisibility() {
        const catEl = document.getElementById('adCategory');
        const field = document.getElementById('adPriceField');
        const input = document.getElementById('adPrice');
        if (!catEl || !field || !input) return;
        const noPrice = isNoPriceCategory(catEl.value);
        field.classList.toggle('hidden', noPrice);
        input.required = !noPrice;
        if (noPrice) input.value = '';
      }
      document.getElementById('adCategory').addEventListener('change', syncPriceFieldVisibility);

      function createDefaultTraffic() {
        return {
          visits: 0,
          adClicks: 0,
          searches: 0,
          logs: []
        };
      }

      let ads = loadAds();
      let currentAccount = loadAccount();
      let adminCreds = loadAdminCreds();
      let traffic = loadTraffic();
      let isAdminAuthenticated = false;

      let state = {
        search: '',
        category: '',
        maxPrice: null,
        minPrice: null,
        payment: '',
        district: '',
        sort: 'newest'
      };

      let pendingPhotos = [];
      let editingAdId = null;
      let reviewsByAd = {};
      let verifiedSellers = new Set();
      let currentContactAdId = null;
      let savedSearches = loadSavedSearches();
      let blockedPhones = new Set();

      // Références DOM
      const adsGrid = document.getElementById('adsGrid');
      const emptyState = document.getElementById('emptyState');
      const resultsTitle = document.getElementById('resultsTitle');
      const resultsCount = document.getElementById('resultsCount');
      const categoryPills = document.getElementById('categoryPills');
      const searchFilterForm = document.getElementById('searchFilterForm');
      const searchInput = document.getElementById('searchInput');
      const categorySelect = document.getElementById('categorySelect');
      const maxPriceInput = document.getElementById('maxPriceInput');
      const sortSelect = document.getElementById('sortSelect');
      const clearFiltersBtn = document.getElementById('clearFiltersBtn');

      const accountBtn = document.getElementById('accountBtn');
      const accountBtnLabel = document.getElementById('accountBtnLabel');
      const accountModal = document.getElementById('accountModal');
      const accountForm = document.getElementById('accountForm');
      const accountLoggedInView = document.getElementById('accountLoggedInView');
      const accountErrorBox = document.getElementById('accountErrorBox');

      const postModal = document.getElementById('postModal');
      const postAdForm = document.getElementById('postAdForm');
      const formErrorBox = document.getElementById('formErrorBox');
      const detailModal = document.getElementById('detailModal');
      const detailModalContent = document.getElementById('detailModalContent');

      const secretAdminTrigger = document.getElementById('secretAdminTrigger');
      const adminModal = document.getElementById('adminModal');
      const adminLoginForm = document.getElementById('adminLoginForm');
      const adminDashboard = document.getElementById('adminDashboard');
      const adminLoginError = document.getElementById('adminLoginError');

      let toastTimeout = null;

      function showToast(message) {
        const banner = document.getElementById('toastBanner');
        const msg = document.getElementById('toastMessage');
        msg.textContent = message;
        banner.classList.remove('hidden');
        clearTimeout(toastTimeout);
        toastTimeout = setTimeout(() => {
          banner.classList.add('hidden');
        }, 3400);
      }

      function loadAds() {
        try {
          const raw = localStorage.getItem(STORAGE_ADS_KEY);
          return raw ? JSON.parse(raw) : [];
        } catch (err) {
          console.error('Erreur lecture annonces:', err);
          return [];
        }
      }

      function saveAds(list) {
        try {
          localStorage.setItem(STORAGE_ADS_KEY, JSON.stringify(list));
        } catch (err) {
          console.error('Erreur sauvegarde annonces:', err);
        }
      }

      function normalizePhoneKey(phone) {
        return String(phone || '').replace(/\D/g, '');
      }

      function sbHeaders(extra) {
        const session = loadAuthSession();
        return Object.assign(
          { apikey: SB_KEY, Authorization: 'Bearer ' + (session && session.access_token ? session.access_token : SB_KEY), 'Content-Type': 'application/json' },
          extra || {}
        );
      }

      async function sbError(table, action, res) {
        let detail = '';
        try { const body = await res.json(); detail = body.message ? ' — ' + body.message : ''; } catch (e) { /* réponse non JSON */ }
        // Jeton de session expire (401) : on l'efface pour retomber sur la clé publique au prochain appel.
        if (res.status === 401 && loadAuthSession()) {
          saveAuthSession(null);
          try { showToast('⏳ Session expirée — reconnectez-vous pour continuer les actions protégées.'); } catch (e) { /* toast indisponible */ }
        }
        return new Error(`Supabase ${action} ${table} (${res.status})${detail}`);
      }

      async function sbSelect(table, query) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}?${query}`, { headers: sbHeaders() });
        if (!res.ok) throw await sbError(table, 'lecture', res);
        return res.json();
      }

      // Appel d'une fonction Postgres (RPC) — utilisé pour les connexions sécurisées (RLS v2).
      async function sbRpc(fn, params) {
        const res = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: sbHeaders({ Prefer: 'return=representation' }),
          body: JSON.stringify(params)
        });
        if (!res.ok) throw await sbError(fn, 'rpc', res);
        return res.json();
      }

      // Lecture Supabase avec reprises : le réseau mobile coupe souvent la 1re requête.
      async function sbSelectWithRetry(table, query, tries = 3) {
        let lastErr;
        for (let i = 0; i < tries; i++) {
          try { return await sbSelect(table, query); } catch (err) { lastErr = err; await new Promise((r) => setTimeout(r, 700 * (i + 1))); }
        }
        throw lastErr;
      }

      async function sbUpsert(table, rows) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}`, {
          method: 'POST',
          headers: sbHeaders({ Prefer: 'resolution=merge-duplicates,return=representation' }),
          body: JSON.stringify(rows)
        });
        if (!res.ok) throw new Error('Supabase upsert ' + table + ' (' + res.status + ')');
        return res.json();
      }

      async function sbInsert(table, row) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}`, {
          method: 'POST',
          headers: sbHeaders({ Prefer: 'return=representation' }),
          body: JSON.stringify(row)
        });
        if (!res.ok) throw await sbError(table, 'écriture', res);
        return res.json();
      }

      async function sbUpdate(table, query, row) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}?${query}`, {
          method: 'PATCH',
          headers: sbHeaders({ Prefer: 'return=representation' }),
          body: JSON.stringify(row)
        });
        if (!res.ok) throw new Error('Supabase modification (' + res.status + ')');
        return res.json();
      }

      async function sbDelete(table, query) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}?${query}`, { method: 'DELETE', headers: sbHeaders() });
        if (!res.ok) throw new Error('Supabase suppression (' + res.status + ')');
      }

      async function sbCount(table, query) {
        const res = await fetch(`${SB_URL}/rest/v1/${table}?${query}&limit=0`, { method: 'HEAD', headers: sbHeaders({ Prefer: 'count=exact' }) });
        const range = res.headers.get('content-range');
        if (!res.ok || !range) return null;
        const total = range.split('/')[1];
        return total === '*' ? null : parseInt(total, 10);
      }

      function recordVisitGlobal() {
        sbInsert('visits', { kind: 'visit' }).catch((err) => console.error('Compteur de visites indisponible:', err));
      }

      async function refreshGlobalVisits() {
        try {
          const total = await sbCount('visits', 'select=id');
          if (total !== null && total !== undefined && !Number.isNaN(total)) {
            document.getElementById('statVisits').textContent = String(total);
          }
        } catch (err) {
          console.error('Compteur de visites global indisponible:', err);
        }
      }

      function readImageFileCompressed(file, maxDim = 1024, quality = 0.75) {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Lecture image impossible'));
          reader.onload = () => {
            const img = new Image();
            img.onerror = () => resolve(String(reader.result));
            img.onload = () => {
              try {
                const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
              } catch (err) {
                resolve(String(reader.result));
              }
            };
            img.src = String(reader.result);
          };
          reader.readAsDataURL(file);
        });
      }

      function parseAdImages(value) {
        if (typeof value === 'string' && value.trim().startsWith('[')) {
          try {
            const arr = JSON.parse(value);
            if (Array.isArray(arr)) return arr.filter(Boolean);
          } catch (err) {
            /* valeur non-JSON : traitée comme image unique */
          }
        }
        return value ? [value] : [];
      }

      function serializeAdImages(ad) {
        const list = Array.isArray(ad.images) ? ad.images.filter(Boolean).slice(0, 5) : [];
        if (list.length > 1) return JSON.stringify(list);
        return list[0] || ad.image || '';
      }

      // ---- Chargement des photos À LA DEMANDE (optimisation egress) ----
      // La liste des annonces ne contient plus les photos : elles ne sont
      // téléchargées que lorsqu'une carte entre à l'écran, ou qu'on ouvre le
      // détail / la modification. Cache en mémoire pour toute la session.
      const AD_LIST_COLS = 'id,title,category,price,condition,badge,payment_method,seller,phone,description,created_at,status,district';
      const adImageCache = new Map();     // id -> liste de photos résolue
      const adImagePending = new Map();  // id -> promesse en vol
      function fetchAdImages(id) {
        if (adImageCache.has(id)) return Promise.resolve(adImageCache.get(id));
        if (adImagePending.has(id)) return adImagePending.get(id);
        const promise = (async () => {
          try {
            const rows = await sbSelectWithRetry('ads', `select=image&id=eq.${encodeURIComponent(id)}`);
            const list = rows && rows[0] ? parseAdImages(rows[0].image) : [];
            adImageCache.set(id, list);
            return list;
          } catch (err) {
            return null;
          } finally {
            adImagePending.delete(id);
          }
        })();
        adImagePending.set(id, promise);
        return promise;
      }

      function adFromDb(row) {
        const imageList = parseAdImages(row.image);
        return {
          id: row.id,
          title: row.title,
          category: row.category || '',
          price: Number(row.price),
          condition: row.condition || '',
          badge: row.badge || '',
          paymentMethod: row.payment_method || '',
          seller: row.seller || '',
          phone: row.phone || '',
          district: row.district || '',
          status: row.status || 'dispo',
          image: imageList[0] || '',
          images: imageList,
          description: row.description || '',
          date: 'Publiée le ' + new Date(row.created_at).toLocaleDateString('fr-FR'),
          timestamp: Date.parse(row.created_at) || 0
        };
      }

      function adToDb(ad) {
        return {
          id: ad.id,
          title: ad.title,
          category: ad.category || '',
          price: ad.price,
          condition: ad.condition || '',
          badge: ad.badge || '',
          payment_method: ad.paymentMethod || '',
          seller: ad.seller || '',
          phone: ad.phone || '',
          district: ad.district || '',
          status: ad.status || 'dispo',
          image: serializeAdImages(ad),
          description: ad.description || '',
          user_id: (loadAuthSession() && loadAuthSession().user && loadAuthSession().user.id) || null
        };
      }

      // Rafraîchissement ÉCONOME en données (egress) :
      // - au chargement / retour d'onglet : chargement complet (full=true)
      // - en polling 60 s : uniquement les annonces CRÉÉES depuis le dernier tirage
      let adsLastTs = '';
      let adsPollCount = 0;
      let lastAdminRenderSig = '';
      async function refreshAdsFromSupabase(full = false) {
        try {
          const useFull = full || !adsLastTs;
          const query = useFull
            ? `select=${AD_LIST_COLS}&order=created_at.desc`
            : `select=${AD_LIST_COLS}&order=created_at.asc&created_at=gt.${encodeURIComponent(adsLastTs)}`;
          const rows = await sbSelectWithRetry('ads', query);
          if (useFull) lastFullRefresh = Date.now();
          adsLastTs = new Date().toISOString();
          const deleted = getDeletedAdIds();
          const fresh = rows.filter((row) => !deleted.includes(row.id)).map(adFromDb);
          if (useFull) {
            ads = fresh;
          } else if (fresh.length) {
            // Fusion : les nouvelles annonces en tête, les existantes mises à jour
            const byId = new Map(ads.map((a) => [a.id, a]));
            fresh.forEach((a) => byId.set(a.id, a));
            ads = Array.from(byId.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
          }
          saveAds(ads);
          renderAds();
          if (isAdminAuthenticated && !adminModal.classList.contains('hidden')) {
            // Ne re-rendre le panneau admin que si les données ont réellement changé
            const sig = ads.length + '|' + (ads[0] ? ads[0].timestamp : 0) + '|' + traffic.visits + '|' + traffic.adClicks + '|' + traffic.searches;
            if (sig !== lastAdminRenderSig) { lastAdminRenderSig = sig; renderAdminDashboard(); }
          }
        } catch (err) {
          console.error('Supabase indisponible, affichage du cache local:', err);
        }
      }

      function loadAccount() {
        try {
          const raw = localStorage.getItem(STORAGE_ACCOUNT_KEY);
          return raw ? JSON.parse(raw) : null;
        } catch (err) {
          console.error('Erreur lecture compte:', err);
          return null;
        }
      }

      function saveAccount(acc) {
        try {
          if (acc) {
            localStorage.setItem(STORAGE_ACCOUNT_KEY, JSON.stringify(acc));
          } else {
            localStorage.removeItem(STORAGE_ACCOUNT_KEY);
          }
        } catch (err) {
          console.error('Erreur sauvegarde compte:', err);
        }
      }

      function loadAdminCreds() {
        try {
          const raw = localStorage.getItem(STORAGE_ADMIN_CREDS_KEY);
          if (raw) return JSON.parse(raw);
        } catch (err) {
          console.error('Erreur lecture identifiants admin:', err);
        }
        return null;
      }

      function saveAdminCreds(creds) {
        try {
          localStorage.setItem(STORAGE_ADMIN_CREDS_KEY, JSON.stringify(creds));
        } catch (err) {
          console.error('Erreur sauvegarde identifiants admin:', err);
        }
      }

      async function hashSecret(plainText) {
        try {
          if (window.crypto && window.crypto.subtle && window.TextEncoder) {
            const data = new TextEncoder().encode(String(plainText));
            const digest = await window.crypto.subtle.digest('SHA-256', data);
            return Array.from(new Uint8Array(digest))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('');
          }
        } catch (err) {
          console.error('Erreur hachage SHA-256:', err);
        }
        return 'fallback:' + String(plainText);
      }

      function scheduleAdminAutoLogout() {
        clearTimeout(adminSessionTimeout);
        adminSessionTimeout = setTimeout(() => {
          if (isAdminAuthenticated) {
            isAdminAuthenticated = false;
            closeAdminModal();
            showToast('Session administrateur expirée par sécurité.');
          }
        }, ADMIN_SESSION_MS);
      }

      function loadTraffic() {
        try {
          const raw = localStorage.getItem(STORAGE_TRAFFIC_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            return {
              visits: Number(parsed.visits) || 0,
              adClicks: Number(parsed.adClicks) || 0,
              searches: Number(parsed.searches) || 0,
              logs: Array.isArray(parsed.logs) ? parsed.logs : []
            };
          }
        } catch (err) {
          console.error('Erreur lecture trafic:', err);
        }
        return createDefaultTraffic();
      }

      function saveTraffic() {
        try {
          localStorage.setItem(STORAGE_TRAFFIC_KEY, JSON.stringify(traffic));
        } catch (err) {
          console.error('Erreur sauvegarde trafic:', err);
        }
      }

      function recordTrafficEvent(type, detail) {
        const now = new Date();
        const timeLabel = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        if (type === 'visit') traffic.visits += 1;
        if (type === 'click') traffic.adClicks += 1;
        if (type === 'search') traffic.searches += 1;

        traffic.logs.unshift({
          id: 'evt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          time: timeLabel,
          type,
          detail
        });
        if (traffic.logs.length > 60) {
          traffic.logs = traffic.logs.slice(0, 60);
        }
        saveTraffic();
        // Journal GLOBAL : chaque visiteur envoie son événement à Supabase,
        // pour que l'admin voie l'activité de tous, pas seulement la sienne.
        sbInsert('traffic_events', { type, detail }).catch((err) =>
          console.error('Journal global indisponible:', err)
        );
        if (isAdminAuthenticated && !adminModal.classList.contains('hidden')) {
          renderAdminDashboard();
        }
      }

      function formatFCFA(amount) {
        const num = Number(amount) || 0;
        return num.toLocaleString('fr-FR') + ' FCFA';
      }

      function escapeHTML(str) {
        return String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');
      }

      function getPaymentBadgeClasses(method) {
        if (method === 'Wave') {
          return 'bg-sky-50 text-sky-800 border-sky-200';
        }
        if (method === 'Orange Money') {
          return 'bg-amber-50 text-amber-800 border-amber-200';
        }
        return 'bg-pine-50 text-pine-800 border-pine-200';
      }

      function updateAccountUI() {
        const connectedChip = document.getElementById('connectedChip');
        const profileBtn = document.getElementById('openProfileBtn');
        if (currentAccount && currentAccount.name) {
          accountBtnLabel.textContent = currentAccount.name;
          accountBtn.classList.add('border-pine-300', 'bg-pine-50/70');
          const menuNameEl = document.getElementById('accountMenuName');
          if (menuNameEl) menuNameEl.textContent = currentAccount.name;
          const chevronEl = document.getElementById('accountMenuChevron');
          if (chevronEl) chevronEl.classList.remove('hidden');
          document.getElementById('connectedChipName').textContent = currentAccount.name;
          connectedChip.classList.remove('hidden');
          connectedChip.classList.add('flex');
          if (profileBtn) profileBtn.classList.remove('hidden');
          const bell = document.getElementById('messagesBellBtn');
          if (bell) bell.classList.remove('hidden');
          startMessageNotifications();
        } else {
          const bell = document.getElementById('messagesBellBtn');
          if (bell) bell.classList.add('hidden');
          setMessagesBadge(0);
          stopMessageNotifications();
          accountBtnLabel.textContent = 'Se connecter';
          closeAccountMenu();
          const chevronElOff = document.getElementById('accountMenuChevron');
          if (chevronElOff) chevronElOff.classList.add('hidden');
          accountBtn.classList.remove('border-pine-300', 'bg-pine-50/70');
          connectedChip.classList.add('hidden');
          connectedChip.classList.remove('flex');
          if (profileBtn) profileBtn.classList.add('hidden');
        }
      }

      function logoutAccount() {
        signOutAuth();
        currentAccount = null;
        saveAccount(null);
        updateAccountUI();
        closeAccountModal();
        closeProfilePage();
        showToast('Vous êtes déconnecté de votre compte vendeur.');
      }

      // ===== Page pleine : profil utilisateur (mes annonces) / boutique publique =====
      let publicShopSeller = null;
      function sellerKey(name) { return String(name || '').trim().toLowerCase(); }
      function openPublicShop(sellerName) {
        const name = String(sellerName || '').trim();
        if (!name) return;
        publicShopSeller = name;
        openProfilePage();
        enrichPublicShopHero(name);
      }
      // Récupère l'adresse du compte vendeur pour l'afficher dans le hero de la boutique publique
      // (via la fonction SQL sécurisée shop_address, car la table accounts est protégée)
      async function enrichPublicShopHero(name) {
        try {
          const rows = await sbRpc('shop_address', { p_name: name });
          const first = rows && rows.length ? rows[0] : null;
          const addr = first ? String(first.shop_address !== undefined ? first.shop_address : (typeof first === 'string' ? first : '')).trim() : '';
          if (addr) {
            const sub = document.querySelector('#profileHero .prf-sub');
            if (sub && sub.textContent.indexOf(addr) === -1) sub.innerHTML += ' • 📍 ' + escapeHTML(addr);
          }
        } catch (e) { /* fonction shop_address pas encore créée : on ignore */ }
      }
      // Insertion de compte tolérante : si la colonne 'address' n'existe pas encore en base, on réessaie sans
      async function insertAccountSafe(obj) {
        try {
          await sbInsert('accounts', obj);
        } catch (err) {
          delete obj.address;
          await sbInsert('accounts', obj);
        }
      }

      function openProfilePage() {
        const page = document.getElementById('profilePage');
        if (!page) return;
        renderProfilePage();
        if (!publicShopSeller) loadProfileMessages();
        page.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
      }

      function closeProfilePage() {
        const page = document.getElementById('profilePage');
        if (!page || page.classList.contains('hidden')) return;
        page.classList.add('hidden');
        publicShopSeller = null;
        if (adminModal.classList.contains('hidden')) document.body.style.overflow = '';
      }

      function renderProfilePage() {
        const list = document.getElementById('profileAdsList');
        const heroEl = document.getElementById('profileHero');
        const countEl = document.getElementById('profileAdsCount');
        if (!list) return;
        const isPublic = Boolean(publicShopSeller);
        // Textes d'en-tête adaptables (profil perso vs boutique publique)
        const titleEl = document.getElementById('profilePageTitle');
        const subEl = document.getElementById('profilePageSub');
        const msgSection = document.getElementById('profileMessagesSection');
        const sectionTitle = document.getElementById('profileAdsSectionTitle');
        if (titleEl) titleEl.textContent = isPublic ? `Boutique de ${publicShopSeller} — Thies-Express` : 'Mon profil vendeur — Thies-Express';
        if (subEl) subEl.textContent = isPublic ? 'Annonces publiées par ce vendeur • consultation publique' : 'Visibilité de vos annonces publiées • build v3.0';
        if (msgSection) msgSection.classList.toggle('hidden', isPublic);
        if (sectionTitle) sectionTitle.textContent = isPublic ? '🛍️ Articles de la boutique' : '📦 Mes annonces';
        let mine;
        if (isPublic) {
          const key = sellerKey(publicShopSeller);
          mine = ads.filter((a) => sellerKey(a.seller) === key);
        } else {
          if (!currentAccount) {
            closeProfilePage();
            return;
          }
          mine = ads.filter(isAdOwner);
        }
        const sold = mine.filter((a) => a.status === 'vendu').length;
        const available = mine.length - sold;
        if (heroEl) {
          const heroName = isPublic ? publicShopSeller : (currentAccount && currentAccount.name) || 'Vendeur';
          const initial = String(heroName || '?').trim().charAt(0).toUpperCase();
          const heroShopPhone = isPublic ? String((mine.find((a) => a.phone) || {}).phone || '') : String(currentAccount && currentAccount.phone || '');
          const myPhoneKey = normalizePhoneKey(currentAccount && currentAccount.phone);
          const heroVerified = isPublic
            ? mine.some((a) => verifiedSellers.has(normalizePhoneKey(a.phone)))
            : Boolean(myPhoneKey && verifiedSellers.has(myPhoneKey));
          heroEl.innerHTML = `
            <div class="prf-hero">
              <div class="prf-hero-top">
                <div class="prf-avatar">${escapeHTML(initial)}</div>
                <div class="min-w-0">
                  <div class="prf-name">${escapeHTML(heroName)}</div>
                  <div class="prf-sub">${heroShopPhone ? '📞 ' + escapeHTML(heroShopPhone) + ' • Thiès' : '📍 Thiès'}</div>
                  <div class="prf-badges">
                    ${heroVerified ? '<span class="prf-pill">⭐ Vendeur vérifié</span>' : ''}
                    ${isPublic && heroShopPhone ? `<a href="https://wa.me/${escapeHTML(buildWhatsAppNumber(heroShopPhone))}" target="_blank" rel="noopener noreferrer" class="prf-pill" style="background:#16a34a;border-color:#15803d;color:#fff">💬 WhatsApp</a>` : ''}
                    <span class="prf-pill">🟢 Actif récemment</span>
                  </div>
                </div>
              </div>
              ${isPublic ? '' : `<div class="prf-stats">
                <div class="prf-stat"><b>${mine.length}</b><span>Publiées</span></div>
                <div class="prf-stat"><b>${available}</b><span>En vente</span></div>
                <div class="prf-stat"><b>${sold}</b><span>Vendues</span></div>
              </div>`}
            </div>`;
        }
        if (countEl) countEl.textContent = mine.length + ' annonce(s)';
        if (!mine.length) {
          list.innerHTML = isPublic
            ? '<div style="grid-column:1/-1" class="p-4 text-stone-500">Ce vendeur n\'a pas encore d\'annonce en ligne.</div>'
            : '<div style="grid-column:1/-1" class="p-4 text-stone-500">Vous n\'avez pas encore publié d\'annonce. Cliquez sur « Déposer une annonce ».</div>';
          return;
        }
        list.innerHTML = mine
          .slice()
          .sort((a, b) => String(b.id).localeCompare(String(a.id)))
          .map((ad) => {
            const vendu = ad.status === 'vendu';
            return `
              <div class="prf-ad-card">
                <div class="prf-ad-photo">
                  <img data-lazy-ad="${escapeHTML(ad.id)}" alt="${escapeHTML(ad.title)}" loading="lazy">
                  ${vendu ? '<span class="prf-sold-tag">VENDU</span>' : ''}
                  <span class="prf-photo-count" data-photo-count-for="${escapeHTML(ad.id)}" style="display:none"></span>
                </div>
                <div class="prf-ad-body">
                  <div class="prf-ad-title">${escapeHTML(ad.title)}</div>
                  <div class="prf-ad-meta">${escapeHTML(ad.category)} • ${escapeHTML(ad.district || 'quartier non précisé')}</div>
                  <div class="prf-ad-price">${adPriceLabel(ad)}</div>
                  <div class="prf-ad-actions">
                    <button type="button" data-profile-view="${escapeHTML(ad.id)}" class="prf-act prf-act-view">👁️ Voir</button>
                    ${isPublic ? '' : `<button type="button" data-profile-sold="${escapeHTML(ad.id)}" class="prf-act ${vendu ? 'prf-act-del' : 'prf-act-sold'}">${vendu ? '↩️ En vente' : '✅ Vendu'}</button>
                    <button type="button" data-profile-delete="${escapeHTML(ad.id)}" class="prf-act prf-act-del">🗑️</button>`}
                  </div>
                </div>
              </div>
            `;
          })
          .join('');
        observeProfileLazyImages(list);
        list.querySelectorAll('[data-profile-view]').forEach((btn) => {
          btn.addEventListener('click', () => openDetailModal(btn.getAttribute('data-profile-view')));
        });
        list.querySelectorAll('[data-profile-sold]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-profile-sold');
            const ad = ads.find((item) => item.id === id);
            if (!ad) return;
            await setAdStatus(id, ad.status === 'vendu' ? 'dispo' : 'vendu');
            renderProfilePage();
          });
        });
        list.querySelectorAll('[data-profile-delete]').forEach((btn) => {
          btn.addEventListener('click', () => {
            deleteAdCompletely(btn.getAttribute('data-profile-delete'));
            renderProfilePage();
          });
        });
      }

      // ===== Messagerie vendeur dans le profil : conversations + réponses =====
      async function loadProfileMessages() {
        const container = document.getElementById('profileMessagesList');
        if (!container || !currentAccount || !currentAccount.phone) return;
        const me = normalizePhoneKey(currentAccount.phone);
        container.innerHTML = '<p class="text-stone-400">Chargement des messages…</p>';
        try {
          const [received, sent] = await Promise.all([
            sbSelect('messages', `to_phone=eq.${encodeURIComponent(me)}&order=created_at.asc&limit=200`),
            sbSelect('messages', `from_phone=eq.${encodeURIComponent(me)}&order=created_at.asc&limit=200`)
          ]);
          const byThread = new Map();
          [...(received || []), ...(sent || [])].forEach((msg) => {
            const other = String(msg.to_phone) === me ? msg.from_phone : msg.to_phone;
            const key = `${msg.ad_id || ''}|${other}`;
            if (!byThread.has(key)) byThread.set(key, { ad_id: msg.ad_id, ad_title: msg.ad_title, other, otherName: String(msg.to_phone) === me ? msg.from_name : msg.to_name, messages: [] });
            byThread.get(key).messages.push(msg);
          });
          byThread.forEach((thread) => {
            thread.messages.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
          });
          const threads = [...byThread.values()].sort((a, b) => {
            const lastA = a.messages[a.messages.length - 1], lastB = b.messages[b.messages.length - 1];
            return new Date(lastB.created_at) - new Date(lastA.created_at);
          });
          if (!threads.length) {
            container.innerHTML = '<p class="text-stone-400">Aucun message reçu pour le moment. Les clients qui s\'intéressent à vos annonces apparaîtront ici.</p>';
            return;
          }
          container.innerHTML = threads.map((thread, ti) => {
            const last = thread.messages[thread.messages.length - 1];
            const initial = String(thread.otherName || thread.other || '?').trim().charAt(0).toUpperCase();
            const lastTime = last && last.created_at ? new Date(last.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
            return `
            <div class="prf-thread">
              <div class="prf-thread-head">
                <div class="prf-thread-avatar">${escapeHTML(initial)}</div>
                <div class="prf-thread-info">
                  <div class="prf-thread-name">${escapeHTML(thread.otherName || 'Client')} · ${escapeHTML(thread.other)}</div>
                  <div class="prf-thread-last">${escapeHTML(String(last && last.body || '').slice(0, 80))}</div>
                </div>
                <div style="text-align:right">
                  <div class="prf-thread-time">${lastTime}</div>
                  <a href="https://wa.me/${escapeHTML(buildWhatsAppNumber(thread.other))}" target="_blank" rel="noopener noreferrer" class="prf-wa-btn">WhatsApp</a>
                </div>
              </div>
              <div class="prf-chat">
                ${thread.messages.map((msg, mi) => {
                  const mineMsg = String(msg.from_phone) === me;
                  const dayLabel = msg.created_at ? prfDayLabel(msg.created_at) : '';
                  const prevDay = mi > 0 && thread.messages[mi - 1].created_at ? prfDayLabel(thread.messages[mi - 1].created_at) : null;
                  const timeLabel = msg.created_at ? new Date(msg.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
                  return `${dayLabel && dayLabel !== prevDay ? `<div class="prf-day-sep">${escapeHTML(dayLabel)}</div>` : ''}
                  <div class="prf-bubble ${mineMsg ? 'prf-out-b' : 'prf-in-b'}">
                    <span class="whitespace-pre-line">${escapeHTML(msg.body)}</span>
                    <span class="t">${timeLabel}${mineMsg ? ' · ✓✓' : ''}</span>
                  </div>`;
                }).join('')}
              </div>
              <form class="prf-reply-bar" data-reply-form="${ti}">
                <input type="text" data-reply-input class="prf-reply-input" maxlength="2000" placeholder="Écrire une réponse à ${escapeHTML(thread.otherName || 'le client')}…" />
                <button type="submit" class="prf-send-btn">➤</button>
              </form>
            </div>`;
          }).join('');
          container.querySelectorAll('[data-reply-form]').forEach((form) => {
            form.addEventListener('submit', async (e) => {
              e.preventDefault();
              const thread = threads[Number(form.getAttribute('data-reply-form'))];
              const input = form.querySelector('[data-reply-input]');
              const body = input.value.trim();
              if (!body || !thread) return;
              try {
                await sbInsert('messages', {
                  ad_id: thread.ad_id, ad_title: thread.ad_title,
                  from_phone: me, from_name: currentAccount.name,
                  to_phone: thread.other, to_name: thread.otherName || '', body
                });
                await loadProfileMessages();
                showToast('Réponse envoyée au client !');
              } catch (err) {
                console.error('Erreur réponse:', err);
                showToast('Envoi impossible : vérifiez votre connexion.');
              }
            });
          });
        } catch (err) {
          console.error('Messages profil indisponibles:', err);
          container.innerHTML = '<p class="text-red-600">Impossible de charger vos messages.</p>';
        }
      }

      document.getElementById('refreshProfileMessagesBtn')?.addEventListener('click', loadProfileMessages);

      // ===== Notifications de messages (badge + toast + bip) =====
      let messagesPollTimer = null;
      function messagesSeenKey() { return `thies_express_last_seen_messages_${normalizePhoneKey(currentAccount && currentAccount.phone)}`; }
      function setMessagesBadge(count) {
        ['messagesBadge', 'profileMessagesBadge', 'menuProfileBadge'].forEach((id) => {
          const el = document.getElementById(id);
          if (!el) return;
          el.textContent = String(count);
          el.classList.toggle('hidden', !count);
        });
      }
      function playMessageBeep() {
        try {
          const ctx = new (window.AudioContext || window.webkitAudioContext)();
          const osc = ctx.createOscillator(); const gain = ctx.createGain();
          osc.frequency.value = 880; osc.type = 'sine';
          gain.gain.setValueAtTime(0.08, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
          osc.connect(gain).connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime + 0.25);
        } catch (e) { /* audio indisponible */ }
      }
      async function checkNewMessages(isInitial) {
        if (!currentAccount || !currentAccount.phone) return;
        try {
          const rows = await sbSelect('messages', `to_phone=eq.${encodeURIComponent(normalizePhoneKey(currentAccount.phone))}&order=created_at.desc&limit=50`);
          const lastSeen = localStorage.getItem(messagesSeenKey());
          const unread = lastSeen ? rows.filter((m) => new Date(m.created_at) > new Date(lastSeen)) : rows;
          setMessagesBadge(unread.length);
          if (!isInitial && unread.length && document.getElementById('profilePage')?.classList.contains('hidden')) {
            const latest = unread[0];
            showToast(`💬 Nouveau message de ${latest.from_name || 'un client'} : ${String(latest.body || '').slice(0, 60)}`);
            playMessageBeep();
          }
        } catch (err) { console.error('Notifications messages indisponibles:', err); }
      }
      function startMessageNotifications() {
        if (messagesPollTimer) return;
        checkNewMessages(true);
        // En pause quand l'onglet est masqué (économie de données mobile) ;
        // vérification immédiate au retour sur l'onglet.
        messagesPollTimer = setInterval(() => { if (!document.hidden) checkNewMessages(false); }, 30000);
      }
      function stopMessageNotifications() {
        if (messagesPollTimer) { clearInterval(messagesPollTimer); messagesPollTimer = null; }
      }

      // ===== Actualisation automatique de la grille d'annonces (toutes les 60 s) =====
      // En pause quand l'onglet est masqué (économie de données mobile/batterie) ;
      // reprise immédiate au retour sur l'onglet.
      const ADS_POLL_MS = 60000;
      let adsPollTimer = setInterval(() => {
        if (document.hidden) return;
        // Toutes les 10 min, un rechargement complet attrape aussi suppressions/modifs
        adsPollCount++;
        refreshAdsFromSupabase(adsPollCount % 10 === 0);
      }, ADS_POLL_MS);
      let lastFullRefresh = 0;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        // Rechargement complet seulement si la dernière sync complète date de + de 2 min
        const now = Date.now();
        if (now - lastFullRefresh > 120000) { lastFullRefresh = now; refreshAdsFromSupabase(true); }
        else refreshAdsFromSupabase(false);
      });
      // Ouverture du profil = messages lus.
      const _openProfilePage = openProfilePage;
      openProfilePage = function () {
        _openProfilePage();
        if (currentAccount && currentAccount.phone) {
          localStorage.setItem(messagesSeenKey(), new Date().toISOString());
          setMessagesBadge(0);
        }
      };
      document.getElementById('messagesBellBtn')?.addEventListener('click', () => {
        if (currentAccount && currentAccount.phone) localStorage.setItem(messagesSeenKey(), new Date().toISOString());
        setMessagesBadge(0);
        openProfilePage();
      });

      document.getElementById('openProfileBtn').addEventListener('click', openProfilePage);
      document.getElementById('closeProfileBtn').addEventListener('click', closeProfilePage);

      function openAccountModal() {
        accountErrorBox.classList.add('hidden');
        if (currentAccount && currentAccount.name) {
          accountLoggedInView.classList.remove('hidden');
          accountForm.classList.add('hidden');
          document.getElementById('accountTabsBar').classList.add('hidden');
          document.getElementById('activeAccountName').textContent = currentAccount.name;
          document.getElementById('activeAccountPhone').textContent = 'Tél : ' + currentAccount.phone;
          document.getElementById('activeAccountPayment').textContent =
            'Paiement préféré : ' + (currentAccount.defaultPayment || 'Wave');
        } else {
          accountLoggedInView.classList.add('hidden');
          document.getElementById('accountTabsBar').classList.remove('hidden');
          setAccountTab('signup');
        }
        accountModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
      }

      function closeAccountModal() {
        accountModal.classList.add('hidden');
        document.body.style.overflow = '';
      }

      function openPostModal() {
        if (!currentAccount || !currentAccount.name) {
          showToast('Veuillez créer ou activer votre compte vendeur avant de publier.');
          openAccountModal();
          return;
        }
        editingAdId = null;
        postAdForm.reset();
        pendingPhotos = [];
        renderPhotoPreview();
        syncPriceFieldVisibility();
        document.getElementById('postModalTitle').textContent = 'Déposer une annonce à Thiès';
        document.getElementById('postSubmitBtn').textContent = "Publier l'annonce";
        formErrorBox.classList.add('hidden');
        const sellerInput = document.getElementById('adSeller');
        const phoneInput = document.getElementById('adPhone');
        const paymentSelect = document.getElementById('adPaymentMethod');

        if (!sellerInput.value) sellerInput.value = currentAccount.name;
        if (!phoneInput.value) phoneInput.value = currentAccount.phone || '';
        if (currentAccount.defaultPayment) {
          paymentSelect.value = currentAccount.defaultPayment;
        }
        postModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        document.getElementById('adTitle').focus();
      }

      function closePostModal() {
        postModal.classList.add('hidden');
        document.body.style.overflow = '';
        editingAdId = null;
      }

      // ===== Modification d'une annonce : pré-remplissage du formulaire complet =====
      async function openPostModalForEdit(adId) {
        const ad = ads.find((item) => item.id === adId);
        if (!ad) return;
        if (!Array.isArray(ad.images) || !ad.images.length) {
          const list = await fetchAdImages(ad.id);
          if (list && list.length) { ad.images = list; ad.image = list[0]; }
        }
        if (!currentAccount || !currentAccount.name) {
          showToast('Veuillez créer ou activer votre compte vendeur avant de modifier.');
          openAccountModal();
          return;
        }
        openPostModal();
        editingAdId = adId;
        document.getElementById('postModalTitle').textContent = 'Modifier votre annonce';
        document.getElementById('postSubmitBtn').textContent = '💾 Enregistrer les modifications';
        document.getElementById('adTitle').value = ad.title;
        document.getElementById('adCategory').value = ad.category || '';
        document.getElementById('adPrice').value = isNoPriceCategory(ad.category) ? '' : ad.price;
        document.getElementById('adCondition').value = ad.condition || '';
        document.getElementById('adPaymentMethod').value = ad.paymentMethod || 'Espèces direct';
        document.getElementById('adSeller').value = ad.seller;
        document.getElementById('adPhone').value = ad.phone;
        document.getElementById('adDistrict').value = ad.district || '';
        document.getElementById('adDescription').value = ad.description;
        pendingPhotos = Array.isArray(ad.images) && ad.images.length ? ad.images.slice(0, 5) : (ad.image ? [ad.image] : []);
        renderPhotoPreview();
        syncPriceFieldVisibility();
      }

      function renderCategoryPills() {
        categoryPills.innerHTML = CATEGORIES.map((cat) => {
          const isSelected = (cat === 'Toutes' && !state.category) || state.category === cat;
          const activeClasses = isSelected
            ? 'bg-terracotta-600 text-white border-terracotta-600 shadow-xs'
            : 'bg-white text-stone-700 border-stone-200 hover:border-terracotta-300 hover:text-terracotta-700';
          return `
            <button
              type="button"
              data-category-pill="${escapeHTML(cat)}"
              class="px-3.5 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition-colors cursor-pointer ${activeClasses}"
            >
              ${escapeHTML(cat)}
            </button>
          `;
        }).join('');

        categoryPills.querySelectorAll('[data-category-pill]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const chosen = btn.getAttribute('data-category-pill');
            state.category = chosen === 'Toutes' ? '' : chosen;
            categorySelect.value = state.category;
            renderCategoryPills();
            renderAds();
          });
        });
      }

      function getFilteredAds() {
        const query = state.search.trim().toLowerCase();
        const filtered = ads.filter((ad) => {
          const matchesQuery =
            !query ||
            (ad.title && ad.title.toLowerCase().includes(query)) ||
            (ad.description && ad.description.toLowerCase().includes(query)) ||
            (ad.category && ad.category.toLowerCase().includes(query)) ||
            (ad.paymentMethod && ad.paymentMethod.toLowerCase().includes(query)) ||
            (ad.district && ad.district.toLowerCase().includes(query));

          const matchesCategory = !state.category || ad.category === state.category;
          const matchesMaxPrice =
            state.maxPrice === null || Number.isNaN(state.maxPrice) || Number(ad.price) <= state.maxPrice;
          const matchesMinPrice =
            state.minPrice === null || Number.isNaN(state.minPrice) || Number(ad.price) >= state.minPrice;
          const matchesPayment = !state.payment || (ad.paymentMethod || '') === state.payment;
          const matchesDistrict = !state.district || (ad.district || '') === state.district;

          return matchesQuery && matchesCategory && matchesMaxPrice && matchesMinPrice && matchesPayment && matchesDistrict;
        });

        filtered.sort((a, b) => {
          if (state.sort === 'price-asc') return Number(a.price) - Number(b.price);
          if (state.sort === 'price-desc') return Number(b.price) - Number(a.price);
          return (b.timestamp || 0) - (a.timestamp || 0);
        });

        return filtered;
      }

      // Observateur : ne télécharge la photo d'une carte que quand elle entre à l'écran
      let lazyAdObserver = null;
      function observeLazyAdImages() {
        if (lazyAdObserver) lazyAdObserver.disconnect();
        const imgs = adsGrid.querySelectorAll('img[data-lazy-ad]');
        if (!('IntersectionObserver' in window)) {
          imgs.forEach((img) => loadLazyAdImage(img));
          return;
        }
        lazyAdObserver = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) loadLazyAdImage(entry.target);
          });
        }, { rootMargin: '300px 0px' });
        imgs.forEach((img) => lazyAdObserver.observe(img));
      }
      function loadLazyAdImage(img) {
        const id = img.getAttribute('data-lazy-ad');
        if (!id || img.getAttribute('data-lazy-loaded')) return;
        img.setAttribute('data-lazy-loaded', '1');
        fetchAdImages(id).then((list) => {
          const src = list && list[0];
          if (src) img.src = src;
          if (list && list.length > 1) {
            document.querySelectorAll('[data-photo-count-for="' + id + '"]').forEach((el) => {
              el.textContent = '📷 ' + list.length;
              el.style.display = '';
            });
          }
        });
      }
      // Observateur : photos des cartes du profil vendeur
      let profileLazyObserver = null;
      function observeProfileLazyImages(container) {
        if (profileLazyObserver) profileLazyObserver.disconnect();
        const imgs = container.querySelectorAll('img[data-lazy-ad]');
        if (!('IntersectionObserver' in window)) {
          imgs.forEach((img) => loadLazyAdImage(img));
          return;
        }
        profileLazyObserver = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) loadLazyAdImage(entry.target);
          });
        }, { rootMargin: '300px 0px' });
        imgs.forEach((img) => profileLazyObserver.observe(img));
      }
      // Libellé de jour pour les fils de conversation du profil
      function prfDayLabel(dateStr) {
        try {
          const d = new Date(dateStr);
          const key = d.toLocaleDateString('fr-FR');
          if (key === new Date().toLocaleDateString('fr-FR')) return "Aujourd'hui";
          if (key === new Date(Date.now() - 86400000).toLocaleDateString('fr-FR')) return 'Hier';
          return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        } catch (e) { return ''; }
      }

      function renderAds() {
        const list = getFilteredAds();

        resultsTitle.textContent = state.category
          ? `${state.category} à Thiès`
          : 'Annonces à Thiès';

        resultsCount.textContent =
          list.length === 0
            ? '0 annonce trouvée'
            : list.length === 1
            ? '1 annonce disponible à Thiès'
            : `${list.length} annonces disponibles à Thiès`;

        if (list.length === 0) {
          adsGrid.innerHTML = '';
          emptyState.classList.remove('hidden');
          const hasFilter = Boolean(state.search || state.category || state.minPrice !== null || state.maxPrice !== null || state.paymentMethod || state.district);
          document.getElementById('emptyStateTitle').textContent = hasFilter
            ? 'Aucune annonce ne correspond à vos filtres'
            : 'Aucune annonce publiée pour le moment';
          document.getElementById('emptyStateDesc').textContent = hasFilter
            ? 'Essayez un autre mot-clé, une autre catégorie ou réinitialisez vos filtres.'
            : 'Connectez-vous ou créez votre compte vendeur pour publier votre première annonce à Thiès.';
          return;
        }

        emptyState.classList.add('hidden');
        adsGrid.innerHTML = list.map((ad) => {
          const paymentStyle = getPaymentBadgeClasses(ad.paymentMethod);
          return `
            <article
              data-ad-id="${escapeHTML(ad.id)}"
              class="lift-card bg-white rounded-2xl border border-stone-200 overflow-hidden shadow-xs hover:shadow-lg hover:border-terracotta-300 flex flex-col cursor-pointer group"
            >
              <div class="relative aspect-[16/10] bg-stone-100 overflow-hidden">
                <img
                  data-lazy-ad="${escapeHTML(ad.id)}"
                  src="${escapeHTML(ad.image || 'https://placehold.co/600x400/ffedd5/9a3412?text=Thies-Express')}"
                  alt="${escapeHTML(ad.title)}"
                  data-fallback="https://placehold.co/600x400/ffedd5/9a3412?text=Thies-Express"
                  class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 ${ad.status === 'vendu' ? 'opacity-60 grayscale' : ''}"
                />
                <span class="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white/95 text-stone-800 shadow-xs">
                  ${escapeHTML(ad.category)}
                </span>
                <span class="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-lg bg-black/60 text-white text-[10px] font-bold" data-photo-count-for="${escapeHTML(ad.id)}" style="display:none"></span>
                ${
                  ad.status === 'vendu'
                    ? `<span class="absolute inset-0 flex items-center justify-center pointer-events-none"><span class="px-4 py-1.5 rounded-xl bg-red-600/90 text-white text-base sm:text-lg font-extrabold tracking-widest -rotate-6 shadow-lg">VENDU</span></span>`
                    : ''
                }
                <span class="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                  ${
                    ad.badge
                      ? `<span class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-terracotta-600 text-white shadow-xs">${escapeHTML(ad.badge)}</span>`
                      : ''
                  }
                  ${
                    verifiedSellers.has(normalizePhoneKey(ad.phone))
                      ? `<span class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-pine-600 text-white shadow-xs" title="Vendeur vérifié par l'administrateur">✓ Vérifié</span>`
                      : ''
                  }
                  ${
                    isAdminAuthenticated
                      ? `<button type="button" data-admin-delete-ad="${escapeHTML(ad.id)}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-red-600 hover:bg-red-700 text-white shadow-xs cursor-pointer" title="Supprimer cette annonce (admin)">🗑️ Supprimer</button>`
                      : ''
                  }
                </span>
              </div>

              <div class="p-3.5 flex-1 flex flex-col justify-between gap-2">
                <div>
                  <h3 class="text-[15px] font-extrabold text-stone-900 line-clamp-2 leading-snug group-hover:text-terracotta-600 transition-colors">
                    ${escapeHTML(ad.title)}
                  </h3>
                  <div class="text-lg font-extrabold text-terracotta-700 mt-0.5">
                    ${adPriceLabel(ad)}
                  </div>
                  <p class="text-xs text-stone-500 line-clamp-1 mt-0.5">
                    ${escapeHTML(ad.description)}
                  </p>
                  <div class="text-[11px] font-semibold text-stone-600 mt-1 truncate cursor-pointer hover:text-terracotta-700 hover:underline" data-seller-shop="${escapeHTML(ad.seller || '')}" title="Voir la boutique de ce vendeur">
                    👤 ${escapeHTML(ad.seller || 'Vendeur Thies-Express')}
                  </div>
                  ${renderRatingLine(ad.id)}
                </div>

                <div class="pt-2.5 border-t border-stone-100 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <span class="px-2 py-0.5 rounded-md border font-semibold ${paymentStyle}">
                    ${escapeHTML(ad.paymentMethod || 'Espèces direct')}
                  </span>
                  <span class="text-stone-400 font-medium">
                    ${ad.district ? escapeHTML(ad.district) + ' • ' : ''}${escapeHTML(ad.date || 'Aujourd\'hui')}
                  </span>
                </div>
              </div>
            </article>
          `;
        }).join('');

        adsGrid.querySelectorAll('[data-ad-id]').forEach((card) => {
          card.addEventListener('click', () => {
            openDetailModal(card.getAttribute('data-ad-id'));
          });
        });
        observeLazyAdImages();

        adsGrid.querySelectorAll('[data-admin-delete-ad]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteAdCompletely(btn.getAttribute('data-admin-delete-ad'));
          });
        });
        adsGrid.querySelectorAll('[data-seller-shop]').forEach((el) => {
          el.addEventListener('click', (e) => {
            e.stopPropagation();
            openPublicShop(el.getAttribute('data-seller-shop'));
          });
        });
      }

      // Repli « plein écran » pour les navigateurs sans API Fullscreen (iOS)
      function showPhotoLightbox(src) {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:100;background:rgba(12,10,9,.97);display:flex;align-items:center;justify-content:center;cursor:zoom-out;';
        const img = document.createElement('img');
        img.src = src;
        img.alt = 'Photo en plein écran';
        img.style.cssText = 'max-width:100vw;max-height:100vh;object-fit:contain;';
        overlay.appendChild(img);
        overlay.addEventListener('click', () => overlay.remove());
        document.body.appendChild(overlay);
      }

      async function openDetailModal(adId, silent) {
        const ad = ads.find((item) => item.id === adId);
        if (!ad) return;
        if (!Array.isArray(ad.images) || !ad.images.length) {
          const list = await fetchAdImages(ad.id);
          if (list && list.length) { ad.images = list; ad.image = list[0]; }
        }

        if (!silent) recordTrafficEvent('click', `Consultation annonce : "${ad.title}" (${adPriceLabel(ad)})`);
        recordAdView(ad.id);

        const cleanPhone = String(ad.phone || '').replace(/\D+/g, '');
        const whatsappNumber = cleanPhone.startsWith('221') ? cleanPhone : '221' + cleanPhone;
        const paymentStyle = getPaymentBadgeClasses(ad.paymentMethod);
        const adImages = (Array.isArray(ad.images) && ad.images.length ? ad.images : [ad.image]).filter(Boolean);

        detailModalContent.innerHTML = `
          <div class="relative w-full bg-stone-100" id="detailPhotoWrap">
            <div class="relative" id="detailPhotoStage">
            <img
              id="detailMainPhoto"
              src="${escapeHTML(adImages[0] || 'https://placehold.co/800x450/ffedd5/9a3412?text=Thies-Express')}"
              alt="${escapeHTML(ad.title)}"
              data-fallback="https://placehold.co/800x450/ffedd5/9a3412?text=Thies-Express"
              class="block w-full h-auto max-h-[60vh] object-contain cursor-zoom-in"
            />
            ${
              adImages.length > 1
                ? `<button type="button" id="detailPhotoPrev" class="absolute left-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-stone-900/60 hover:bg-stone-900 text-white text-2xl leading-none font-bold flex items-center justify-center cursor-pointer select-none" aria-label="Photo précédente">‹</button>
                   <button type="button" id="detailPhotoNext" class="absolute right-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-stone-900/60 hover:bg-stone-900 text-white text-2xl leading-none font-bold flex items-center justify-center cursor-pointer select-none" aria-label="Photo suivante">›</button>
                   <div id="detailPhotoCounter" class="absolute bottom-2 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-stone-900/70 text-white text-xs font-semibold pointer-events-none">1 / ${adImages.length}</div>
                   <div id="detailPhotoDots" class="absolute bottom-3 right-2 flex gap-1.5 pointer-events-none">${adImages.map((_, i) => `<span class="w-2 h-2 rounded-full ${i === 0 ? 'bg-white' : 'bg-white/40'}"></span>`).join('')}</div>`
                : ''
            }
            </div>
            <button
              type="button"
              id="detailFullscreenBtn"
              class="absolute top-3 left-3 h-9 px-3 rounded-full bg-stone-900/80 hover:bg-stone-900 text-white text-xs font-bold cursor-pointer"
              aria-label="Voir la photo en plein écran"
            >
              Plein écran
            </button>
            ${
              adImages.length > 1
                ? `<div class="flex gap-2 overflow-x-auto p-2.5" id="detailThumbs">
                    ${adImages
                      .map(
                        (src, index) => `
                      <button type="button" data-thumb-index="${index}" class="shrink-0 w-14 h-14 rounded-lg overflow-hidden border-2 ${index === 0 ? 'border-terracotta-600' : 'border-white/70'} bg-stone-200 cursor-pointer">
                        <img src="${escapeHTML(src)}" alt="Photo ${index + 1}" class="w-full h-full object-cover" />
                      </button>
                    `
                      )
                      .join('')}
                  </div>`
                : ''
            }
            <button
              type="button"
              id="closeDetailModalBtn"
              class="absolute top-3 right-3 w-9 h-9 rounded-full bg-stone-900/80 hover:bg-stone-900 text-white flex items-center justify-center font-bold cursor-pointer"
              aria-label="Fermer les détails"
            >
              ✕
            </button>
          </div>

          <div class="p-5 sm:p-6 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="px-2.5 py-1 rounded-lg text-xs font-bold bg-stone-100 text-stone-800">
                  ${escapeHTML(ad.category)}
                </span>
                <span class="px-2.5 py-1 rounded-lg text-xs font-bold bg-stone-100 text-stone-600">
                  État : ${escapeHTML(ad.condition || 'Bon état')}
                </span>
                <span class="px-2.5 py-1 rounded-lg text-xs font-bold border ${paymentStyle}">
                  Paiement exigé : ${escapeHTML(ad.paymentMethod || 'Espèces direct')}
                </span>
              </div>
              <span class="text-xs text-stone-400">${escapeHTML(ad.date || '')}</span>
            </div>

            <div>
              <div class="text-2xl font-extrabold text-terracotta-700">${adPriceLabel(ad)}</div>
              <h3 class="text-xl font-bold text-stone-900 mt-1">${escapeHTML(ad.title)}</h3>
            </div>

            <p class="text-sm text-stone-700 leading-relaxed whitespace-pre-line">
              ${escapeHTML(ad.description)}
            </p>

            <div class="p-3.5 rounded-xl bg-stone-50 border border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0 cursor-pointer group/shop" data-seller-shop="${escapeHTML(ad.seller || '')}" title="Voir la boutique de ce vendeur">
                <span class="w-11 h-11 shrink-0 rounded-full bg-gradient-to-br from-terracotta-500 to-terracotta-700 text-white flex items-center justify-center text-lg font-extrabold shadow-sm">${escapeHTML((ad.seller || '?').trim().charAt(0).toUpperCase())}</span>
                <div class="min-w-0">
                  <div class="text-[11px] font-semibold text-stone-500">Vendeur à Thiès</div>
                  <div class="text-base font-extrabold text-stone-900 truncate flex items-center gap-1.5">
                    ${escapeHTML(ad.seller || 'Vendeur Thies-Express')}
                    ${verifiedSellers.has(normalizePhoneKey(ad.phone)) ? `<span class="shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-pine-600 text-white" title="Vendeur vérifié">✓ Vérifié</span>` : ''}
                  </div>
                  <div class="text-[11px] text-stone-500">📞 ${escapeHTML(ad.phone || '—')}</div>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                ${
                  isAdOwner(ad)
                    ? `<button type="button" id="editMyAdBtn" class="px-3.5 py-2 rounded-xl bg-terracotta-600 hover:bg-terracotta-700 text-white text-xs font-bold cursor-pointer">✏️ Modifier</button>
                       <button type="button" id="toggleSoldBtn" class="px-3.5 py-2 rounded-xl ${ad.status === 'vendu' ? 'bg-stone-700 hover:bg-stone-800' : 'bg-pine-700 hover:bg-pine-800'} text-white text-xs font-bold cursor-pointer">${ad.status === 'vendu' ? '↩️ Remettre en vente' : '✅ Marquer vendu'}</button>
                       <button type="button" id="deleteMyAdBtn" class="px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer">🗑️ Supprimer</button>`
                    : ''
                }
                ${
                  cleanPhone
                    ? `<a href="tel:${escapeHTML(cleanPhone)}" class="px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold">Appeler</a>`
                    : ''
                }
                ${
                  cleanPhone
                    ? `<a href="https://wa.me/${escapeHTML(whatsappNumber)}?text=${encodeURIComponent('Bonjour ' + ad.seller + ', je suis intéressé par votre annonce sur Thies-Express : ' + ad.title)}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 rounded-xl bg-pine-700 hover:bg-pine-800 text-white text-xs font-bold">WhatsApp</a>`
                    : ''
                }
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <button type="button" id="detailContactBtn" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold cursor-pointer">💬 Message au vendeur</button>
              <button type="button" id="detailShareBtn" class="px-3.5 py-2 rounded-xl border border-stone-300 hover:bg-stone-100 text-stone-700 text-xs font-bold cursor-pointer">🔗 Partager l'annonce</button>
              <span class="text-[11px] text-stone-400">👁 ${((window.__adViewCounts || {})[ad.id] || 0) + 1} vue(s)</span>
            </div>

            <div class="p-3.5 rounded-xl border border-stone-200 bg-stone-50/60">
              <div class="text-xs font-bold uppercase tracking-wider text-stone-600 mb-2">Noter cet article</div>
              <div id="reviewStarsRow" class="flex items-center gap-1 text-2xl text-stone-300 select-none">
                ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" class="hover:text-amber-500 cursor-pointer transition-colors" title="${n} étoile(s)">★</button>`).join('')}
              </div>
              <div class="mt-2 flex flex-col gap-2">
                <input id="reviewAuthorInput" type="text" maxlength="60" placeholder="Votre prénom (optionnel)" class="px-3 py-2 rounded-xl border border-stone-200 text-sm" />
                <textarea id="reviewCommentInput" rows="2" maxlength="500" placeholder="Commentaire (optionnel)" class="px-3 py-2 rounded-xl border border-stone-200 text-sm resize-none"></textarea>
                <button type="button" id="submitReviewBtn" class="self-start px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold cursor-pointer">Envoyer mon avis</button>
              </div>
            </div>

            <div class="p-3.5 rounded-xl border border-stone-200 bg-white">
              <div class="text-xs font-bold uppercase tracking-wider text-stone-600 mb-2">Avis des acheteurs</div>
              <div id="detailReviewsList" class="space-y-3"><p class="text-sm text-stone-400">Chargement des avis…</p></div>
            </div>
          </div>
        `;

        detailModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';

        document.getElementById('closeDetailModalBtn').addEventListener('click', closeDetailModal);
        const shopBlock = detailModalContent.querySelector('[data-seller-shop]');
        if (shopBlock) shopBlock.addEventListener('click', () => { closeDetailModal(); openPublicShop(shopBlock.getAttribute('data-seller-shop')); });

        const detailContactBtn = document.getElementById('detailContactBtn');
        if (detailContactBtn) {
          detailContactBtn.addEventListener('click', () => {
            closeDetailModal();
            openContactModal(ad.id);
          });
        }

        const detailShareBtn = document.getElementById('detailShareBtn');
        if (detailShareBtn) {
          detailShareBtn.addEventListener('click', () => shareAd(ad));
        }

        let selectedRating = 0;
        const starsRow = document.getElementById('reviewStarsRow');
        if (starsRow) {
          starsRow.querySelectorAll('[data-star]').forEach((starBtn) => {
            starBtn.addEventListener('click', () => {
              selectedRating = Number(starBtn.getAttribute('data-star'));
              starsRow.querySelectorAll('[data-star]').forEach((b) => {
                b.classList.toggle('text-amber-500', Number(b.getAttribute('data-star')) <= selectedRating);
                b.classList.toggle('text-stone-300', Number(b.getAttribute('data-star')) > selectedRating);
              });
            });
          });
        }

        const submitReviewBtn = document.getElementById('submitReviewBtn');
        if (submitReviewBtn) {
          submitReviewBtn.addEventListener('click', async () => {
            if (!selectedRating) {
              showToast('Cliquez d\'abord sur une étoile pour noter.');
              return;
            }
            submitReviewBtn.disabled = true;
            try {
              await submitReview(
                ad.id,
                selectedRating,
                document.getElementById('reviewCommentInput').value.trim(),
                document.getElementById('reviewAuthorInput').value.trim()
              );
              closeDetailModal();
            } catch (err) {
              console.error('Erreur avis:', err);
              showToast('Envoi de l\'avis impossible.');
            } finally {
              submitReviewBtn.disabled = false;
            }
          });
        }

        loadReviewsForAd(ad.id);

        const fullscreenBtn = document.getElementById('detailFullscreenBtn');
        if (fullscreenBtn) {
          fullscreenBtn.addEventListener('click', () => {
            const wrap = document.getElementById('detailPhotoWrap');
            if (!wrap) return;
            const src = document.getElementById('detailMainPhoto').src;
            if (document.fullscreenElement) {
              document.exitFullscreen().catch(() => {});
            } else if (wrap.requestFullscreen) {
              wrap.requestFullscreen().catch(() => showPhotoLightbox(src));
            } else {
              showPhotoLightbox(src);
            }
          });
        }

        const detailMainPhotoEl = document.getElementById('detailMainPhoto');
        if (detailMainPhotoEl) {
          detailMainPhotoEl.addEventListener('click', () => {
            const wrap = document.getElementById('detailPhotoWrap');
            if (!wrap) return;
            const src = document.getElementById('detailMainPhoto').src;
            if (document.fullscreenElement) {
              document.exitFullscreen().catch(() => {});
            } else if (wrap.requestFullscreen) {
              wrap.requestFullscreen().catch(() => showPhotoLightbox(src));
            } else {
              showPhotoLightbox(src);
            }
          });
        }

        // Navigation entre les photos de l'annonce (flèches, compteur, points, swipe)
        const detailPhotoState = { index: 0 };
        function setDetailPhoto(index) {
          const total = adImages.length;
          if (!total) return;
          detailPhotoState.index = ((index % total) + total) % total;
          const mainPhoto = document.getElementById('detailMainPhoto');
          if (mainPhoto && adImages[detailPhotoState.index]) mainPhoto.src = adImages[detailPhotoState.index];
          const counterEl = document.getElementById('detailPhotoCounter');
          if (counterEl) counterEl.textContent = (detailPhotoState.index + 1) + ' / ' + total;
          const thumbsEl = document.getElementById('detailThumbs');
          if (thumbsEl) {
            thumbsEl.querySelectorAll('[data-thumb-index]').forEach((b) => {
              const active = Number(b.getAttribute('data-thumb-index')) === detailPhotoState.index;
              b.classList.toggle('border-terracotta-600', active);
              b.classList.toggle('border-white/70', !active);
            });
            const activeThumb = thumbsEl.querySelector('[data-thumb-index="' + detailPhotoState.index + '"]');
            if (activeThumb && activeThumb.scrollIntoView) {
              activeThumb.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            }
          }
          const dotsEl = document.getElementById('detailPhotoDots');
          if (dotsEl) {
            Array.from(dotsEl.children).forEach((d, i) => {
              d.className = 'w-2 h-2 rounded-full ' + (i === detailPhotoState.index ? 'bg-white' : 'bg-white/40');
            });
          }
        }

        const detailThumbs = document.getElementById('detailThumbs');
        if (detailThumbs) {
          detailThumbs.querySelectorAll('[data-thumb-index]').forEach((thumbBtn) => {
            thumbBtn.addEventListener('click', () => {
              setDetailPhoto(Number(thumbBtn.getAttribute('data-thumb-index')));
            });
          });
        }

        const prevPhotoBtn = document.getElementById('detailPhotoPrev');
        const nextPhotoBtn = document.getElementById('detailPhotoNext');
        if (prevPhotoBtn) prevPhotoBtn.addEventListener('click', (e) => { e.stopPropagation(); setDetailPhoto(detailPhotoState.index - 1); });
        if (nextPhotoBtn) nextPhotoBtn.addEventListener('click', (e) => { e.stopPropagation(); setDetailPhoto(detailPhotoState.index + 1); });

        // Balayage tactile (swipe) sur la grande photo
        const photoStageEl = document.getElementById('detailPhotoStage');
        if (photoStageEl && adImages.length > 1) {
          let touchStartX = 0, touchSwiping = false;
          photoStageEl.addEventListener('touchstart', (e) => {
            touchStartX = e.touches[0].clientX;
            touchSwiping = false;
          }, { passive: true });
          photoStageEl.addEventListener('touchmove', (e) => {
            if (Math.abs(e.touches[0].clientX - touchStartX) > 10) touchSwiping = true;
          }, { passive: true });
          photoStageEl.addEventListener('touchend', (e) => {
            if (!touchSwiping) return;
            const dx = e.changedTouches[0].clientX - touchStartX;
            if (Math.abs(dx) > 50) setDetailPhoto(detailPhotoState.index + (dx < 0 ? 1 : -1));
          });
        }

        const editMyAdBtn = document.getElementById('editMyAdBtn');
        if (editMyAdBtn) {
          editMyAdBtn.addEventListener('click', () => {
            closeDetailModal();
            openPostModalForEdit(ad.id);
          });
        }

        const toggleSoldBtn = document.getElementById('toggleSoldBtn');
        if (toggleSoldBtn) {
          toggleSoldBtn.addEventListener('click', () => setAdStatus(ad.id, ad.status === 'vendu' ? 'dispo' : 'vendu'));
        }

        const deleteMyAdBtn = document.getElementById('deleteMyAdBtn');
        if (deleteMyAdBtn) {
          deleteMyAdBtn.addEventListener('click', () => {
            deleteAdCompletely(ad.id);
            closeDetailModal();
          });
        }
      }

      function closeDetailModal() {
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
        detailModal.classList.add('hidden');
        document.body.style.overflow = '';
      }

      // Événements recherche et filtres
      searchFilterForm.addEventListener('submit', (e) => {
        e.preventDefault();
        state.search = searchInput.value;
        state.category = categorySelect.value;
        const maxVal = parseFloat(maxPriceInput.value);
        state.maxPrice = Number.isNaN(maxVal) ? null : maxVal;
        const summary = [
          state.search ? `mot-clé "${state.search}"` : '',
          state.category ? `catégorie ${state.category}` : '',
          state.maxPrice !== null ? `budget max ${formatFCFA(state.maxPrice)}` : ''
        ].filter(Boolean).join(', ') || 'tous critères';
        recordTrafficEvent('search', `Recherche (${summary})`);
        renderCategoryPills();
        renderAds();
      });

      categorySelect.addEventListener('change', () => {
        state.category = categorySelect.value;
        renderCategoryPills();
        renderAds();
      });

      sortSelect.addEventListener('change', () => {
        state.sort = sortSelect.value;
        renderAds();
      });

      function resetAllFilters() {
        state = { search: '', category: '', maxPrice: null, minPrice: null, payment: '', district: '', sort: 'newest' };
        searchInput.value = '';
        categorySelect.value = '';
        maxPriceInput.value = '';
        document.getElementById('minPriceInput').value = '';
        document.getElementById('paymentFilterSelect').value = '';
        sortSelect.value = 'newest';
        renderCategoryPills();
        renderAds();
      }

      document.getElementById('toggleAdvancedFilters').addEventListener('click', () => {
        document.getElementById('advancedFilters').classList.toggle('hidden');
      });

      ['minPriceInput', 'paymentFilterSelect'].forEach((id) => {
        document.getElementById(id).addEventListener('change', () => {
          const minVal = parseFloat(document.getElementById('minPriceInput').value);
          state.minPrice = Number.isNaN(minVal) ? null : minVal;
          state.payment = document.getElementById('paymentFilterSelect').value;
          renderAds();
        });
      });

      clearFiltersBtn.addEventListener('click', resetAllFilters);
      document.getElementById('emptyResetBtn').addEventListener('click', resetAllFilters);
      document.getElementById('emptyPostAdBtn').addEventListener('click', openPostModal);
      document.getElementById('resetHomeLink').addEventListener('click', (e) => {
        e.preventDefault();
        resetAllFilters();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });

      // Événements compte vendeur
      const loginForm = document.getElementById('loginForm');
      const accountTabSignupBtn = document.getElementById('accountTabSignupBtn');
      const accountTabLoginBtn = document.getElementById('accountTabLoginBtn');

      function setAccountTab(tab) {
        const isSignup = tab === 'signup';
        accountForm.classList.toggle('hidden', !isSignup);
        loginForm.classList.toggle('hidden', isSignup);
        accountTabSignupBtn.classList.toggle('bg-stone-900', isSignup);
        accountTabSignupBtn.classList.toggle('text-white', isSignup);
        accountTabSignupBtn.classList.toggle('bg-stone-100', !isSignup);
        accountTabSignupBtn.classList.toggle('text-stone-600', !isSignup);
        accountTabLoginBtn.classList.toggle('bg-stone-900', !isSignup);
        accountTabLoginBtn.classList.toggle('text-white', !isSignup);
        accountTabLoginBtn.classList.toggle('bg-stone-100', isSignup);
        accountTabLoginBtn.classList.toggle('text-stone-600', isSignup);
        accountErrorBox.classList.add('hidden');
        document.getElementById('loginErrorBox').classList.add('hidden');
      }

      // ===== Menu compte fusionné (profil + notifications + déconnexion) =====
      function closeAccountMenu() {
        const dd = document.getElementById('accountMenuDropdown');
        if (dd) dd.classList.add('hidden');
        const ch = document.getElementById('accountMenuChevron');
        if (ch) ch.style.transform = '';
      }
      function toggleAccountMenu() {
        const dd = document.getElementById('accountMenuDropdown');
        if (!dd) return;
        const willOpen = dd.classList.contains('hidden');
        dd.classList.toggle('hidden', !willOpen);
        const ch = document.getElementById('accountMenuChevron');
        if (ch) ch.style.transform = willOpen ? 'rotate(180deg)' : '';
      }
      accountBtn.addEventListener('click', () => {
        if (currentAccount && currentAccount.name) toggleAccountMenu();
        else openAccountModal();
      });
      document.getElementById('menuProfileItem').addEventListener('click', () => { closeAccountMenu(); openProfilePage(); });
      document.getElementById('menuChangePassItem').addEventListener('click', () => { closeAccountMenu(); changePasswordFlow(); });
      document.getElementById('menuLogoutItem').addEventListener('click', () => { closeAccountMenu(); logoutAccount(); });
      document.addEventListener('click', (e) => {
        const dd = document.getElementById('accountMenuDropdown');
        if (dd && !dd.classList.contains('hidden') && !e.target.closest('#accountBtn') && !e.target.closest('#accountMenuDropdown')) {
          closeAccountMenu();
        }
      });
      document.getElementById('closeAccountModalBtn').addEventListener('click', closeAccountModal);
      document.getElementById('cancelAccountModalBtn').addEventListener('click', closeAccountModal);
      accountTabSignupBtn.addEventListener('click', () => setAccountTab('signup'));
      accountTabLoginBtn.addEventListener('click', () => setAccountTab('login'));
      document.getElementById('cancelLoginBtn').addEventListener('click', closeAccountModal);

      // Événements du formulaire de dépôt d'annonce
      document.getElementById('openPostModalBtn').addEventListener('click', openPostModal);
      document.getElementById('closePostModalBtn').addEventListener('click', closePostModal);

      accountForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('accName').value.trim();
        const phone = document.getElementById('accPhone').value.trim();
        const password = document.getElementById('accPassword').value;
        const defaultPayment = document.getElementById('accDefaultPayment').value;
        const address = (document.getElementById('accAddress') && document.getElementById('accAddress').value.trim()) || '';

        if (!name || !phone || password.length < 4) {
          accountErrorBox.textContent = 'Renseignez votre nom, votre téléphone et un mot de passe d\'au moins 4 caractères.';
          accountErrorBox.classList.remove('hidden');
          return;
        }

        const email = (document.getElementById('accEmail') && document.getElementById('accEmail').value.trim()) || '';
        const phoneKey = normalizePhoneKey(phone);
        try {
          if (blockedPhones.has(phoneKey)) {
            accountErrorBox.textContent = 'Ce numéro de téléphone a été bloqué par un administrateur.';
            accountErrorBox.classList.remove('hidden');
            return;
          }
          // Nouveau compte sécurisé (Supabase Auth) si un e-mail est fourni.
          if (email) {
            const authUser = await signUpAuth(email, password);
            await insertAccountSafe({
              phone_key: phoneKey, name, phone, email, address,
              user_id: authUser && authUser.id ? authUser.id : null,
              password_hash: '', default_payment: defaultPayment
            });
            currentAccount = { name, phone, address, defaultPayment };
            saveAccount(currentAccount);
            updateAccountUI();
            accountForm.reset();
            closeAccountModal();
            showToast(`Compte sécurisé activé pour ${name}.`);
            openPostModal();
            return;
          }
          const existing = await sbSelect('accounts', `phone_key=eq.${encodeURIComponent(phoneKey)}&select=phone_key&limit=1`);
          if (existing && existing.length) {
            accountErrorBox.textContent = 'Un compte existe déjà avec ce numéro de téléphone. Utilisez l\'onglet « Se connecter ».';
            accountErrorBox.classList.remove('hidden');
            return;
          }
          await insertAccountSafe({ phone_key: phoneKey, name, phone, address, password_hash: await hashSecret(password), default_payment: defaultPayment });
          ensureVendeurAuth(phoneKey, password); // migration Auth en arrière-plan (non bloquant)
        } catch (err) {
          console.error('Erreur création compte:', err);
          accountErrorBox.textContent = 'Création du compte impossible : ' + (err && err.message ? err.message : 'vérifiez votre connexion internet') + '.';
          accountErrorBox.classList.remove('hidden');
          return;
        }

        currentAccount = { name, phone, address, defaultPayment };
        saveAccount(currentAccount);
        updateAccountUI();
        accountForm.reset();
        closeAccountModal();
        showToast(`Compte activé pour ${name} (${defaultPayment}).`);
        openPostModal();
      });

      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const phone = document.getElementById('loginPhone').value.trim();
        const password = document.getElementById('loginPassword').value;
        const loginErrorBox = document.getElementById('loginErrorBox');
        // Connexion par e-mail (Supabase Auth) si un @ est saisi.
        if (phone.includes('@')) {
          try {
            const authUser = await signInAuth(phone, password);
            const rows = await sbSelect('accounts', `email=eq.${encodeURIComponent(phone)}&select=name,phone,default_payment&limit=1`);
            const row = rows && rows.length ? rows[0] : null;
            currentAccount = { name: (row && row.name) || (authUser && authUser.email) || phone, phone: (row && row.phone) || '', defaultPayment: (row && row.default_payment) || 'Wave' };
            saveAccount(currentAccount);
            updateAccountUI();
            loginForm.reset();
            closeAccountModal();
            showToast(`Content de vous revoir, ${currentAccount.name} !`);
            openPostModal();
          } catch (err) {
            console.error('Erreur connexion e-mail:', err);
            loginErrorBox.textContent = 'E-mail ou mot de passe incorrect. (' + (err && err.message ? err.message : 'erreur inconnue') + ')';
            loginErrorBox.classList.remove('hidden');
          }
          return;
        }
        let user = null;
        const passwordHash = await hashSecret(password);
        try {
          // RLS v2 : la comparaison a lieu côté base (fonction login_vendeur),
          // le hash n'est jamais transmis au navigateur.
          const rows = await sbRpc('login_vendeur', { p_phone_key: normalizePhoneKey(phone), p_password_hash: passwordHash });
          const row = rows && rows.length ? rows[0] : null;
          if (row) {
            user = { name: row.name, phone: row.phone, default_payment: row.default_payment, password_hash: row.ok ? passwordHash : (row.no_password ? '' : null) };
          }
        } catch (errRpc) {
          console.error('Erreur connexion:', errRpc);
          loginErrorBox.textContent = 'Connexion impossible pour le moment. Vérifiez votre connexion internet et réessayez dans quelques secondes.';
          loginErrorBox.classList.remove('hidden');
          return;
        }
        if (!user || user.password_hash !== passwordHash) {
          loginErrorBox.textContent = 'Téléphone ou mot de passe incorrect.';
          loginErrorBox.classList.remove('hidden');
          return;
        }
        if (isPhoneBlocked(phone)) {
          loginErrorBox.textContent = 'Ce compte a été bloqué par un administrateur.';
          loginErrorBox.classList.remove('hidden');
          return;
        }
        ensureVendeurAuth(normalizePhoneKey(phone), password); // migration Auth en arrière-plan (non bloquant)
        currentAccount = { name: user.name, phone: user.phone, defaultPayment: user.default_payment };
        saveAccount(currentAccount);
        updateAccountUI();
        loginForm.reset();
        closeAccountModal();
        showToast(`Content de vous revoir, ${user.name} !`);
        openPostModal();
      });

      document.getElementById('logoutAccountBtn').addEventListener('click', logoutAccount);
      document.getElementById('headerLogoutBtn').addEventListener('click', logoutAccount);

      // === Mot de passe oublié (par e-mail, via Supabase Auth) ===
      async function forgotPasswordFlow() {
        const email = window.prompt("E-mail du compte (celui utilisé à l'inscription) :", '');
        if (email === null) return;
        const mail = email.trim().toLowerCase();
        if (!mail || !mail.includes('@')) { showToast('Adresse e-mail invalide.'); return; }
        try {
          await authRequest('recover', { email: mail });
          showToast("Si un compte existe pour cet e-mail, un lien de réinitialisation vient d'être envoyé ✅ (pensez à vérifier les indésirables)");
        } catch (err) {
          showToast('Réinitialisation impossible : ' + (err && err.message ? err.message : 'erreur'));
        }
      }

      // Applique un nouveau mot de passe à partir d'un jeton de récupération
      async function applyRecoveryToken(token) {
        const np1 = window.prompt('Réinitialisation : nouveau mot de passe (6 caractères minimum) :');
        if (np1 === null) return;
        if (np1.length < 6) { showToast('Mot de passe trop court : 6 caractères minimum.'); return; }
        const np2 = window.prompt('Confirmez le nouveau mot de passe :');
        if (np1 !== np2) { showToast('Les deux mots de passe ne correspondent pas.'); return; }
        try {
          const res = await fetch(`${SB_URL}/auth/v1/user`, {
            method: 'PUT',
            headers: { apikey: SB_KEY, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ password: np1 })
          });
          if (!res.ok) throw new Error('Lien expiré ou invalide');
          showToast('Mot de passe modifié ✅ Vous pouvez vous connecter.');
          // Ouvre une session connectée si l'e-mail du compte est connu
          try {
            const ures = await fetch(`${SB_URL}/auth/v1/user`, {
              headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` }
            });
            const user = await ures.json();
            if (user && user.email) {
              const data = await authRequest('token?grant_type=password', { email: user.email, password: np1 });
              saveAuthSession({ access_token: data.access_token, refresh_token: data.refresh_token, user: data.user });
              updateAccountUI();
            }
          } catch (e) { /* non bloquant */ }
        } catch (err) {
          showToast('Réinitialisation impossible : ' + (err && err.message ? err.message : 'erreur') + ' — réessayez depuis « Mot de passe oublié ».');
        }
      }

      // Détecte le lien de récupération reçu par e-mail (flux hash #access_token ou flux PKCE ?code=)
      async function handleRecoveryLink() {
        try {
          const hash = window.location.hash || '';
          const params = new URLSearchParams(hash.replace(/^#\/?/, ''));
          let token = params.get('access_token');
          if (hash.includes('type=recovery') && token) {
            history.replaceState(null, '', window.location.pathname + window.location.search);
            await applyRecoveryToken(token);
            return;
          }
          const code = new URLSearchParams(window.location.search).get('code');
          if (code) {
            history.replaceState(null, '', window.location.pathname);
            const data = await authRequest('token?grant_type=pkce', { auth: code });
            if (data && data.access_token) {
              await applyRecoveryToken(data.access_token);
            }
          }
        } catch (err) { console.error('Lien de récupération:', err); }
      }

      async function changePasswordFlow() {
        if (!currentAccount || !currentAccount.phone) { showToast("Connectez-vous d'abord."); return; }
        const current = window.prompt('Mot de passe actuel :');
        if (current === null) return;
        const curHash = await hashSecret(current);
        let ok = false;
        try {
          // Correction : la vérification du mot de passe vendeur passe par login_vendeur,
          // pas par admin_login (réservé aux comptes administrateur).
          const rows = await sbRpc('login_vendeur', { p_phone_key: normalizePhoneKey(currentAccount.phone), p_password_hash: curHash });
          ok = Boolean(rows && rows.length && rows[0] && rows[0].ok);
        } catch (err) { ok = false; }
        if (!ok) { showToast('Mot de passe actuel incorrect.'); return; }
        const np1 = window.prompt('Nouveau mot de passe (6 caractères minimum) :');
        if (np1 === null) return;
        if (np1.length < 6) { showToast('Mot de passe trop court : 6 caractères minimum.'); return; }
        const np2 = window.prompt('Confirmez le nouveau mot de passe :');
        if (np1 !== np2) { showToast('Les deux mots de passe ne correspondent pas.'); return; }
        try {
          const done = await sbRpc('change_password_vendeur', { p_phone_key: normalizePhoneKey(currentAccount.phone), p_current_hash: curHash, p_new_hash: await hashSecret(np1) });
          if (done === true) {
            showToast('Mot de passe modifié ✅');
          } else {
            showToast('Échec de la modification.');
          }
        } catch (err) {
          showToast('Modification impossible : ' + (err && err.message ? err.message : 'erreur'));
        }
      }

      const forgotPassLink = document.getElementById('forgotPassLink');
      if (forgotPassLink) forgotPassLink.addEventListener('click', forgotPasswordFlow);
      const changePassBtn = document.getElementById('changePassBtn');
      if (changePassBtn) changePassBtn.addEventListener('click', changePasswordFlow);

      // Garde anti-double publication (double clic / double tap sur mobile)
      let publishLock = false;
      function lockPublishButton(locked) {
        const btn = postAdForm.querySelector('button[type="submit"]');
        if (!btn) return;
        btn.disabled = locked;
        if (locked) { btn.dataset.label = btn.textContent; btn.textContent = '⏳ Publication en cours…'; }
        else if (btn.dataset.label) { btn.textContent = btn.dataset.label; }
      }
      postAdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (publishLock) { showToast('⏳ Votre annonce est en cours de publication, veuillez patienter.'); return; }
        publishLock = true;
        lockPublishButton(true);
        try { await handleAdSubmit(e); }
        finally { publishLock = false; lockPublishButton(false); }
      });
      async function handleAdSubmit(e) {
        if (!currentAccount || !currentAccount.name) {
          closePostModal();
          openAccountModal();
          return;
        }

        const title = document.getElementById('adTitle').value.trim();
        const category = document.getElementById('adCategory').value;
        const noPriceCategory = isNoPriceCategory(category);
        const price = noPriceCategory ? 0 : parseFloat(document.getElementById('adPrice').value);
        const condition = document.getElementById('adCondition').value;
        const badge = ''; // champ badge retiré du formulaire
        const paymentMethod = document.getElementById('adPaymentMethod').value;
        const seller = document.getElementById('adSeller').value.trim();
        const phone = document.getElementById('adPhone').value.trim();
        const description = document.getElementById('adDescription').value.trim();
        const district = document.getElementById('adDistrict').value;

        if (!title || (!noPriceCategory && (Number.isNaN(price) || price < 0)) || !seller || !phone || !paymentMethod || !description) {
          formErrorBox.textContent = noPriceCategory
            ? 'Veuillez remplir tous les champs obligatoires.'
            : 'Veuillez remplir tous les champs obligatoires avec un prix valide.';
          formErrorBox.classList.remove('hidden');
          return;
        }
        if (isPhoneBlocked(phone)) {
          formErrorBox.textContent = 'Ce numéro de téléphone a été bloqué : publication d\'annonce impossible.';
          formErrorBox.classList.remove('hidden');
          return;
        }

        let imageList = pendingPhotos.slice(0, 5);
        if (imageList.length) {
          try {
            imageList = await photosToR2(imageList);
          } catch (err) {
            console.error('Transfert photos R2 impossible, repli base64:', err);
          }
        }

        // Mode modification d'une annonce existante
        if (editingAdId) {
          const ad = ads.find((item) => item.id === editingAdId);
          if (ad) {
            ad.title = title;
            ad.category = category;
            ad.price = price;
            ad.condition = condition;
            ad.badge = badge;
            ad.paymentMethod = paymentMethod;
            ad.seller = seller;
            ad.phone = phone;
            ad.district = district;
            ad.description = description;
            ad.date = 'Modifiée le ' + new Date().toLocaleDateString('fr-FR');
            if (imageList.length) {
              ad.image = imageList[0];
              ad.images = imageList;
            }
            saveAds(ads);
            sbUpdate('ads', `id=eq.${encodeURIComponent(ad.id)}`, adToDb(ad)).catch((err) => {
              console.error('Erreur mise à jour Supabase:', err);
              showToast('⚠️ Modification locale uniquement : serveur Supabase injoignable (' + (err && err.message ? err.message : 'erreur inconnue') + ').');
            });
            recordTrafficEvent('publish', `Annonce modifiée par ${seller} : "${title}" (${paymentMethod})`);
            editingAdId = null;
            postAdForm.reset();
            pendingPhotos = [];
            renderPhotoPreview();
            closePostModal();
            renderAds();
            const profilePage = document.getElementById('profilePage');
            if (profilePage && !profilePage.classList.contains('hidden')) renderProfilePage();
            showToast('✅ Annonce mise à jour.');
            return;
          }
          editingAdId = null;
        }

        const newAd = {
          id: 'thies-' + Date.now(),
          title,
          category,
          price,
          condition,
          badge,
          paymentMethod,
          date: 'À l\'instant',
          timestamp: Date.now(),
          seller,
          phone,
          district,
          image: imageList[0] || `https://placehold.co/600x400/ffedd5/9a3412?text=${encodeURIComponent('Thies-Express')}`,
          images: imageList,
          description
        };

        try {
          await sbInsert('ads', adToDb(newAd));
        } catch (err) {
          console.error('Erreur publication Supabase:', err);
          showToast('Publication impossible : vérifiez votre connexion internet.');
          return;
        }
        ads.unshift(newAd);
        saveAds(ads);
        recordTrafficEvent('publish', `Nouvelle annonce publiée par ${seller} : "${title}" (${paymentMethod})`);
        postAdForm.reset();
        pendingPhotos = [];
        renderPhotoPreview();
        closePostModal();
        renderAds();
        notifySavedSearchesOfNewAd(newAd);
        showToast('Votre annonce a bien été publiée sur Thies-Express !');
      }

      // ===== Prévisualisation photos (max 5) =====
      function renderPhotoPreview() {
        const box = document.getElementById('photoPreviewBox');
        if (!box) return;
        if (!pendingPhotos.length) {
          box.classList.add('hidden');
          box.innerHTML = '';
          return;
        }
        box.classList.remove('hidden');
        box.innerHTML = pendingPhotos
          .map((src, index) => `
            <div class="relative aspect-square rounded-lg overflow-hidden border border-stone-200 group">
              <img src="${src}" alt="Photo ${index + 1}" class="w-full h-full object-cover" />
              <button type="button" data-remove-photo="${index}" class="absolute top-1 right-1 w-6 h-6 rounded-full bg-stone-900/80 hover:bg-red-600 text-white text-xs font-bold flex items-center justify-center cursor-pointer" title="Supprimer cette photo">✕</button>
            </div>
          `)
          .join('');
        box.querySelectorAll('[data-remove-photo]').forEach((btn) => {
          btn.addEventListener('click', () => {
            pendingPhotos.splice(Number(btn.getAttribute('data-remove-photo')), 1);
            renderPhotoPreview();
          });
        });
      }

      document.getElementById('adPhotoFile').addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        if (pendingPhotos.length + files.length > 5) {
          showToast('Maximum 5 photos par annonce. Les photos supplémentaires sont ignorées.');
        }
        const room = Math.max(0, 5 - pendingPhotos.length);
        const accepted = files.slice(0, room);
        for (const file of accepted) {
          try {
            const compressed = await readImageFileCompressed(file);
            pendingPhotos.push(compressed);
          } catch (err) {
            console.error('Photo ignorée:', err);
          }
        }
        e.target.value = '';
        renderPhotoPreview();
      });

      // Journal global : dernières actions de TOUS les visiteurs (Supabase).
      // Repli sur le journal local si la table n'est pas encore créée.
      async function loadGlobalTrafficLog(logContainer) {
        try {
          const rows = await sbSelect('traffic_events', 'select=type,detail,created_at&order=created_at.desc&limit=60');
          if (!Array.isArray(rows)) return;
          const typeBadges = {
            visit: { label: 'Visite', cls: 'bg-stone-100 text-stone-700' },
            click: { label: 'Clic', cls: 'bg-pine-50 text-pine-700' },
            search: { label: 'Recherche', cls: 'bg-sky-50 text-sky-700' },
            publish: { label: 'Publication', cls: 'bg-terracotta-50 text-terracotta-700' },
            moderation: { label: 'Modération', cls: 'bg-red-50 text-red-700' }
          };
          logContainer.innerHTML = rows.length ? rows.map((item) => {
            const badge = typeBadges[item.type] || { label: 'Activité', cls: 'bg-stone-100 text-stone-700' };
            const time = item.created_at
              ? new Date(item.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
              : '';
            return `
              <div class="px-4 py-2.5 flex items-start justify-between gap-2.5 hover:bg-stone-50/70">
                <div class="flex items-start gap-2 min-w-0">
                  <span class="px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 mt-0.5 ${badge.cls}">${badge.label}</span>
                  <span class="text-stone-800 leading-snug">${escapeHTML(item.detail)}</span>
                </div>
                <span class="text-stone-400 font-medium shrink-0">${escapeHTML(time)}</span>
              </div>`;
          }).join('') : `<div class="p-4 text-stone-500">Aucune activité enregistrée pour l'instant.</div>`;
        } catch (err) {
          console.error('Journal global indisponible, affichage local:', err);
          // Repli : garder le rendu local déjà effectué par renderAdminDashboard.
        }
      }

      // Logique Espace Administrateur
      function renderAdminDashboard() {
        document.getElementById('adminCurrentUserLabel').textContent = (adminCreds && adminCreds.username) || 'administrateur';
        document.getElementById('statVisits').textContent = String(traffic.visits);
        refreshGlobalVisits();
        document.getElementById('statAds').textContent = String(ads.length);
        document.getElementById('statAdClicks').textContent = String(traffic.adClicks);
        document.getElementById('statSearches').textContent = String(traffic.searches);
        renderAdminTrends();
        renderVerifiedSellersAdmin();
        renderTopViewedAds();
        renderDistrictStats();
        renderBlockedUsersAdmin();
        renderUsersAdmin();
        loadSupportTickets();
        loadAdminRemoteStats();

        const waveCount = ads.filter((a) => a.paymentMethod === 'Wave').length;
        const omCount = ads.filter((a) => a.paymentMethod === 'Orange Money').length;
        const cashCount = ads.filter((a) => !a.paymentMethod || a.paymentMethod === 'Espèces direct').length;

        document.getElementById('paymentBreakdownBox').innerHTML = `
          <div class="p-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 font-semibold">
            Wave : <span class="font-extrabold">${waveCount}</span> annonce(s)
          </div>
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold">
            Orange Money : <span class="font-extrabold">${omCount}</span> annonce(s)
          </div>
          <div class="p-3 rounded-xl bg-pine-50 border border-pine-200 text-pine-900 font-semibold">
            Espèces direct : <span class="font-extrabold">${cashCount}</span> annonce(s)
          </div>
        `;

        const logContainer = document.getElementById('trafficLogList');
        // Journal global (Supabase) : remplace le journal local ci-dessous.
        loadGlobalTrafficLog(logContainer);
        if (!traffic.logs || traffic.logs.length === 0) {
          logContainer.innerHTML = `<div class="p-4 text-stone-500">Chargement du journal global…</div>`;
        } else {
          const typeBadges = {
            visit: { label: 'Visite', cls: 'bg-stone-100 text-stone-700' },
            click: { label: 'Clic', cls: 'bg-pine-50 text-pine-700' },
            search: { label: 'Recherche', cls: 'bg-sky-50 text-sky-700' },
            publish: { label: 'Publication', cls: 'bg-terracotta-50 text-terracotta-700' },
            moderation: { label: 'Modération', cls: 'bg-red-50 text-red-700' }
          };
          logContainer.innerHTML = traffic.logs.map((item) => {
            const badge = typeBadges[item.type] || { label: 'Activité', cls: 'bg-stone-100 text-stone-700' };
            return `
              <div class="px-4 py-2.5 flex items-start justify-between gap-2.5 hover:bg-stone-50/70">
                <div class="flex items-start gap-2 min-w-0">
                  <span class="px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 mt-0.5 ${badge.cls}">${badge.label}</span>
                  <span class="text-stone-800 leading-snug">${escapeHTML(item.detail)}</span>
                </div>
                <span class="text-stone-400 font-medium shrink-0">${escapeHTML(item.time)}</span>
              </div>
            `;
          }).join('');
        }

        const adsContainer = document.getElementById('adminAdsList');
        if (ads.length === 0) {
          adsContainer.innerHTML = `<div class="p-3.5 text-stone-500">Aucune annonce à modérer.</div>`;
        } else {
          adsContainer.innerHTML = ads.map((ad) => `
            <div class="px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="font-bold text-stone-900 truncate">${escapeHTML(ad.title)}</div>
                <div class="text-stone-500 truncate">${escapeHTML(ad.category)} • ${adPriceLabel(ad)} • ${escapeHTML(ad.seller)} (${escapeHTML(ad.paymentMethod || 'Espèces direct')})</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-block-seller="${escapeHTML(normalizePhoneKey(ad.phone))}"
                  class="px-2.5 py-1.5 rounded-lg bg-stone-100 hover:bg-red-100 text-stone-700 font-semibold cursor-pointer"
                  title="Bloquer le vendeur de cette annonce"
                >
                  🚫 Bloquer
                </button>
                <button
                  type="button"
                  data-delete-ad="${escapeHTML(ad.id)}"
                  class="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 font-semibold cursor-pointer"
                >
                  Supprimer
                </button>
              </div>
            </div>
          `).join('');

          adsContainer.querySelectorAll('[data-delete-ad]').forEach((btn) => {
            btn.addEventListener('click', () => {
              deleteAdCompletely(btn.getAttribute('data-delete-ad'));
            });
          });

          adsContainer.querySelectorAll('[data-block-seller]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const key = btn.getAttribute('data-block-seller');
              if (!key) {
                showToast('Pas de numéro pour ce vendeur.');
                return;
              }
              const ok = await blockPhone(key, '');
              if (ok) {
                renderBlockedUsersAdmin();
                recordTrafficEvent('moderation', `Vendeur ${key} bloqué par l'admin`);
                showToast('🚫 Vendeur bloqué.');
              } else {
                showToast('Blocage impossible.');
              }
            });
          });
        }

        applyAdminAdsFilter();
        document.getElementById('newAdminUser').value = adminCreds.username;
        document.getElementById('newAdminPass').value = '';
      }

      // ===== Navigation par onglets de la console admin =====
      function switchAdminTab(name) {
        document.querySelectorAll('#adminModal [data-admin-tab]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.getAttribute('data-admin-tab') === name);
        });
        document.querySelectorAll('#adminModal [data-admin-panel]').forEach((panel) => {
          panel.classList.toggle('hidden', panel.getAttribute('data-admin-panel') !== name);
        });
      }
      document.querySelectorAll('#adminModal [data-admin-tab]').forEach((btn) => {
        btn.addEventListener('click', () => switchAdminTab(btn.getAttribute('data-admin-tab')));
      });

      // Filtre de recherche dans la liste de modération (onglet Annonces)
      function applyAdminAdsFilter() {
        const input = document.getElementById('adminAdsSearch');
        const q = input ? input.value.trim().toLowerCase() : '';
        let total = 0;
        let visible = 0;
        document.querySelectorAll('#adminAdsList > div').forEach((row) => {
          total += 1;
          const match = !q || row.textContent.toLowerCase().includes(q);
          row.classList.toggle('hidden', !match);
          if (match) visible += 1;
        });
        const countEl = document.getElementById('adminAdsCount');
        if (countEl) {
          countEl.textContent = total === 0 ? 'Aucune annonce' : (q ? visible + ' / ' + total + ' annonce(s)' : total + ' annonce(s)');
        }
      }
      const adminAdsSearchInput = document.getElementById('adminAdsSearch');
      if (adminAdsSearchInput) adminAdsSearchInput.addEventListener('input', applyAdminAdsFilter);

      function openAdminModal() {
        adminLoginError.classList.add('hidden');
        if (isAdminAuthenticated) {
          scheduleAdminAutoLogout();
          adminLoginForm.classList.add('hidden');
          adminDashboard.classList.remove('hidden');
          switchAdminTab('overview');
          renderAdminDashboard();
        } else {
          adminDashboard.classList.add('hidden');
          adminLoginForm.classList.remove('hidden');
          document.getElementById('adminUserInput').value = '';
          document.getElementById('adminPassInput').value = '';
        }
        adminModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
      }

      function closeAdminModal() {
        adminModal.classList.add('hidden');
        document.body.style.overflow = '';
      }

      secretAdminTrigger.addEventListener('click', openAdminModal);
      document.getElementById('closeAdminModalBtn').addEventListener('click', closeAdminModal);
      document.getElementById('cancelAdminLoginBtn').addEventListener('click', closeAdminModal);

      // ===== Pages « À propos » et « Confidentialité » (modale info) =====
      const INFO_PAGES = {
        about: {
          title: 'À propos de Thies-Express',
          body: `
            <p class="font-semibold text-stone-900">Thies-Express, le marché local de Thiès 🇸🇳</p>
            <p>Thies-Express est une plateforme gratuite de petites annonces dédiée à Thiès et ses environs. Elle permet aux habitants d'acheter, vendre ou échanger entre eux : véhicules, immobilier, emplois, services, alimentation, mode et bien plus encore.</p>
            <div class="space-y-2">
              <p>✅ <strong>100 % gratuit</strong> — publier une annonce et contacter un vendeur ne coûte rien.</p>
              <p>📍 <strong>Local</strong> — les annonces sont centrées sur Thiès (quartiers, paiement Wave / Orange Money / espèces).</p>
              <p>💬 <strong>Direct</strong> — contactez les vendeurs par message dans l'application ou via WhatsApp.</p>
              <p>🔒 <strong>Modéré</strong> — les comptes et annonces suspects sont contrôlés par l'équipe d'administration.</p>
            </div>
            <p class="text-stone-500 text-xs">Contact & assistance : WhatsApp +221 77 726 86 53 — ou via le bouton d'assistance 💬 du site.</p>
          `
        },
        privacy: {
          title: 'Politique de confidentialité',
          body: `
            <p class="font-semibold text-stone-900">Vos données restent les vôtres</p>
            <p>Cette page décrit quelles informations Thies-Express collecte, pourquoi, et comment vous pouvez les contrôler.</p>
            <div class="space-y-3">
              <div>
                <p class="font-semibold text-stone-800">📦 Données collectées</p>
                <p>Uniquement ce qui est nécessaire au fonctionnement : nom ou pseudonyme du vendeur, numéro de téléphone (ou e-mail), adresse (facultatif), contenu des annonces et photos, messages échangés entre acheteurs et vendeurs, statistiques de visite anonymisées.</p>
              </div>
              <div>
                <p class="font-semibold text-stone-800">🎯 Utilisation</p>
                <p>Vos données servent uniquement à afficher vos annonces, permettre la messagerie, lutter contre les fraudes et améliorer le site. Elles ne sont jamais vendues ni transmises à des tiers à des fins publicitaires.</p>
              </div>
              <div>
                <p class="font-semibold text-stone-800">🔐 Conservation et sécurité</p>
                <p>Les données sont hébergées sur des serveurs sécurisés (Supabase, Cloudflare). L'accès est limité à l'administration du site. Vous pouvez demander la suppression de votre compte et de vos annonces à tout moment.</p>
              </div>
              <div>
                <p class="font-semibold text-stone-800">⚖️ Vos droits</p>
                <p>Vous pouvez consulter, corriger ou supprimer vos informations. Pour cela, contactez l'administration par WhatsApp au +221 77 726 86 53 ou via le bouton d'assistance du site.</p>
              </div>
              <div>
                <p class="font-semibold text-stone-800">🍪 Cookies et stockage local</p>
                <p>Le site n'utilise pas de cookies publicitaires. Le stockage local de votre navigateur sert uniquement à vous maintenir connecté et à accélérer l'affichage hors-ligne.</p>
              </div>
            </div>
            <p class="text-stone-500 text-xs">Dernière mise à jour : décembre 2026.</p>
          `
        }
      };

      function openInfoModal(pageKey) {
        const page = INFO_PAGES[pageKey];
        if (!page) return;
        document.getElementById('infoModalTitle').textContent = page.title;
        document.getElementById('infoModalBody').innerHTML = page.body;
        document.getElementById('infoModal').classList.remove('hidden');
        document.body.style.overflow = 'hidden';
      }
      function closeInfoModal() {
        document.getElementById('infoModal').classList.add('hidden');
        document.body.style.overflow = '';
      }
      document.getElementById('footerAboutBtn').addEventListener('click', () => openInfoModal('about'));
      document.getElementById('footerPrivacyBtn').addEventListener('click', () => openInfoModal('privacy'));
      document.getElementById('closeInfoModalBtn').addEventListener('click', closeInfoModal);
      document.getElementById('infoModalOkBtn').addEventListener('click', closeInfoModal);
      document.getElementById('infoModal').addEventListener('click', (e) => { if (e.target.id === 'infoModal') closeInfoModal(); });

      // Bouton « Déconnexion admin » du tableau de bord : ferme la session et le modal.
      document.getElementById('adminLogoutBtn').addEventListener('click', () => {
        isAdminAuthenticated = false;
        clearTimeout(adminSessionTimeout);
        closeAdminModal();
        showToast('Déconnecté du mode administrateur.');
      });

      adminLoginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const now = Date.now();
        if (now < adminLockedUntil) {
          const remainingSec = Math.ceil((adminLockedUntil - now) / 1000);
          adminLoginError.textContent = `Trop de tentatives. Réessayez dans ${remainingSec} secondes.`;
          adminLoginError.classList.remove('hidden');
          return;
        }
        const adminUser = document.getElementById('adminUserInput').value.trim();
        const adminPass = document.getElementById('adminPassInput').value;
        const enteredHash = await hashSecret(adminPass);

        let authenticated = false;
        try {
          const adminKey = 'admin:' + adminUser.toLowerCase();
          // Sécurité : vérification stricte côté base via la fonction RPC admin_login.
          // Aucune création automatique ni repli côté client : seul un compte admin
          // EXISTANT avec le bon mot de passe peut se connecter.
          authenticated = Boolean(await sbRpc('admin_login', { p_admin_key: adminKey, p_password_hash: enteredHash }));
        } catch (err) {
          console.error('Supabase admin indisponible:', err);
          adminFailedAttempts += 1;
          adminLoginError.textContent = 'Connexion impossible : serveur momentanément injoignable. Réessayez dans quelques secondes.';
          adminLoginError.classList.remove('hidden');
          return;
        }
        if (!authenticated) {
          adminFailedAttempts += 1;
          if (adminFailedAttempts >= ADMIN_MAX_ATTEMPTS) {
            adminFailedAttempts = 0;
            adminLockedUntil = Date.now() + ADMIN_LOCKOUT_MS;
            adminLoginError.textContent = 'Trop de tentatives : accès administrateur verrouillé pendant 2 minutes.';
          } else {
            adminLoginError.textContent = 'Identifiant ou mot de passe administrateur incorrect.';
          }
          adminLoginError.classList.remove('hidden');
          return;
        }
        adminFailedAttempts = 0;
        adminLockedUntil = 0;
        isAdminAuthenticated = true;
        adminCreds = { username: adminUser, passwordHash: enteredHash };
        saveAdminCreds(adminCreds);
        adminLoginError.classList.add('hidden');
        adminLoginForm.classList.add('hidden');
        adminDashboard.classList.remove('hidden');
        scheduleAdminAutoLogout();
        switchAdminTab('overview');
        renderAdminDashboard();
        showToast('Connecté en tant qu\'administrateur.');
      });

      function triggerFileDownload(filename, content, mimeType) {
        try {
          const blob = new Blob([content], { type: mimeType });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
          console.error('Erreur export fichier:', err);
          showToast('Impossible de télécharger le fichier.');
        }
      }

      document.getElementById('exportJsonBtn').addEventListener('click', () => {
        const payload = JSON.stringify({ exportedAt: new Date().toISOString(), ads, traffic }, null, 2);
        triggerFileDownload('thies-express-sauvegarde.json', payload, 'application/json;charset=utf-8');
        showToast('Export JSON téléchargé.');
      });

      document.getElementById('exportCsvBtn').addEventListener('click', () => {
        const headers = ['id', 'titre', 'categorie', 'prix_fcfa', 'etat', 'paiement_exige', 'vendeur', 'telephone', 'date'];
        const rows = ads.map((ad) => [
          ad.id,
          ad.title,
          ad.category,
          ad.price,
          ad.condition || '',
          ad.paymentMethod || 'Espèces direct',
          ad.seller,
          ad.phone,
          ad.date || ''
        ].map(escapeCsvCell).join(','));
        const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
        triggerFileDownload('thies-express-annonces.csv', csvContent, 'text/csv;charset=utf-8');
        showToast('Export CSV téléchargé.');
      });

      document.getElementById('resetTrafficBtn').addEventListener('click', () => {
        traffic = createDefaultTraffic();
        saveTraffic();
        renderAdminDashboard();
        showToast('Statistiques de trafic réinitialisées.');
      });

      document.getElementById('adminCredentialsForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const nextUser = document.getElementById('newAdminUser').value.trim();
        const nextPass = document.getElementById('newAdminPass').value;
        if (!nextUser || nextPass.length < 6) {
          showToast('Saisissez un identifiant et un mot de passe d\'au moins 6 caractères.');
          return;
        }
        const nextPassHash = await hashSecret(nextPass);
        const previousAdminKey = adminCreds && adminCreds.username ? 'admin:' + adminCreds.username.toLowerCase() : null;
        adminCreds = { username: nextUser, passwordHash: nextPassHash };
        saveAdminCreds(adminCreds);
        sbUpsert('accounts', [{ phone_key: 'admin:' + nextUser.toLowerCase(), name: nextUser, phone: '', password_hash: nextPassHash, default_payment: '' }])
          .catch((err) => console.error('Erreur synchronisation admin Supabase:', err));
        if (previousAdminKey && previousAdminKey !== 'admin:' + nextUser.toLowerCase()) {
          sbDelete('accounts', `phone_key=eq.${encodeURIComponent(previousAdminKey)}`).catch(() => {});
        }
        renderAdminDashboard();
        showToast('Vos identifiants administrateur ont été mis à jour avec hachage SHA-256.');
      });

      // Fermeture des modales au clic sur l'arrière-plan ou Échap
      [accountModal, postModal, detailModal].forEach((modal) => {
        modal.addEventListener('click', (e) => {
          if (e.target === modal) {
            modal.classList.add('hidden');
            document.body.style.overflow = '';
          }
        });
      });

      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          openAdminModal();
          return;
        }
        if (e.key === 'Escape') {
          closeAccountModal();
          closePostModal();
          closeDetailModal();
          closeAdminModal();
          closeProfilePage();
        }
      });

      // ===== Notes & avis (Supabase table reviews) =====
      function renderRatingLine(adId) {
        const entry = reviewsByAd[adId];
        if (!entry || !entry.count) return '';
        const full = Math.round(entry.avg);
        const stars = '★'.repeat(full) + '☆'.repeat(5 - full);
        return `<div class="mt-1.5 text-[11px] font-bold text-amber-600">${stars} <span class="text-stone-400 font-medium">(${entry.count} avis)</span></div>`;
      }

      async function loadReviewsFromSupabase() {
        try {
          const rows = await sbSelect('reviews', 'select=ad_id,rating&order=created_at.desc&limit=1000');
          const map = {};
          rows.forEach((row) => {
            const entry = map[row.ad_id] || { sum: 0, count: 0 };
            entry.sum += Number(row.rating) || 0;
            entry.count += 1;
            entry.avg = entry.sum / entry.count;
            map[row.ad_id] = entry;
          });
          reviewsByAd = map;
          renderAds();
        } catch (err) {
          console.error('Avis indisponibles:', err);
        }
      }

      // Liste des avis d'une annonce, affichée dans la fiche détaillée.
      async function loadReviewsForAd(adId) {
        const container = document.getElementById('detailReviewsList');
        if (!container) return;
        try {
          const rows = await sbSelect('reviews', `ad_id=eq.${encodeURIComponent(adId)}&select=rating,comment,author,created_at&order=created_at.desc&limit=20`);
          if (!rows.length) {
            container.innerHTML = '<p class="text-sm text-stone-400">Aucun avis pour le moment. Soyez le premier à noter cet article !</p>';
            return;
          }
          container.innerHTML = rows.map((row) => {
            const rating = Math.min(5, Math.max(0, Number(row.rating) || 0));
            const date = row.created_at ? new Date(row.created_at).toLocaleDateString('fr-FR') : '';
            return `
              <div class="pb-3 border-b border-stone-100 last:border-0 last:pb-0">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-amber-500 text-sm">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</span>
                  <span class="text-[11px] text-stone-400">${escapeHTML(date)}</span>
                </div>
                ${row.comment ? `<p class="mt-1 text-sm text-stone-800 leading-snug">${escapeHTML(row.comment)}</p>` : ''}
                <p class="mt-1 text-xs font-semibold text-stone-500">${escapeHTML(row.author || 'Acheteur Thiès-Express')}</p>
              </div>`;
          }).join('');
        } catch (err) {
          console.error('Avis détaillés indisponibles:', err);
          container.innerHTML = '<p class="text-sm text-stone-400">Avis momentanément indisponibles.</p>';
        }
      }

      async function submitReview(adId, rating, comment, authorName) {
        await sbInsert('reviews', { ad_id: adId, rating, comment: comment || '', author: authorName || '' });
        await loadReviewsFromSupabase();
        showToast('Merci pour votre avis !');
      }

      // ===== Vendeurs vérifiés (Supabase table verified_sellers) =====
      async function loadVerifiedSellers() {
        try {
          const rows = await sbSelectWithRetry('verified_sellers', 'select=phone_key&limit=1000');
          verifiedSellers = new Set(rows.map((row) => String(row.phone_key)));
          renderAds();
        } catch (err) {
          console.error('Vendeurs vérifiés indisponibles:', err);
        }
      }

      // ===== Recherches enregistrées (localStorage) =====
      function loadSavedSearches() {
        try {
          const raw = localStorage.getItem(STORAGE_SAVED_SEARCHES_KEY);
          return raw ? JSON.parse(raw) : [];
        } catch (err) {
          return [];
        }
      }

      function persistSavedSearches() {
        try {
          localStorage.setItem(STORAGE_SAVED_SEARCHES_KEY, JSON.stringify(savedSearches));
        } catch (err) {
          console.error('Erreur sauvegarde recherches:', err);
        }
      }

      function describeSearchState() {
        const parts = [];
        if (state.search) parts.push(`"${state.search}"`);
        if (state.category) parts.push(state.category);
        if (state.minPrice !== null && !Number.isNaN(state.minPrice)) parts.push(`≥ ${formatFCFA(state.minPrice)}`);
        if (state.maxPrice !== null && !Number.isNaN(state.maxPrice)) parts.push(`≤ ${formatFCFA(state.maxPrice)}`);
        if (state.payment) parts.push(state.payment);
        if (state.district) parts.push(state.district);
        return parts.join(' • ') || 'Toutes les annonces';
      }

      function renderSavedSearchesBar() {
        const bar = document.getElementById('savedSearchesBar');
        if (!savedSearches.length) {
          bar.classList.add('hidden');
          bar.innerHTML = '';
          return;
        }
        bar.classList.remove('hidden');
        bar.innerHTML = savedSearches
          .map((entry, index) => `
            <span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-semibold whitespace-nowrap">
              🔔 ${escapeHTML(entry.label)} <span class="text-sky-500">(${entry.hits})</span>
              <button type="button" data-remove-search="${index}" class="ml-1 text-sky-400 hover:text-red-600 cursor-pointer" title="Supprimer">✕</button>
            </span>
          `)
          .join('');
        bar.querySelectorAll('[data-remove-search]').forEach((btn) => {
          btn.addEventListener('click', () => {
            savedSearches.splice(Number(btn.getAttribute('data-remove-search')), 1);
            persistSavedSearches();
            renderSavedSearchesBar();
          });
        });
      }

      function matchAdAgainstLabel(ad, label) {
        // Label simple : on re-filtre avec l'état courant simulé via mots-clés
        const query = label.toLowerCase();
        const haystack = [ad.title, ad.description, ad.category, ad.paymentMethod, ad.district]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return query
          .split('•')
          .map((part) => part.trim().replace(/"/g, '').replace(/^[≥≤]\s*/, ''))
          .filter(Boolean)
          .every((part) => haystack.includes(part));
      }

      function notifySavedSearchesOfNewAd(newAd) {
        let matched = 0;
        savedSearches.forEach((entry) => {
          if (matchAdAgainstLabel(newAd, entry.label)) entry.hits += 1;
        });
        if (matched > 0) {
          persistSavedSearches();
          renderSavedSearchesBar();
          showToast(`🔔 Votre annonce correspond à ${matched} de vos recherches enregistrées !`);
        }
      }

      // ===== Vue d'une annonce (compteur global) =====
      function recordAdView(adId) {
        sbInsert('ad_views', { ad_id: adId }).catch(() => {});
      }

      async function loadAdViewCounts() {
        // Mise en cache 10 min : évite de re-télécharger 5000 lignes à chaque visite
        try {
          const cached = JSON.parse(sessionStorage.getItem('thies_view_counts') || 'null');
          if (cached && Date.now() - cached.ts < 600000) {
            window.__adViewCounts = cached.counts;
            return;
          }
        } catch (e) { /* ignore */ }
        try {
          const rows = await sbSelect('ad_views', 'select=ad_id&limit=5000');
          const counts = {};
          rows.forEach((row) => {
            counts[row.ad_id] = (counts[row.ad_id] || 0) + 1;
          });
          window.__adViewCounts = counts;
          try { sessionStorage.setItem('thies_view_counts', JSON.stringify({ ts: Date.now(), counts })); } catch (e) { /* ignore */ }
        } catch (err) {
          console.error('Compteurs de vues indisponibles:', err);
        }
      }

      // ===== Messagerie (Supabase table messages) =====
      const contactModal = document.getElementById('contactModal');
      const contactForm = document.getElementById('contactForm');
      const inboxModal = document.getElementById('inboxModal');

      function openContactModal(adId) {
        const ad = ads.find((item) => item.id === adId);
        if (!ad) return;
        currentContactAdId = adId;
        document.getElementById('contactModalSubtitle').textContent = `Annonce : ${ad.title} — vendeur ${ad.seller}`;
        const phoneWrap = document.getElementById('contactPhoneWrap');
        const phoneInput = document.getElementById('contactPhoneInput');
        if (currentAccount && currentAccount.phone) {
          phoneWrap.classList.add('hidden');
        } else {
          phoneWrap.classList.remove('hidden');
          phoneInput.value = '';
        }
        document.getElementById('contactBodyInput').value = '';
        contactModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
      }

      function closeContactModal() {
        contactModal.classList.add('hidden');
        document.body.style.overflow = '';
        currentContactAdId = null;
      }

      contactForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const ad = ads.find((item) => item.id === currentContactAdId);
        if (!ad) return;
        const body = document.getElementById('contactBodyInput').value.trim();
        const fromPhone = currentAccount && currentAccount.phone
          ? normalizePhoneKey(currentAccount.phone)
          : normalizePhoneKey(document.getElementById('contactPhoneInput').value);
        if (!body) return;
        if (!fromPhone || fromPhone.length < 7) {
          showToast('Veuillez indiquer un numéro de téléphone valide.');
          return;
        }
        if (isPhoneBlocked(fromPhone)) {
          showToast('Ce compte a été bloqué : envoi de message impossible.');
          return;
        }
        try {
          await sbInsert('messages', {
            ad_id: ad.id,
            ad_title: ad.title,
            from_phone: fromPhone,
            from_name: (currentAccount && currentAccount.name) || 'Acheteur Thies-Express',
            to_phone: normalizePhoneKey(ad.phone),
            to_name: ad.seller,
            body
          });
          closeContactModal();
          showToast('Message envoyé au vendeur ! Il vous répondra sur WhatsApp ou par téléphone.');
          recordTrafficEvent('click', `Message envoyé pour "${ad.title}"`);
        } catch (err) {
          console.error('Erreur envoi message:', err);
          showToast('Envoi impossible : vérifiez votre connexion.');
        }
      });

      document.getElementById('closeContactModalBtn').addEventListener('click', closeContactModal);
      document.getElementById('cancelContactBtn').addEventListener('click', closeContactModal);

      async function openInbox() {
        if (!currentAccount || !currentAccount.phone) {
          showToast('Connectez-vous à votre compte vendeur pour voir vos messages.');
          return;
        }
        const myList = document.getElementById('inboxList');
        myList.innerHTML = '<div class="text-stone-500">Chargement…</div>';
        inboxModal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        try {
          const rows = await sbSelect('messages', `to_phone=eq.${encodeURIComponent(normalizePhoneKey(currentAccount.phone))}&order=created_at.desc&limit=100`);
          if (!rows.length) {
            myList.innerHTML = '<div class="text-stone-500">Aucun message reçu pour le moment.</div>';
            return;
          }
          myList.innerHTML = rows
            .map((msg) => `
              <div class="p-3.5 rounded-xl border border-stone-200 bg-stone-50/60">
                <div class="flex items-center justify-between gap-2">
                  <div class="font-bold text-stone-900 truncate">${escapeHTML(msg.from_name || 'Acheteur')} — ${escapeHTML(msg.from_phone)}</div>
                  <div class="text-[11px] text-stone-400 shrink-0">${new Date(msg.created_at).toLocaleString('fr-FR')}</div>
                </div>
                <div class="text-xs text-stone-500 mt-0.5">Annonce : ${escapeHTML(msg.ad_title || '')}</div>
                <div class="text-sm text-stone-800 mt-1.5 whitespace-pre-line">${escapeHTML(msg.body)}</div>
                <div class="mt-2 flex flex-wrap gap-2">
                  <a href="tel:${escapeHTML(msg.from_phone)}" class="px-3 py-1.5 rounded-lg bg-stone-900 text-white text-[11px] font-bold">Appeler</a>
                  <a href="https://wa.me/${escapeHTML(buildWhatsAppNumber(msg.from_phone))}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-lg bg-pine-700 text-white text-[11px] font-bold">WhatsApp</a>
                </div>
              </div>
            `)
            .join('');
        } catch (err) {
          console.error('Erreur boîte de réception:', err);
          myList.innerHTML = '<div class="text-red-600">Impossible de charger vos messages.</div>';
        }
      }

      document.getElementById('openInboxBtn').addEventListener('click', () => {
        closeAccountModal();
        openInbox();
      });
      document.getElementById('closeInboxModalBtn').addEventListener('click', () => {
        inboxModal.classList.add('hidden');
        document.body.style.overflow = '';
      });

      // ===== Partage & lien profond =====
      function adShareUrl(adId) {
        // URL dédiée par annonce : le Worker Cloudflare y sert les meta tags
        // Open Graph (og:image = photo de l'annonce) que WhatsApp/Facebook lisent
        // côté serveur, puis redirige vers le site (#ad-<id>).
        // Le lien habituel avec # fragment ne peut pas afficher de photo : les
        // plateformes de messagerie ignorent la partie # de l'URL.
        return `https://thies-photos.gocheikh1.workers.dev/og/${encodeURIComponent(adId)}`;
      }

      function shareAd(ad) {
        const url = adShareUrl(ad.id);
        const text = `Thies-Express — ${ad.title} : ${adPriceLabel(ad)}`;
        if (navigator.share) {
          navigator.share({ title: text, text, url }).catch(() => {});
          return;
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(text + ' ' + url)}`, '_blank', 'noopener');
      }

      function openAdFromHash() {
        let hash = '';
        try {
          hash = decodeURIComponent(location.hash || '');
        } catch (err) {
          console.warn('Hash URL ignoré (encodage invalide).');
          return;
        }
        const match = hash.match(/^#ad-(.+)$/);
        if (match) {
          const ad = ads.find((item) => item.id === match[1]);
          if (ad) openDetailModal(ad.id);
        }
      }

      // ===== Admin : stats plateforme (Supabase) =====
      async function loadAdminRemoteStats() {
        const set = (id, val) => {
          const el = document.getElementById(id);
          if (el) el.textContent = val;
        };
        try {
          const [accounts, views, reviewsCount, messagesCount] = await Promise.all([
            sbCount('accounts', 'select=phone_key'),
            sbCount('ad_views', 'select=id'),
            sbCount('reviews', 'select=id'),
            sbCount('messages', 'select=id')
          ]);
          set('statAccounts', accounts == null ? '—' : String(accounts));
          set('statAdViews', views == null ? '—' : String(views));
          set('statReviews', reviewsCount == null ? '—' : String(reviewsCount));
          set('statMessages', messagesCount == null ? '—' : String(messagesCount));
        } catch (err) {
          console.error('Stats admin indisponibles:', err);
        }
      }

      // ===== Admin : gestion des vendeurs vérifiés =====
      function renderVerifiedSellersAdmin() {
        const list = document.getElementById('verifiedSellersList');
        if (!list) return;
        if (!verifiedSellers.size) {
          list.innerHTML = '<div class="text-stone-500">Aucun vendeur vérifié pour le moment.</div>';
          return;
        }
        list.innerHTML = [...verifiedSellers]
          .map(
            (key) => `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-pine-50 border border-pine-200">
              <span class="font-semibold text-stone-800">✓ ${escapeHTML(key)}</span>
              <button type="button" data-unverify="${escapeHTML(key)}" class="px-2 py-1 rounded-md bg-red-50 hover:bg-red-100 text-red-700 font-semibold cursor-pointer">Retirer</button>
            </div>
          `
          )
          .join('');
        list.querySelectorAll('[data-unverify]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const key = btn.getAttribute('data-unverify');
            try {
              await sbDelete('verified_sellers', `phone_key=eq.${encodeURIComponent(key)}`);
              verifiedSellers.delete(key);
              renderAds();
              renderVerifiedSellersAdmin();
              recordTrafficEvent('moderation', `Vendeur ${key} retiré des vérifiés`);
              showToast('Vendeur retiré des vérifiés.');
            } catch (err) {
              showToast('Suppression impossible.');
            }
          });
        });
      }

      document.getElementById('addVerifiedSellerBtn').addEventListener('click', async () => {
        const input = document.getElementById('newVerifiedPhone');
        const key = normalizePhoneKey(input.value);
        if (!key || key.length < 7) {
          showToast('Numéro invalide.');
          return;
        }
        try {
          await sbUpsert('verified_sellers', { phone_key: key });
          verifiedSellers.add(key);
          input.value = '';
          renderAds();
          renderVerifiedSellersAdmin();
          recordTrafficEvent('moderation', `Vendeur vérifié ajouté (${key})`);
          showToast('✓ Vendeur vérifié.');
        } catch (err) {
          showToast('Ajout impossible.');
        }
      });

      // ===== Propriété d'une annonce & statut vendu =====
      function isAdOwner(ad) {
        if (!currentAccount) return false;
        const mine = normalizePhoneKey(currentAccount.phone);
        const theirs = normalizePhoneKey(ad.phone);
        if (mine && theirs && mine === theirs) return true;
        return Boolean(currentAccount.name) && ad.seller === currentAccount.name;
      }

      async function setAdStatus(adId, status) {
        const ad = ads.find((item) => item.id === adId);
        if (!ad) return;
        ad.status = status;
        saveAds(ads);
        try {
          await sbUpdate('ads', `id=eq.${encodeURIComponent(adId)}`, { status });
        } catch (err) {
          console.error('Supabase statut indisponible:', err);
        }
        renderAds();
        recordTrafficEvent('click', `Annonce "${ad.title}" marquée ${status === 'vendu' ? 'VENDUE' : 'de nouveau en vente'}`);
        showToast(status === 'vendu' ? '✅ Annonce marquée vendue.' : '↩️ Annonce remise en vente.');
        if (!detailModal.classList.contains('hidden')) openDetailModal(adId, true);
      }

      // ===== Suppression d'annonce (admin, tous points d'entrée) =====
      // Liste locale des annonces supprimées hors ligne : empêche leur « résurrection »
      // par l'actualisation automatique toutes les 60 s quand Supabase a été injoignable.
      const DELETED_ADS_KEY = 'thies_express_deleted_ads_v1';
      function getDeletedAdIds() {
        try { return JSON.parse(localStorage.getItem(DELETED_ADS_KEY) || '[]'); } catch (e) { return []; }
      }
      function addDeletedAdId(id) {
        const list = getDeletedAdIds();
        if (!list.includes(id)) { list.push(id); localStorage.setItem(DELETED_ADS_KEY, JSON.stringify(list)); }
      }
      async function sbDeleteWithRetry(table, query, tries = 3) {
        let lastErr;
        for (let i = 0; i < tries; i++) {
          try { return await sbDelete(table, query); }
          catch (err) { lastErr = err; if (i < tries - 1) await new Promise((r) => setTimeout(r, 700 * (i + 1))); }
        }
        throw lastErr;
      }
      function deleteAdCompletely(id) {
        const ad = ads.find((item) => item.id === id);
        if (!ad) return;
        if (!confirm(`Supprimer définitivement l'annonce « ${ad.title} » ?`)) return;
        ads = ads.filter((item) => item.id !== id);
        saveAds(ads);
        sbDeleteWithRetry('ads', `id=eq.${encodeURIComponent(id)}`)
          .then(() => { addDeletedAdId(id); })
          .catch((err) => {
            console.error('Erreur suppression Supabase:', err);
            addDeletedAdId(id);
            showToast('⚠️ Suppression locale uniquement : serveur Supabase injoignable (' + (err && err.message ? err.message : 'erreur inconnue') + '). L\'annonce ne réapparaîtra pas.');
          });
        recordTrafficEvent('moderation', `Annonce supprimée par l'admin (ID ${id})`);
        renderAds();
        if (isAdminAuthenticated && !adminModal.classList.contains('hidden')) renderAdminDashboard();
        showToast('Annonce supprimée.');
      }

      // ===== Admin : liste des utilisateurs inscrits =====
      async function renderUsersAdmin() {
        const list = document.getElementById('usersListAdmin');
        if (!list) return;
        list.innerHTML = '<div class="p-3.5 text-stone-500">Chargement…</div>';
        try {
          const rows = await sbSelectWithRetry('accounts', 'select=phone_key,name,phone,default_payment,created_at&order=created_at.desc&limit=500');
          const countEl = document.getElementById('usersListCount');
          if (countEl) countEl.textContent = rows.length + ' compte(s)';
          if (!rows.length) {
            list.innerHTML = '<div class="p-3.5 text-stone-500">Aucun utilisateur inscrit pour le moment.</div>';
            return;
          }
          list.innerHTML = rows.map((row) => {
            const key = String(row.phone_key || '');
            const isAdminRow = key.startsWith('admin:');
            const phone = isAdminRow ? '' : String(row.phone || '');
            const userKey = isAdminRow ? '' : normalizePhoneKey(phone || key);
            const blocked = Boolean(userKey) && blockedPhones.has(userKey);
            const verified = Boolean(userKey) && verifiedSellers.has(userKey);
            const date = row.created_at ? new Date(row.created_at).toLocaleDateString('fr-FR') : '';
            const displayName = isAdminRow ? key.replace(/^admin:/i, '') : String(row.name || 'Sans nom');
            const badges = [
              isAdminRow ? '<span class="px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-700 font-bold">🛡️ Admin</span>' : '',
              blocked ? '<span class="px-1.5 py-0.5 rounded-md bg-red-50 text-red-700 font-bold">🚫 Bloqué</span>' : '',
              verified ? '<span class="px-1.5 py-0.5 rounded-md bg-pine-50 text-pine-700 font-bold">✓ Vérifié</span>' : ''
            ].filter(Boolean).join(' ');
            const action = isAdminRow
              ? ''
              : `<button type="button" data-toggle-block-user="${escapeHTML(userKey)}" class="px-2 py-1 rounded-md ${blocked ? 'bg-white border border-stone-200 hover:bg-stone-100 text-stone-700' : 'bg-red-50 hover:bg-red-100 text-red-700'} font-semibold cursor-pointer">${blocked ? 'Débloquer' : '🚫 Bloquer'}</button><button type="button" data-delete-user="${escapeHTML(userKey)}" class="px-2 py-1 rounded-md bg-red-100 hover:bg-red-200 text-red-800 font-semibold cursor-pointer" title="Supprimer définitivement ce compte">🗑️ Supprimer</button>`;
            return `
              <div class="px-3 py-2.5 flex flex-col gap-1.5">
                <div class="min-w-0">
                  <div class="font-bold text-stone-900">${escapeHTML(displayName)} ${badges}</div>
                  <div class="text-stone-500">${isAdminRow ? '' : escapeHTML(phone || key)}${date ? ' • inscrit le ' + date : ''}</div>
                </div>
                ${action ? `<div class="flex items-center gap-1.5 flex-wrap">${action}</div>` : ''}
              </div>
            `;
          }).join('');
          list.querySelectorAll('[data-toggle-block-user]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const key = btn.getAttribute('data-toggle-block-user');
              if (!key) return;
              if (blockedPhones.has(key)) {
                await unblockPhone(key);
                showToast('Utilisateur débloqué.');
              } else {
                const ok = await blockPhone(key, '');
                if (!ok) { showToast('Blocage impossible.'); return; }
                showToast('🚫 Utilisateur bloqué.');
              }
              recordTrafficEvent('moderation', `Utilisateur ${key} ${blockedPhones.has(key) ? 'débloqué' : 'bloqué'} par l'admin`);
              renderUsersAdmin();
              renderBlockedUsersAdmin();
            });
          });
          list.querySelectorAll('[data-delete-user]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const key = btn.getAttribute('data-delete-user');
              if (!key) return;
              if (!confirm(`Supprimer définitivement le compte « ${key} » ?\n\nLe compte et son mot de passe seront effacés. Ses annonces restent en ligne.`)) return;
              try {
                await sbDelete('accounts', `phone_key=eq.${encodeURIComponent(key)}`);
                blockedPhones.delete(key);
                showToast('🗑️ Compte supprimé.');
                recordTrafficEvent('moderation', `Compte ${key} supprimé par l'admin`);
                renderUsersAdmin();
                renderBlockedUsersAdmin();
              } catch (err) {
                console.error('Erreur suppression compte:', err);
                showToast('⚠️ Suppression du compte impossible (' + (err && err.message ? err.message : 'erreur inconnue') + ').');
              }
            });
          });
        } catch (err) {
          console.error('Liste des utilisateurs indisponible:', err);
          const detail = err && err.message ? err.message : String(err);
          list.innerHTML = '<div class="p-3.5 text-red-600">Liste indisponible : ' + escapeHTML(detail) + '</div>';
        }
      }

      // ===== Blocage d'utilisateurs (admin) =====
      function isPhoneBlocked(phone) {
        const key = normalizePhoneKey(phone);
        return Boolean(key) && blockedPhones.has(key);
      }

      async function loadBlockedUsers() {
        try {
          const rows = await sbSelectWithRetry('blocked_users', 'select=phone_key&limit=2000');
          blockedPhones = new Set(rows.map((row) => String(row.phone_key)));
        } catch (err) {
          console.error('Liste de blocage indisponible:', err);
        }
      }

      async function blockPhone(key, reason) {
        try {
          await sbUpsert('blocked_users', { phone_key: key, reason: reason || '' });
          blockedPhones.add(key);
          return true;
        } catch (err) {
          console.error('Blocage impossible:', err);
          return false;
        }
      }

      async function unblockPhone(key) {
        await sbDelete('blocked_users', `phone_key=eq.${encodeURIComponent(key)}`);
        blockedPhones.delete(key);
      }

      function renderBlockedUsersAdmin() {
        const list = document.getElementById('blockedUsersList');
        if (!list) return;
        if (!blockedPhones.size) {
          list.innerHTML = '<div class="text-stone-500">Aucun utilisateur bloqué.</div>';
          return;
        }
        list.innerHTML = [...blockedPhones]
          .map(
            (key) => `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200">
              <span class="font-semibold text-stone-800">🚫 ${escapeHTML(key)}</span>
              <button type="button" data-unblock="${escapeHTML(key)}" class="px-2 py-1 rounded-md bg-white border border-stone-200 hover:bg-stone-100 text-stone-700 font-semibold cursor-pointer">Débloquer</button>
            </div>
          `
          )
          .join('');
        list.querySelectorAll('[data-unblock]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await unblockPhone(btn.getAttribute('data-unblock'));
              renderBlockedUsersAdmin();
              recordTrafficEvent('moderation', `Utilisateur débloqué`);
              showToast('Utilisateur débloqué.');
            } catch (err) {
              showToast('Action impossible.');
            }
          });
        });
      }

      document.getElementById('blockUserBtn').addEventListener('click', async () => {
        const input = document.getElementById('newBlockedPhone');
        const key = normalizePhoneKey(input.value);
        if (!key || key.length < 7) {
          showToast('Numéro invalide.');
          return;
        }
        if (blockedPhones.has(key)) {
          showToast('Ce numéro est déjà bloqué.');
          return;
        }
        const ok = await blockPhone(key, '');
        if (ok) {
          input.value = '';
          renderBlockedUsersAdmin();
          recordTrafficEvent('moderation', `Utilisateur bloqué par l'admin (${key})`);
          showToast('🚫 Utilisateur bloqué.');
        } else {
          showToast('Blocage impossible.');
        }
      });

      // ===== Admin : top vues & quartiers =====
      function renderTopViewedAds() {
        const box = document.getElementById('topViewedAdsList');
        if (!box) return;
        const counts = window.__adViewCounts || {};
        const rows = ads
          .map((ad) => ({ ad, views: counts[ad.id] || 0 }))
          .sort((a, b) => b.views - a.views)
          .slice(0, 6);
        if (!rows.length) {
          box.innerHTML = '<div class="p-3.5 text-stone-500">Aucune annonce.</div>';
          return;
        }
        box.innerHTML = rows
          .map(
            ({ ad, views }) => `
            <div class="px-3.5 py-2 flex items-center justify-between gap-2">
              <span class="truncate font-semibold text-stone-800">${escapeHTML(ad.title)}</span>
              <span class="shrink-0 font-bold text-amber-700">👁 ${views}</span>
            </div>
          `
          )
          .join('');
      }

      function renderDistrictStats() {
        const box = document.getElementById('districtStatsBox');
        if (!box) return;
        const byDistrict = {};
        ads.forEach((ad) => {
          const key = ad.district || 'Non précisé';
          byDistrict[key] = (byDistrict[key] || 0) + 1;
        });
        const rows = Object.entries(byDistrict).sort((a, b) => b[1] - a[1]);
        if (!rows.length) {
          box.innerHTML = '<div class="p-3.5 text-stone-500">Aucune annonce.</div>';
          return;
        }
        box.innerHTML = rows
          .map(
            ([name, count]) => `
            <div class="px-3.5 py-2 flex items-center justify-between gap-2">
              <span class="truncate">${escapeHTML(name)}</span>
              <span class="shrink-0 font-bold">${count} annonce(s)</span>
            </div>
          `
          )
          .join('');
      }

      // ===== Tendances admin =====
      function renderAdminTrends() {
        const box = document.getElementById('adminTrendsBox');
        if (!box) return;
        const byCategory = {};
        ads.forEach((ad) => {
          const entry = byCategory[ad.category] || { count: 0, priceSum: 0 };
          entry.count += 1;
          entry.priceSum += Number(ad.price) || 0;
          byCategory[ad.category] = entry;
        });
        const top = Object.entries(byCategory)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 5);
        if (!top.length) {
          box.innerHTML = '<div class="text-stone-500">Pas encore de données.</div>';
          return;
        }
        box.innerHTML = top
          .map(([cat, entry]) => {
            const avg = entry.count ? Math.round(entry.priceSum / entry.count) : 0;
            return `
              <div class="p-3 rounded-xl bg-white border border-stone-200">
                <div class="font-bold text-stone-900">${escapeHTML(cat)}</div>
                <div class="text-stone-500 mt-0.5">${entry.count} annonce(s) • ${isNoPriceCategory(cat) ? 'prix à convenir' : 'prix moyen ' + formatFCFA(avg)}</div>
              </div>
            `;
          })
          .join('');
      }

      // ===== PWA =====
      if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
          navigator.serviceWorker.register('sw.js').catch((err) => console.error('SW:', err));
        });
        // Mobile : si une nouvelle version prend le contrôle, recharger une fois
        // pour que l'app ne reste pas "en mémoire" avec l'ancien code.
        let _swReloadDone = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (_swReloadDone) return;
          _swReloadDone = true;
          setTimeout(() => location.reload(), 400);
        });
      }

      // ===== Sauvegarde d'une recherche =====
      document.getElementById('saveSearchBtn').addEventListener('click', () => {
        const label = describeSearchState();
        if (savedSearches.some((entry) => entry.label === label)) {
          showToast('Cette recherche est déjà enregistrée.');
          return;
        }
        savedSearches.unshift({ label, hits: 0 });
        if (savedSearches.length > 10) savedSearches.pop();
        persistSavedSearches();
        renderSavedSearchesBar();
        showToast('🔔 Recherche enregistrée : vous serez alerté des nouveautés correspondantes.');
      });

      window.addEventListener('hashchange', openAdFromHash);

      // ===== Navigation retour smartphone : le bouton « Retour/Précédent » ferme les pop-ups =====
      (function () {
        const OVERLAYS = [
          ['inboxModal', () => { inboxModal.classList.add('hidden'); document.body.style.overflow = ''; }],
          ['contactModal', () => closeContactModal()],
          ['detailModal', () => closeDetailModal()],
          ['postModal', () => closePostModal()],
          ['adminModal', () => closeAdminModal()],
          ['accountModal', () => closeAccountModal()],
          ['profilePage', () => closeProfilePage()],
        ];
        const stack = [];
        let suppressPush = 0;
        OVERLAYS.forEach(([id]) => {
          const el = document.getElementById(id);
          if (!el) return;
          new MutationObserver(() => {
            if (suppressPush > 0) return;
            if (!el.classList.contains('hidden')) {
              stack.push(id);
              history.pushState({ __popup: id }, '');
            }
          }).observe(el, { attributes: true, attributeFilter: ['class'] });
        });
        window.addEventListener('popstate', () => {
          suppressPush++;
          setTimeout(() => { suppressPush--; }, 0);
          // Ferme la pop-up la plus récemment ouverte encore visible
          while (stack.length) {
            const id = stack.pop();
            const entry = OVERLAYS.find(([mid]) => mid === id);
            const el = document.getElementById(id);
            if (entry && el && !el.classList.contains('hidden')) { entry[1](); break; }
          }
        });
      })();

      // ===== Installation de l'application mobile (PWA) =====
      (function () {
        const banner = document.getElementById('installAppBanner');
        const installBtn = document.getElementById('installAppBtn');
        const closeBtn = document.getElementById('installAppCloseBtn');
        const textEl = document.getElementById('installAppText');
        if (!banner || !installBtn) return;

        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        const isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
        const HIDE_KEY = 'thies_express_install_hide_v1';
        // Fermer le bandeau ne le masque que pour la session en cours :
        // il réapparaîtra à la prochaine visite (pas de flag définitif).
        if (isStandalone || sessionStorage.getItem(HIDE_KEY)) return;

        let deferredPrompt = null;

        // Android / Chrome / Edge / Samsung Internet : le navigateur propose nativement l'installation en 1 clic
        window.addEventListener('beforeinstallprompt', (event) => {
          event.preventDefault();
          deferredPrompt = event;
          textEl.innerHTML = 'L\'application est prête : appuyez sur <strong>« Installer »</strong> pour l\'ajouter à votre écran d\'accueil en un seul clic.';
          installBtn.textContent = 'Installer';
          banner.classList.remove('hidden');
        });

        installBtn.addEventListener('click', async () => {
          if (deferredPrompt) {
            deferredPrompt.prompt();
            try { await deferredPrompt.userChoice; } catch (e) { /* ignoré */ }
            deferredPrompt = null;
            banner.classList.add('hidden');
            return;
          }
          // Navigateur sans installation en 1 clic : afficher la marche à suivre courte
          if (isIOS) {
            textEl.innerHTML = 'iPhone / iPad : appuyez sur le bouton <strong>Partager ⎋</strong> (en bas à l\'écran), puis sur <strong>« Sur l\'écran d\'accueil »</strong>.';
          } else {
            textEl.innerHTML = 'Appuyez sur le menu <strong>⋮</strong> (en haut à droite) puis sur <strong>« Installer l\'application »</strong> ou <strong>« Ajouter à l\'écran d\'accueil »</strong>.';
          }
          installBtn.textContent = 'Compris';
          installBtn.addEventListener('click', () => { sessionStorage.setItem(HIDE_KEY, '1'); banner.classList.add('hidden'); }, { once: true });
        });

        closeBtn.addEventListener('click', () => { sessionStorage.setItem(HIDE_KEY, '1'); banner.classList.add('hidden'); });

        window.addEventListener('appinstalled', () => banner.classList.add('hidden'));

        // Repli : après 5 s, si aucun prompt natif n'est arrivé (Firefox, iOS, etc.), montrer le bandeau explicatif.
        // Si le prompt natif arrive plus tard, le texte du bandeau passe alors en « installation en 1 clic ».
        setTimeout(() => {
          if (!deferredPrompt && banner.classList.contains('hidden') && !sessionStorage.getItem(HIDE_KEY)) {
            banner.classList.remove('hidden');
          }
        }, 5000);
      })();

      // ===== Support piloté par IA (table Supabase support_tickets) =====
      // Numéro WhatsApp de l'administrateur pour les urgences (ex: '221771234567').
      // Laisser vide pour désactiver le bouton WhatsApp dans la section admin.
      const SUPPORT_ADMIN_WHATSAPP = '221777268653';

      const SUPPORT_CATEGORIES = {
        affichage: 'Affichage / design',
        annonce: 'Annonce non visible',
        compte: 'Compte / connexion',
        paiement: 'Paiement',
        message: 'Messagerie',
        autre: 'Autre'
      };

      function supportEsc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      }

      // Connaissances de l'assistant : règles par mots-clés (côté client, sans clé API).
      const SUPPORT_RULES = [
        { cat: 'compte', re: /mot de passe|connexion|connect|identifiant|session|déconnect|deconnecte|compte/,
          tip: '🔐 Problème de compte : si le site vous déconnecte ou affiche « identifiant incorrect », fermez et rouvrez le site (Ctrl+F5 ou icône ↻) puis réessayez. Joignez une capture de l\'écran d\'erreur.' },
        { cat: 'annonce', re: /photo|image|capture|affiche|poster|publier|upload|téléverser|televerser/,
          tip: '📷 Problème d\'image : les photos sont compressées automatiquement avant publication. Si une annonce reste sans photo, vérifiez la connexion (le téléversement échoue souvent sur réseau mobile lent) et réessayez avec une image de moins de 5 Mo.' },
        { cat: 'paiement', re: /prix|fcfa|payer|paiement|wave|orange money|transfert|solde/,
          tip: '💳 Paiement : vérifiez que le numéro Wave / Orange Money saisi est correct et que le solde est suffisant. Le paiement arrive toujours après contact avec le vendeur — le site n\'encaisse aucun argent.' },
        { cat: 'annonce', re: /invisible|non visible|n.apparaît|n'apparait|disparaît|disparait|pas visible|manque|annonce/,
          tip: '👁 Élément introuvable : le plus souvent c\'est le cache du téléphone. Faites un rechargement forcé (Ctrl+F5 sur PC, ou fermez complètement l\'application et rouvrez-la). Si l\'annonce a été publiée par quelqu\'un d\'autre, elle peut avoir été signalée ou bloquée par l\'administrateur.' },
        { cat: 'message', re: /message|messagerie|conversation|dialogue|whatsapp|contacter/,
          tip: '✉️ Messagerie : les messages s\'affichent du plus récent en haut. Si un message « disparaît », rouvrez la conversation (le rafraîchissement se fait toutes les 60 secondes). Pour une réponse rapide, privilégiez le bouton WhatsApp du profil du vendeur.' },
        { cat: 'affichage', re: /affichage|design|mise en forme|bord|interface|thème|theme| écran blanc|ecran blanc/,
          tip: '🖥 Affichage : faites un rechargement complet (Ctrl+F5 sur PC ; fermez et rouvrez l\'application sur mobile). Si le problème persiste, joignez une capture d\'écran de ce que vous voyez.' },
        { cat: 'autre', re: /lent|ralenti|freeze|bloque|plant|bug|erreur|panne/,
          tip: '⚙️ Ralentissement / bug : videz le cache du navigateur ou de l\'application, vérifiez votre connexion, puis faites un rechargement complet. Une capture d\'écran aidera à identifier le problème.' }
      ];

      // Compresse une capture d'écran en JPEG (~900px max) pour tenir dans Supabase sans exploser la base.
      function compressSupportScreenshot(file) {
        return new Promise((resolve) => {
          if (!file || !/^image\//.test(file.type)) { resolve(null); return; }
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              try {
                const maxW = 900;
                const scale = Math.min(1, maxW / img.width);
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', 0.7));
              } catch (err) { resolve(null); }
            };
            img.onerror = () => resolve(null);
            img.src = reader.result;
          };
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(file);
        });
      }

      // Appel à la vraie IA (Gemini) via la fonction Edge Supabase — clé cachée côté serveur.
      async function askSupportAI(message, history) {
        const res = await fetch(`${SB_URL}/functions/v1/support-ai`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
          body: JSON.stringify({ message, history })
        });
        if (!res.ok) throw new Error('IA indisponible (' + res.status + ')');
        const data = await res.json();
        return String(data.reply || '').trim();
      }

      function initSupportWidget() {
        const fab = document.getElementById('supportFabBtn');
        const modal = document.getElementById('supportModal');
        if (!fab || !modal) return;
        const chatBody = document.getElementById('supportChatBody');
        const chipsBox = document.getElementById('supportQuickChips');
        const chatInput = document.getElementById('supportChatInput');
        const sendBtn = document.getElementById('supportSendBtn');
        const attachBtn = document.getElementById('supportAttachBtn');
        const screenshotInput = document.getElementById('supportScreenshotInput');
        let session = null;
        let submitBusy = false;

        const close = () => { modal.classList.add('hidden'); };

        function newSession() {
          session = { stage: 'problem', unknown: 0, transcript: [], screenshot: null, phone: '', category: 'autre' };
          chatBody.innerHTML = '';
          chipsBox.innerHTML = '';
          chatInput.value = '';
        }

        function scrollChat() { chatBody.scrollTop = chatBody.scrollHeight; }

        function addBubble(who, text) {
          const div = document.createElement('div');
          div.className = who === 'user'
            ? 'ml-auto max-w-[85%] px-3.5 py-2.5 rounded-2xl rounded-br-sm bg-terracotta-600 text-white text-xs sm:text-sm whitespace-pre-wrap'
            : 'mr-auto max-w-[88%] px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-white border border-stone-200 text-stone-800 text-xs sm:text-sm whitespace-pre-wrap';
          div.textContent = text;
          chatBody.appendChild(div);
          scrollChat();
          session.transcript.push(who === 'user' ? 'Utilisateur : ' + text : 'Assistant : ' + text);
        }

        function setChips(labels) {
          chipsBox.innerHTML = '';
          (labels || []).forEach((label) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'px-3 py-1.5 rounded-full border border-terracotta-300 text-terracotta-700 hover:bg-terracotta-50 text-xs font-semibold cursor-pointer';
            b.textContent = label;
            b.addEventListener('click', () => handleUser(label));
            chipsBox.appendChild(b);
          });
        }

        function botSay(text, chips) { addBubble('bot', text); setChips(chips); }

        const QUICK_START = ['🔐 Compte / connexion', '👁 Annonce non visible', '💳 Paiement', '✉️ Messagerie', '🖥 Affichage / design'];

        function handleUser(rawText) {
          const text = String(rawText || '').trim();
          if (!text) return;
          addBubble('user', text);
          chatInput.value = '';
          route(text.toLowerCase(), text);
        }

        let aiBusy = false;

        function showTyping() {
          const div = document.createElement('div');
          div.className = 'mr-auto px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-white border border-stone-200 text-stone-400 text-xs italic';
          div.id = 'supportTyping';
          div.textContent = 'l\'assistant IA réfléchit…';
          chatBody.appendChild(div);
          scrollChat();
        }
        function hideTyping() {
          const el = document.getElementById('supportTyping');
          el && el.remove();
        }

        const QUESTION_RE = /\?|\b(pourquoi|pourquois|comment|combien|quoi|quelle|quels|quand|ou dois|dois je|doit je|puis je|peut on|peut il|est ce que|j aimerais|je voudrais|je veux)\b/i;

        // Envoie une question libre à la vraie IA (Gemini) via la fonction Edge
        async function askGemini(rawText) {
          if (aiBusy) return;
          aiBusy = true;
          showTyping();
          try {
            const reply = await askSupportAI(rawText, session.aiHistory || []);
            hideTyping();
            if (reply) {
              session.aiHistory = (session.aiHistory || []).concat([
                { role: 'user', text: rawText },
                { role: 'model', text: reply }
              ]).slice(-10);
              // La conversation reste ouverte : l'utilisateur peut continuer à poser des questions.
              // Seul le bouton « Transmettre » envoie le problème à l'administrateur.
              botSay(reply + '\n\nContinuez à poser vos questions, ou appuyez sur « Transmettre » si l\'administrateur doit prendre le relais.', ['📤 Transmettre à l\'administrateur']);
              session.stage = 'problem';
            } else {
              throw new Error('réponse vide');
            }
          } catch (err) {
            hideTyping();
            session.unknown += 1;
            if (session.unknown >= 2) {
              session.stage = 'escalate';
              botSay('⚠️ L\'assistant IA est momentanément injoignable. Voulez-vous que je transmette votre problème à l\'administrateur ? Il vous répondra dès que possible.', ['📤 Oui, transmets-le', '❌ Non, je réessaie']);
            } else {
              botSay('Pouvez-vous préciser votre problème ? Choisissez dans la liste ou écrivez-le avec vos mots :', QUICK_START.concat(['Autre problème']));
            }
          } finally {
            aiBusy = false;
          }
        }

        function looksLikeQuestion(t) {
          return QUESTION_RE.test(t);
        }

        async function route(t, rawText) {
          const stage = session.stage;
          if (stage === 'problem') {
            // Seul l'appui explicite sur « Transmettre » met fin à la conversation IA
            if (/transmet|signaler à l'|envoyer à l'/.test(t)) {
              startCollect();
              return;
            }
            // Chaque message est envoyé à Gemini ; la conversation reste ouverte.
            await askGemini(rawText);
            return;
          }
          if (stage === 'escalate') {
            if (/(?:^|\s)❌|(?:^|\s)non\b|pas besoin|réessaie/.test(t)) {
              session.stage = 'problem';
              session.unknown = 0;
              botSay('D\'accord, je vous laisse réessayer. Décrivez à nouveau le problème avec vos mots, ou choisissez dans la liste :', QUICK_START);
            } else if (/(oui|yes|oko|d accord|envo|transmet|envoyer)/.test(t)) {
              startCollect();
            } else {
              session.stage = 'problem';
              session.unknown = 0;
              botSay('D\'accord, je vous laisse réessayer. Décrivez à nouveau le problème avec vos mots, ou choisissez dans la liste :', QUICK_START);
            }
            return;
          }
          if (stage === 'collect') {
            const digits = t.replace(/\D/g, '');
            if (digits.length >= 8 && digits.length <= 15) session.phone = rawText.trim();
            if (/envo|transmet|valide|c est bon|c'est bon|^ok$/.test(t)) { submitTicket(); return; }
            botSay('Pour transmettre votre problème à l\'administrateur : joignez une capture avec le bouton 📎 (si possible), indiquez votre numéro de téléphone, puis tapez « envoyer ».', ['📤 Envoyer maintenant']);
            return;
          }
          botSay('Le sujet est clos. Bonne continuation ! (Bouton 💬 pour rouvrir une discussion.)', []);
        }

        function startCollect() {
          session.stage = 'collect';
          botSay('Très bien, je prépare l\'envoi. 📎 Joignez une capture d\'écran si possible (bouton trombone à gauche), indiquez votre numéro de téléphone, puis tapez « envoyer » pour transmettre à l\'administrateur.', ['📤 Envoyer maintenant']);
        }

        async function submitTicket() {
          if (submitBusy) return;
          submitBusy = true;
          try {
            await sbInsert('support_tickets', {
              category: session.category || 'autre',
              message: (session.phone ? '📞 Téléphone : ' + session.phone + '\n' : '') + '— Conversation avec l\'assistant —\n' + session.transcript.join('\n'),
              screenshot: session.screenshot,
              contact_phone: session.phone || null,
              status: 'nouveau'
            });
            recordTrafficEvent('support', 'Signalement envoyé via chat : ' + (SUPPORT_CATEGORIES[session.category] || session.category));
            session.stage = 'done';
            botSay('✅ Signalement transmis à l\'administrateur. ' + (SUPPORT_ADMIN_WHATSAPP ? 'Pour une urgence, écrivez-lui aussi sur WhatsApp : https://wa.me/' + SUPPORT_ADMIN_WHATSAPP : 'Il vous répondra depuis votre espace.'), []);
            showToast('✅ Signalement envoyé — l\'administrateur vous répondra.');
          } catch (err) {
            console.error('Signalement impossible:', err);
            botSay('⚠️ L\'envoi a échoué — vérifiez votre connexion internet puis tapez « envoyer » à nouveau.', ['📤 Réessayer']);
          } finally {
            submitBusy = false;
          }
        }

        attachBtn.addEventListener('click', () => screenshotInput.click());
        screenshotInput.addEventListener('change', async () => {
          const file = screenshotInput.files && screenshotInput.files[0];
          if (!file) return;
          const dataUrl = await compressSupportScreenshot(file);
          if (dataUrl) {
            session.screenshot = dataUrl;
            addBubble('user', '📎 [capture d\'écran jointe]');
            showToast('📷 Capture jointe à la discussion.');
          } else {
            showToast('Impossible de lire cette image — essayez une capture classique (PNG/JPG).');
          }
          screenshotInput.value = '';
        });

        sendBtn.addEventListener('click', () => handleUser(chatInput.value));
        chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handleUser(chatInput.value); } });

        fab.addEventListener('click', () => {
          modal.classList.remove('hidden');
          if (!session) newSession();
          if (!chatBody.childElementCount) {
            botSay('Bonjour 👋 Je suis l\'assistant de Thies-Express. Décrivez votre problème en quelques mots — je vous propose une solution immédiate.', QUICK_START);
          }
          chatInput.focus();
        });
        document.getElementById('closeSupportModalBtn').addEventListener('click', close);
        modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

        // Actions admin (traité / suppression / WhatsApp) — délégation d'événements.
        const adminList = document.getElementById('supportTicketsList');
        if (adminList) {
          adminList.addEventListener('click', async (e) => {
            const btn = e.target.closest('button[data-action]');
            if (!btn) return;
            const id = btn.getAttribute('data-id');
            const action = btn.getAttribute('data-action');
            try {
              if (action === 'traite') {
                await sbUpdate('support_tickets', 'id=eq.' + encodeURIComponent(id), { status: 'traite' });
                showToast('Signalement marqué comme traité.');
                loadSupportTickets();
              } else if (action === 'supprimer') {
                if (!window.confirm('Supprimer définitivement ce signalement ?')) return;
                await sbDelete('support_tickets', 'id=eq.' + encodeURIComponent(id));
                showToast('Signalement supprimé.');
                loadSupportTickets();
              } else if (action === 'ouvrir') {
                const src = btn.getAttribute('data-src') || '';
                // Sécurité : n'ouvrir que les URLs d'images sûres (https ou data:image)
                if (isSafeImageUrl(src)) window.open(src, '_blank', 'noopener,noreferrer');
              }
            } catch (err) {
              console.error('Action support impossible:', err);
              showToast('⚠️ Action impossible — réessayez.');
            }
          });
        }
      }

      async function loadSupportTickets() {
        const list = document.getElementById('supportTicketsList');
        const countEl = document.getElementById('supportTicketsCount');
        if (!list) return;
        try {
          const rows = await sbSelectWithRetry('support_tickets', 'select=*&order=created_at.desc&limit=200');
          const nouveau = rows.filter((r) => r.status === 'nouveau').length;
          if (countEl) countEl.textContent = rows.length + ' signalement(s)' + (nouveau ? ' — ' + nouveau + ' nouveau(x)' : '');
          if (!rows.length) {
            list.innerHTML = '<div class="p-3.5 text-stone-500">Aucun signalement pour le moment. 🎉</div>';
            return;
          }
          list.innerHTML = rows.map((row) => {
            const date = new Date(row.created_at);
            const dateLabel = isNaN(date.getTime()) ? '' : date.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
            const cat = SUPPORT_CATEGORIES[row.category] || row.category || 'Autre';
            const traite = row.status === 'traite';
            const phoneDigits = String(row.contact_phone || '').replace(/\D/g, '');
            const waLink = phoneDigits ? 'https://wa.me/' + (phoneDigits.startsWith('221') ? phoneDigits : '221' + phoneDigits) : '';
            const shot = row.screenshot ? `<button type="button" data-action="ouvrir" data-id="${row.id}" data-src="${supportEsc(row.screenshot)}" class="mt-1.5 block cursor-pointer" title="Agrandir la capture"><img src="${supportEsc(row.screenshot)}" alt="Capture" class="h-16 rounded-lg border border-stone-200 object-cover" /></button>` : '';
            return `<div class="p-3.5 ${traite ? 'bg-stone-50 opacity-70' : 'bg-white'}">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="font-bold text-stone-800">${supportEsc(cat)}</span>
                <span class="text-[10px] text-stone-400">${supportEsc(dateLabel)}</span>
              </div>
              <div class="mt-1 text-stone-700 whitespace-pre-wrap">${supportEsc(row.message)}</div>
              ${shot}
              <div class="mt-2 flex items-center gap-2 flex-wrap">
                ${traite ? '<span class="px-2 py-0.5 rounded-full bg-stone-200 text-stone-600 font-semibold">Traité</span>' : '<span class="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold">Nouveau</span>'}
                ${row.contact_phone ? `<span class="text-stone-500">📞 ${supportEsc(row.contact_phone)}</span>` : ''}
                ${!traite ? `<button type="button" data-action="traite" data-id="${row.id}" class="px-2.5 py-1 rounded-lg bg-pine-700 hover:bg-pine-800 text-white font-semibold cursor-pointer">Marquer traité</button>` : ''}
                ${waLink ? `<a href="${waLink}" target="_blank" rel="noopener" class="px-2.5 py-1 rounded-lg bg-green-600 hover:bg-green-700 text-white font-semibold">WhatsApp</a>` : ''}
                ${SUPPORT_ADMIN_WHATSAPP ? `<a href="https://wa.me/${SUPPORT_ADMIN_WHATSAPP}" target="_blank" rel="noopener" class="px-2.5 py-1 rounded-lg border border-green-600 text-green-700 hover:bg-green-50 font-semibold">Me notifier sur WhatsApp</a>` : ''}
                <button type="button" data-action="supprimer" data-id="${row.id}" class="px-2.5 py-1 rounded-lg border border-red-300 text-red-600 hover:bg-red-50 font-semibold cursor-pointer">Supprimer</button>
              </div>
            </div>`;
          }).join('');
        } catch (err) {
          console.error('Signalements indisponibles:', err);
          list.innerHTML = '<div class="p-3.5 text-stone-500">Signalements indisponibles pour le moment.</div>';
          if (countEl) countEl.textContent = '';
        }
      }

      // Recadrage automatique mobile : quand le clavier s'ouvre (focus sur un champ)
      // ou que la modale dépasse de l'écran, on remet l'affichage dans le cadre.
      function initMobileReframe() {
        const isMobile = () => window.matchMedia('(max-width: 639.98px)').matches;
        const reframe = () => {
          if (!isMobile()) return;
          // Pas de débordement horizontal parasite
          if (document.documentElement.scrollLeft !== 0) document.documentElement.scrollLeft = 0;
          if (document.body.scrollLeft !== 0) document.body.scrollLeft = 0;
          // Si un champ d'une modale a le focus, on s'assure que la modale reste visible
          const active = document.activeElement;
          if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
            const modal = active.closest('.fixed.inset-0');
            if (modal && !modal.classList.contains('hidden')) {
              // recentre la modale dans le viewport visible (clavier inclus)
              const rect = modal.querySelector(':scope > div')?.getBoundingClientRect();
              if (rect && (rect.bottom > window.innerHeight || rect.top < 0)) {
                active.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }
            }
          }
        };
        // Garde-fou : aucun défilement horizontal ne doit rester visible sur mobile
        window.addEventListener('scroll', () => {
          if (isMobile() && window.scrollX !== 0) window.scrollTo(0, window.scrollY);
        }, { passive: true });
        document.addEventListener('focusin', () => setTimeout(reframe, 350));
        // Quand le clavier se referme, on recadre l'affichage (pas de décalage résiduel)
        document.addEventListener('focusout', () => setTimeout(reframe, 250));
        document.addEventListener('focusout', () => setTimeout(() => {
          if (isMobile() && window.scrollX !== 0) window.scrollTo(0, window.scrollY);
        }, 250));
        window.addEventListener('resize', () => setTimeout(reframe, 150));
        if (window.visualViewport) {
          window.visualViewport.addEventListener('resize', () => setTimeout(reframe, 150));
        }
        window.addEventListener('orientationchange', () => setTimeout(reframe, 400));
      }
      initMobileReframe();

      // Initialisation
      handleRecoveryLink();
      initSupportWidget();
      recordTrafficEvent('visit', 'Ouverture de la plateforme Thies-Express');
      recordVisitGlobal();
      updateAccountUI();
      renderCategoryPills();
      renderAds();
      renderSavedSearchesBar();
      refreshAdsFromSupabase();
      loadReviewsFromSupabase();
      loadVerifiedSellers();
      loadAdViewCounts();
      loadBlockedUsers();
      loadSupportTickets();
      openAdFromHash();
    })();
