// Thies-Express — Worker Cloudflare
// Routes :
//   POST /photos/<key>  -> upload photo vers R2 (secret tournant, taille, magic bytes, rate-limit KV)
//   GET  /og/<adId>     -> aperçu Open Graph par annonce (pour WhatsApp / Facebook / Twitter)
//                            puis redirection vers https://thiesexpress.com/#ad-<adId>
const UPLOAD_SECRET = '92f303491f915369dff84fcbbed8f286521047b4e9769bf6';
const MAX_BYTES = 3 * 1024 * 1024; // 3 Mo (le client compresse déjà à ~300 Ko)
const UPLOADS_PER_HOUR = 60;
const SITE = 'https://thiesexpress.com';
const SB_URL = 'https://dsdcofgwbnmafziwnytc.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRzZGNvZmd3Ym5tYWZ6aXdueXRjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2NjY1MzQsImV4cCI6MjExMzI0MjUzNH0.EW_1BugV3ArVFHb-F-sLrSB1LSqcpAdzoS8FCEwZZEw';
const ALLOWED_ORIGINS = new Set([
  SITE,
  'https://www.thiesexpress.com',
  'https://thies-express.github.io'
]);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------- Aperçu Open Graph (GET /og/<adId>) ----------
function ogPage(ad) {
  // ad = { title, price, desc, img } — tous optionnels
  const title = ad.title ? `${ad.title}${ad.price ? ' — ' + ad.price : ''} | Thies-Express` : 'Thies-Express — Marketplace locale de Thiès';
  const desc = ad.desc || 'Achetez et vendez tout à Thiès : téléphones, véhicules, immobilier, électroménager, mode et services.';
  const img = ad.img || `${SITE}/icon-512.png`;
  const target = ad.target || SITE;
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:url" content="${esc(target)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Thies-Express">
<meta property="og:locale" content="fr_SN">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<script>location.replace(${JSON.stringify(target)});</script>
</head>
<body style="font-family:sans-serif;text-align:center;padding:40px">
<p>Ouverture de l'annonce… <a href="${esc(target)}">Continuer vers Thies-Express</a></p>
</body>
</html>`;
}

async function handleOg(adId) {
  let ad = null;
  try {
    const res = await fetch(
      `${SB_URL}/rest/v1/ads?select=title,price,description,image&status=eq.dispo&id=eq.${encodeURIComponent(adId)}&limit=1`,
      { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
    );
    if (res.ok) {
      const rows = await res.json();
      if (rows && rows[0]) {
        const row = rows[0];
        let first = '';
        try {
          const v = String(row.image || '').trim();
          if (v.startsWith('[')) {
            const arr = JSON.parse(v);
            if (Array.isArray(arr)) first = arr.find(Boolean) || '';
          } else if (v) {
            first = v;
          }
        } catch (e) { /* image non-JSON : ignorée */ }
        ad = {
          title: row.title || '',
          price: row.price != null && row.price !== '' ? `Prix : ${row.price} FCFA` : '',
          desc: (row.description || '').slice(0, 200),
          img: first,
          target: `${SITE}/#ad-${encodeURIComponent(adId)}`
        };
      }
    }
  } catch (e) { /* Supabase indisponible : aperçu générique */ }

  return new Response(ogPage(ad || {}), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300'
    }
  });
}

// ---------- Upload photos (POST /photos/<key>) ----------
function corsHeaders(origin) {
  const allowed = !origin || ALLOWED_ORIGINS.has(origin);
  return {
    'Access-Control-Allow-Origin': allowed ? (origin || '*') : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Upload-Secret',
    'Access-Control-Max-Age': '86400'
  };
}

// Vérifie les « magic bytes » : JPEG, PNG, WebP, GIF
function isRealImage(b) {
  if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return true; // JPEG
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return true; // PNG
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x47 && b[2] === 0x49 && b[3] === 0x46) return true; // GIF
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return true; // WEBP
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Route publique : aperçu Open Graph par annonce (pour le partage WhatsApp)
    if (request.method === 'GET' && url.pathname.startsWith('/og/')) {
      const adId = decodeURIComponent(url.pathname.slice(4));
      if (!adId) return new Response('Annonce introuvable', { status: 404 });
      return handleOg(adId);
    }

    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    // 1) Origines navigateur restreintes (les appels sans Origin, ex. curl, passent)
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return new Response('Origine non autorisée', { status: 403, headers: cors });
    }
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return new Response('Méthode non autorisée', { status: 405, headers: cors });

    // 2) Secret d'upload (variable d'environnement prioritaire sur la valeur intégrée)
    const secret = env.UPLOAD_SECRET || UPLOAD_SECRET;
    if ((request.headers.get('X-Upload-Secret') || '') !== secret) {
      return new Response('Non autorisé', { status: 401, headers: cors });
    }

    // 3) Limitation de débit par IP (60 uploads/heure) — non bloquant si KV indisponible
    if (env.RATELIMIT) {
      try {
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const hour = Math.floor(Date.now() / 3600000);
        const k = 'rl:' + ip + ':' + hour;
        const cur = Number((await env.RATELIMIT.get(k)) || 0);
        if (cur >= UPLOADS_PER_HOUR) {
          return new Response('Trop d\'envois, réessayez plus tard.', { status: 429, headers: cors });
        }
        await env.RATELIMIT.put(k, String(cur + 1), { expirationTtl: 7200 });
      } catch (e) { /* limitation non bloquante */ }
    }

    // 4) Limite de taille + vérification que c'est une vraie image
    const declared = Number(request.headers.get('Content-Length') || 0);
    if (declared > MAX_BYTES) return new Response('Fichier trop volumineux', { status: 413, headers: cors });
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.length === 0) return new Response('Fichier vide', { status: 400, headers: cors });
    if (buf.length > MAX_BYTES) return new Response('Fichier trop volumineux', { status: 413, headers: cors });
    if (!isRealImage(buf)) return new Response('Format d\'image non reconnu', { status: 415, headers: cors });

    // 5) Clé R2 assainie (comme avant)
    if (!url.pathname.startsWith('/photos/')) return new Response('Chemin invalide', { status: 404, headers: cors });
    const key = url.pathname.slice(8).replace(/[^a-zA-Z0-9._-]/g, '');
    if (!key) return new Response('Nom de fichier invalide', { status: 400, headers: cors });

    await env.BUCKET.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } });
    return new Response(JSON.stringify({ key }), { headers: { ...cors, 'Content-Type': 'application/json' } });
  }
};