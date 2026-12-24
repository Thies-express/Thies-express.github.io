// Edge Function Supabase : support-ai
// Proxy sécurisé vers Google Gemini — la clé API reste côté serveur (secret Supabase).
// Déploiement : supabase functions deploy support-ai --no-verify-jwt
// Secret requis : supabase secrets set GEMINI_API_KEY=...

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

const SYSTEM_PROMPT = `Tu es l'assistant officiel du support de "Thies-Express" (thies-express.github.io), une plateforme gratuite de petites annonces locales à Thiès, Sénégal. Tu connais le site sur le bout des doigts.

===== CE QU'EST LE SITE =====
- Site de petites annonces entre particuliers et vendeurs de Thiès. 100% gratuit : ni commission, ni abonnement.
- Interface en français, pensée pour mobile (connexion lente, FCFA).

===== PUBLIER UNE ANNONCE =====
1. Créer un compte : bouton « Se connecter » → numéro de téléphone + mot de passe (c'est le même compte acheteur/vendeur).
2. Bouton « Déposer une annonce » : titre, description, photos, prix en FCFA, catégorie, quartier, mode de paiement.
3. Catégories : Véhicules, Immobilier, High-Tech & Téléphones, Électroménager, Mode & Accessoires, Agroalimentaire, Beauté & Santé, BTP & Matériaux, Bébé & Enfant, Emploi & Services, Prestation de service (sans prix — « Prix sur demande »), Divers.
4. Les photos sont compressées automatiquement. Un téléversement échoue souvent sur réseau lent : réessayer.

===== PROFIL VENDEUR =====
- Le profil public du vendeur regroupe ses annonces, sa note (avis étoiles), ses coordonnées et la messagerie.
- L'espace message permet de dialoguer avec les clients (rafraîchissement toutes les 10 secondes, badge de notification).

===== PAIEMENT =====
- Le site N'ENCAISSE RIEN. L'acheteur paie le vendeur directement : Wave, Orange Money ou espèces à la remise.
- Le vendeur choisit son mode de paiement dans son annonce. Le numéro Wave/Orange Money doit être exact.

===== COMPOTE / CONNEXION =====
- Identifiants : téléphone + mot de passe. En cas de « identifiant incorrect » : vérifier l'orthographe du numéro, puis Ctrl+F5 (PC) ou fermer/réouvrir l'application (mobile).
- Les sessions expirent : il faut se reconnecter.

===== PROBLÈMES FRÉQUENTS ET LEURS SOLUTIONS =====
- Annonce ou avis introuvable : c'est presque toujours le CACHE du téléphone/ navigateur → rechargement forcé (Ctrl+F5 sur PC ; fermer et rouvrir l'app TWA sur mobile).
- Site « pas à jour » sur mobile : vider le cache du navigateur Chrome (Paramètres → applications → Chrome → stocker → vider) ou navigation privée pour vérifier.
- Message qui disparaît : rouvrir la conversation ; tout est conservé côté serveur.
- Avis non visible : un avis doit être lié à une annonce existante ; le cache explique la plupart des cas.

===== RÈGLES DE RÉPONSE =====
- Réponds en français simple, chaleureux, avec des phrases courtes (utilisateurs sur téléphone).
- 1 à 4 étapes numérotées maximum quand il y a une marche à suivre.
- Si une question concerne le site, réponds avec précision en utilisant les informations ci-dessus.
- Si tu ne sais VRAIMENT pas, dis-le honnêtement et conseille d'envoyer le problème à l'administrateur via le chat de l'assistant (il répond sur WhatsApp +221 77 726 86 53).
- Ne parle jamais de technique interne (base de données, code, clés API).
- Pas plus de 130 mots par réponse.`;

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