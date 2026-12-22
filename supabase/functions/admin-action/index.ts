// Edge Function "admin-action" — actions admin côté SERVEUR.
// Déployer : supabase functions deploy admin-action
// Secrets requis : SUPABASE_URL, SUPABASE_ANON_KEY (fournis par défaut),
//                  SUPABASE_SERVICE_ROLE_KEY (à définir dans les secrets).
// Le navigateur n'envoie que le JWT de l'admin ; la fonction vérifie
// is_admin dans public.accounts avant toute action, puis agit avec
// la clé service_role (jamais exposée au front).

import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return Response.json({ error: 'Non authentifié' }, { status: 401, headers: cors });

    const admin = createClient(url, serviceKey);
    const { data: account } = await admin.from('accounts')
      .select('is_admin').eq('user_id', user.id).maybeSingle();
    if (!account?.is_admin) return Response.json({ error: 'Accès administrateur requis' }, { status: 403, headers: cors });

    const { action, ...payload } = await req.json();
    let result: unknown;
    switch (action) {
      case 'stats': {
        const [ads, accounts, views, reviews, messages] = await Promise.all([
          admin.from('ads').select('*', { count: 'exact', head: true }),
          admin.from('accounts').select('*', { count: 'exact', head: true }),
          admin.from('ad_views').select('*', { count: 'exact', head: true }),
          admin.from('reviews').select('*', { count: 'exact', head: true }),
          admin.from('messages').select('*', { count: 'exact', head: true }),
        ]);
        result = {
          ads: ads.count, accounts: accounts.count, ad_views: views.count,
          reviews: reviews.count, messages: messages.count,
        };
        break;
      }
      case 'delete_ad':
        ({ data: result } = await admin.from('ads').delete().eq('id', payload.id).select());
        break;
      case 'set_ad_status':
        ({ data: result } = await admin.from('ads').update({ status: payload.status }).eq('id', payload.id).select());
        break;
      case 'block_user':
        ({ data: result } = await admin.from('blocked_users').upsert(
          { phone_key: payload.phone_key, reason: payload.reason ?? '' },
          { onConflict: 'phone_key' }).select());
        break;
      case 'verify_seller':
        ({ data: result } = await admin.from('verified_sellers').upsert(
          { phone_key: payload.phone_key }, { onConflict: 'phone_key' }).select());
        break;
      default:
        return Response.json({ error: `Action inconnue : ${action}` }, { status: 400, headers: cors });
    }
    return Response.json({ ok: true, result }, { headers: cors });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500, headers: cors });
  }
});
