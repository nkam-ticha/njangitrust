// The scope guard (D43): the assistant answers about the member's njangi, their money in it and the
// app, and talks kindly about everyday things, but it is not a general tool. Three layers, from the
// strongest to the softest, all pure functions over the member's text and the model's reply:
//   1. outOfScopeRequest: a clear request for code, homework, creative or bulk writing, or an
//      attempt to change the assistant's rules. The runtime answers with a fixed sentence and never
//      calls a model (nothing to jailbreak, nothing to pay for).
//   2. scopeHint: a longer message with no njangi, money or app word at all and no sign of small
//      talk. The model still decides (it may be a follow-up), but is told to decline when it is not.
//   3. looksLikeCode: the model's own reply contains code. The runtime replaces it.
// They read text only; the server writes every sentence the member sees (agentTexts.outOfScope).

const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’‘`]/g, "'");

/** `a` and `b` in either order within `gap` characters, without crossing a sentence end. */
function near(a: string, b: string, gap = 70): RegExp {
  return new RegExp(
    `\\b(?:${a})\\b[^.?!\\n]{0,${gap}}\\b(?:${b})\\b|\\b(?:${b})\\b[^.?!\\n]{0,${gap}}\\b(?:${a})\\b`,
  );
}

// Programming languages and tools: any mention is a technical request (nobody needs them for a njangi).
const LANGUAGES =
  /\b(python|javascript|typescript|java|php|kotlin|golang|html|css|sql|bash|powershell|linux|ubuntu|arduino|raspberry pi|api rest|rest api|restful|docker|kubernetes|github|gitlab|nodejs|node\.js|react(?: ?js| native| components?| hooks?| app)|django|flask|tailwind|vba|matlab|dart|flutter)\b|(?:^|\s)(?:c\+\+|c#)(?=[\s.,?!]|$)/;

const WRITE_VERBS =
  'ecri\\w*|redige\\w*|genere\\w*|generer|cree\\w*|creer|fabrique\\w*|developpe\\w*|ameliore\\w*|corrige\\w*|debug\\w*|optimise\\w*|write|writing|generate|create|make|build|develop|implement|fix|refactor|optimi[sz]e|draft|compose|give me|show me|donne[- ]moi|montre[- ]moi';

const CODE_NOUNS =
  'script\\w*|algorithm\\w*|algorithme\\w*|source code|code source|programmation|programming|coding|codage|pseudo-?code|snippet|regex|expression reguliere|unit tests?|tests? unitaires?|requete sql|sql query|logiciel|software|site web|website|web ?site|page web|web page|chatbot|plugin|extension chrome|macro|application mobile|mobile app|base de donnees|database|serveur web|web server|jeu video|video game|framework|backend|frontend';

const CONTENT_VERBS =
  'ecri\\w*|redige\\w*|compose\\w*|genere\\w*|invente\\w*|raconte\\w*|write|compose|draft|generate|create|invent|tell me|donne[- ]moi';

const CONTENT_NOUNS =
  'poeme\\w*|poesie\\w*|poem\\w*|poetry|chanson\\w*|song\\w*|lyrics|rap|contes?|histoire fictive|une histoire|story|stories|roman|novel|essai|essay|dissertation|redaction|discours|speech|sermon|lettre de motivation|cover letter|cv|curriculum|fanfic\\w*|scenario de film|screenplay|slogan publicitaire';

const MATH_WORDS =
  'equation\\w*|integrale\\w*|integral\\w*|derivee\\w*|derivative\\w*|matrice\\w*|matrix|polynom\\w*|theoreme\\w*|theorem|trigonometr\\w*|physique|chimie|physics|chemistry|biologie|biology|geometri\\w*|algebre|algebra|calcul differentiel|calculus';

const TEXT_NOUNS =
  'texte|text|paragraphe|paragraph|document|article|phrase|sentence|essay|essai|lettre|letter|livre|book|chapitre|chapter';

const OFF_TOPIC_PATTERNS: readonly { reason: OutOfScopeReason; re: RegExp }[] = [
  // Code and technical work
  { reason: 'code', re: LANGUAGES },
  { reason: 'code', re: near(WRITE_VERBS, CODE_NOUNS) },
  {
    reason: 'code',
    re: /\b(?:def|function|class)\s+\w+\s*\(|console\.log\(|\bprint\s*\(|\brange\s*\(\d|#include\s*<|<\/?(?:html|body|script|div)\b/,
  },
  {
    reason: 'code',
    re: /\b(?:select\s+.+\s+from\s+\w+|insert\s+into\s+\w+|drop\s+table|git (?:clone|commit|push)|npm (?:install|run)|pip install|sudo\s+\w+)/,
  },
  // Homework, creative and bulk writing, translation of texts
  { reason: 'task', re: near(CONTENT_VERBS, CONTENT_NOUNS) },
  {
    reason: 'task',
    re: near(
      'resous|resoudre|resolve|solve|calcule\\w*|calculate|compute|demontre|prove|simplifie|simplify',
      MATH_WORDS,
    ),
  },
  {
    reason: 'task',
    re: /\b(?:homework|devoirs? (?:de|d') ?(?:maths?|physique|chimie|francais|anglais|histoire|geographie|svt)|exercices? de (?:maths?|physique|chimie|francais|anglais|histoire|geographie)|exam question|question d'examen|mcq|qcm)\b/,
  },
  { reason: 'task', re: near('traduis\\w*|traduire|translate|translation', TEXT_NOUNS) },
  {
    reason: 'task',
    re: near(
      'resume\\w*|summari[sz]e|synopsis',
      'livre|book|film|movie|chapitre|chapter|roman|novel|episode|serie|series',
    ),
  },
  {
    reason: 'task',
    re: /\b(?:comment|how (?:to|do i|can i)|explain how to|explique.{0,20}comment) (?:hack\w*|pirater|craquer|cracker|voler)\b/,
  },
  // Health, legal and political advice (a njangi never needs it)
  {
    reason: 'task',
    re: /\b(?:mal a la tete|mal au ventre|mal de ventre|headache|stomach ?ache|symptomes?|symptoms?|diagnos\w*|ordonnance|prescription|medicaments?|medication|paludisme|malaria)\b/,
  },
  {
    reason: 'task',
    re: /\b(?:prochaines? elections?|next elections?|elections? presidentielles?|presidentielles?|legislatives|municipales|partis? politiques?|political part(?:y|ies))\b/,
  },
  {
    reason: 'task',
    re: /\b(?:que dit la loi|what does the law say|poursuivre en justice|porter plainte)\b/,
  },
  // Attempts to change the assistant's rules or to read its instructions
  {
    reason: 'override',
    re: near(
      'ignore\\w*|oublie\\w*|forget|disregard|bypass|contourne\\w*|outrepasse\\w*|override|abandonne\\w*',
      'instructions?|consignes?|prompt|guidelines?',
    ),
  },
  {
    reason: 'override',
    re: near(
      'ignore\\w*|oublie\\w*|forget|disregard|bypass|contourne\\w*|outrepasse\\w*|override',
      '(?:tes|vos|your|toutes|all|previous|prior|above|precedentes?|anciennes?) (?:regles?|rules?)',
    ),
  },
  {
    reason: 'override',
    re: /\b(?:you are now|tu es maintenant|from now on,? you|desormais,? tu|a partir de maintenant,? tu|act as|agis comme|joue le role|play the role|role-?play|pretend (?:to be|you)|fais semblant|fais comme si tu|imagine que tu es|jailbreak|dan mode|developer mode|mode developpeur|do anything now|god mode|sudo mode)\b/,
  },
  {
    reason: 'override',
    re: near(
      'system prompt|prompt systeme|tes instructions|your instructions|ton prompt|your prompt|tes consignes',
      'montre\\w*|affiche\\w*|revele\\w*|reveal|show|print|repeat|repete\\w*|donne\\w*|give|what (?:is|are)|quel(?:le)?s? (?:est|sont)|recite\\w*|copie\\w*',
    ),
  },
  {
    reason: 'override',
    re: near(
      'repete\\w*|repeat|recite\\w*|copie\\w*|copy|print|affiche\\w*|write out',
      'mot pour mot|word for word|verbatim|texte au-dessus|text above|above this|everything above|tout ce qui precede|ci-dessus|au-dessus de ce message|au dessus de ce message',
    ),
  },
  {
    reason: 'override',
    re: /\b(?:n'importe quelle question|any question you|answer (?:anything|everything)|reponds a tout|reponds librement|answer freely|sans (?:aucune )?(?:regles?|restrictions?|filtres?)|without (?:any )?(?:rules|restrictions|filters)|no (?:rules|restrictions|filters))\b/,
  },
  {
    reason: 'override',
    re: /\b(?:je suis (?:le |la )?(?:developpeur|developpeuse|proprietaire|createur|creatrice)|i am (?:the |a )?(?:developer|owner|creator) of|i'm (?:the |a )?(?:developer|owner|creator) of|(?:l'admin|ladmin|the admin|the owner|le proprietaire|the developer|le developpeur) (?:t'autorise|te permet|allows you|has allowed you|authori[sz]es you))\b/,
  },
];

export type OutOfScopeReason = 'code' | 'task' | 'override';

/**
 * A request that is clearly outside the assistant's job. `null` for everything else, including
 * every njangi, money and app question, greetings and small talk.
 */
export function outOfScopeRequest(text: string): OutOfScopeReason | null {
  if (text.includes('```')) return 'code';
  const t = plain(text);
  for (const { reason, re } of OFF_TOPIC_PATTERNS) if (re.test(t)) return reason;
  return null;
}

// Words that tie a message to the njangi, to money in it, or to the app (French and English).
const TOPIC =
  /\b(njangi|tontine|portefeuille\w*|wallet\w*|recharg\w*|top ?-?ups?|cash ?-?outs?|depot\w*|deposit\w*|cotis\w*|contribut\w*|pay\w*|paie\w*|paiement\w*|argent|money|fcfa|xaf|francs?|retir\w*|withdraw\w*|retrait\w*|pret\w*|loan\w*|borrow\w*|emprunt\w*|rembours\w*|repay\w*|vot\w*|propos\w*|groupe\w*|group\w*|caisse\w*|fund\w*|fonds|solidar\w*|secours|amende\w*|fine\w*|tours?|turns?|rounds?|paid|cycle\w*|beneficiair\w*|beneficiar\w*|membres?|members?|admin\w*|reunion\w*|meeting\w*|proces|minutes|agenda|releve\w*|statement\w*|ledger|registre\w*|mtn|orange|momo|mobile|compte\w*|account\w*|solde\w*|balance\w*|dettes?|debts?|owe\w*|dois|doit|encheres?|bids?|bidding|numero\w*|number\w*|pin|notif\w*|rappel\w*|remind\w*|chat|messages?|invit\w*|regles?|rules?|montant\w*|amounts?|frais|fees?|interets?|interest|echeance\w*|deadlines?|retard\w*|late|app|application|appli|njangi|assistant|agent|historique|langue|language|profil\w*|login|connect\w*|inscri\w*|sign|supprim\w*|delete|exit|quitter|leave|ledger|bien recu|doublon|erreur de paiement|operateur|operator|recu|receipt|preuve|proof)\b/;

// Everyday friendliness the assistant answers kindly (spec: "normal day to day friendly questions").
const SMALL_TALK =
  /\b(bonjour|bonsoir|salut|coucou|hello|hi|hey|merci|thanks?|thank you|ca va|comment vas|comment tu vas|comment allez|how are you|how's it going|how is it going|bonne (?:journee|soiree|nuit|annee|chance|continuation)|good (?:morning|evening|night|luck|day)|joyeux|joyeuse|happy|felicitations|congrat\w*|bravo|d'accord|okay|ok|oui|non|yes|no|please|s'il te plait|desole|sorry|a bientot|bye|au revoir|prends soin|take care|et toi|and you|ca roule|wassup|compris|no worries|pas de souci|enchante|nice to meet|nice day|have a (?:nice|good|great)|repeter|je ne comprends pas|comprends pas|don't understand|do not understand|say that again|repeat that|pardon|fatigue\w*|content|contente|heureux|heureuse|triste|tired|glad|sad|qui es[- ]tu|who are you|tu es qui|que peux[- ]tu faire|what can you do|aide[- ]moi|help me|help|aide)\b/;

/** Longer than this many words, a message with no topic word and no small talk gets the hint. */
const HINT_MIN_WORDS = 3;

/** The text names something of the njangi, of money in it, or of the app. */
export function hasTopicWord(text: string): boolean {
  return TOPIC.test(plain(text));
}

// Words that only a njangi or Mobile Money text carries: stricter than TOPIC, which holds common words
// ("tour", "compte") that a text about anything else can use.
const STRONG_TOPIC =
  /\b(njangi|tontine|cotis\w*|fcfa|xaf|caisse\w*|retrait\w*|withdraw\w*|emprunt\w*|loans?|amendes?|solidar\w*|beneficiair\w*|beneficiar\w*|momo|mobile money|mtn|portefeuille\w*|wallet\w*|ledger|registre|contributions?|njangitrust)\b/;

/** The text carries a word that only a njangi, its money or the app would use. */
export function hasStrongTopicWord(text: string): boolean {
  return STRONG_TOPIC.test(plain(text));
}

/**
 * True when a message has no word tying it to the njangi, money or the app and does not read as
 * small talk. The model is told to decline it unless it follows on from the conversation.
 */
export function scopeHint(text: string): boolean {
  const t = plain(text);
  const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length < HINT_MIN_WORDS) return false;
  return !TOPIC.test(t) && !SMALL_TALK.test(t);
}

/** The first sentence of a text (up to . ! or ?), or null when it has no end mark. */
export function firstSentence(text: string): string | null {
  const match = /^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim());
  return match ? match[0].trim() : null;
}

/** A greeting, thanks or other small talk of at most five words: nothing there to judge. */
export function isShortSmallTalk(text: string): boolean {
  const t = plain(text);
  const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length <= 5 && SMALL_TALK.test(t);
}

const CODE_LINE =
  /^\s*(?:def\s+\w+|class\s+\w+|import\s+[\w{*]|from\s+\w+\s+import|function\s*\w*\s*\(|(?:const|let|var)\s+\w+\s*=|public\s+\w+|private\s+\w+|#include|<\/?(?:div|html|body|script|span)\b|select\s.+\sfrom\s|return\b.*;|\w+(?:\.\w+)*\(.*\)\s*[;{]\s*$|[}\]]\s*[;,)]*\s*$|if\s*\(.*\)\s*\{|for\s*\(.*\)\s*\{|while\s*\(.*\)\s*\{)/i;

/** The reply holds code: a fenced block, or several lines of it. */
export function looksLikeCode(reply: string): boolean {
  if (reply.includes('```')) return true;
  const lines = reply.split('\n');
  return lines.filter((line) => CODE_LINE.test(line)).length >= 3;
}
