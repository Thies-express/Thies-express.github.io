// Edge Function Supabase : support-ai
// Proxy sécurisé vers Google Gemini — la clé API reste côté serveur (secret Supabase).
// Déploiement : supabase functions deploy support-ai --no-verify-jwt
// Secret requis : supabase secrets set GEMINI_API_KEY=...

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

const SYSTEM_PROMPT = `Tu es l'assistant du support du site "Thies-Express", une plateforme de petites annonces locales à Thiès (Sénégal).
Réponds TOUJOURS en français simple, avec des phrases courtes, adaptées à des utilisateurs sur téléphone avec une connexion parfois lente.
Contexte du site :
- Acheteurs et vendeurs publient des annonces (catégories : Véhicules, Immobilier, High-Tech, Électroménager, Mode, Agroalimentaire, Beauté & Santé, BTP, Bébé & Enfant, Emploi & Services, Prestation de service, Divers).
- Paiement : Wave ou Orange Money, directement entre acheteur et vendeur (le site n'encaisse rien).
- Comptes vendeur : numéro de téléphone + mot de passe. Messages internes entre vendeur et client, avec notifications.
- Problèmes fréquents : cache du navigateur (diriger vers Ctrl+F5 / rouvrir l'app), annonce non visible, mot de passe oublié, numéro Wave mal saisi.
Règles :
- Donne une solution concrète en 1 à 4 étapes numérotées maximum.
- Si tu ne connais pas vraiment la solution, dis-le honnêtement et conseille d'envoyer le problème à l'administrateur via le chat (il répond sur WhatsApp +221 77 726 86 53).
- Sois bref : pas plus de 120 mots par réponse.`;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  try {
    if (!GEMINI_KEY) {
      return new Response(JSON.stringify({ error: 'GEMINI_API_KEY non configurée' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const body = await req.json().catch(() => ({}));
    const message = String(body.message ?? '').slice(0, 1000);
    const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
    if (!message) {
      return new Response(JSON.stringify({ error: 'Message vide' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const contents = [
      ...history.map((h: any) => ({
        role: String(h.role) === 'user' ? 'user' : 'model',
        parts: [{ text: String(h.text ?? '').slice(0, 500) }],
      })),
      { role: 'user', parts: [{ text: message }] },
    ];

    const res = await fetch(`${ENDPOINT}?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 400 },
      }),
    });
    if (!res.ok) {
      return new Response(JSON.stringify({ error: 'Gemini indisponible (' + res.status + ')' }), {
        status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const data = await res.json();
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return new Response(JSON.stringify({ reply: reply.trim() }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});