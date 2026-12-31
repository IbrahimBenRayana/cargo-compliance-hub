import dotenv from 'dotenv';
import { z } from 'zod';
import { cbpEnvShape, cbpConfigProblems } from '../services/cbp/environment.js';

dotenv.config();

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  FRONTEND_URL: z.string().default('http://localhost:8080'),
  // LANDING_URL — marketing site origin, allowed in CORS so /api/v1/contact
  // (and any future landing→API calls) can reach the server cross-origin.
  // Empty default → CORS allowlist is unchanged in dev; set to your prod
  // landing domain (e.g. https://mycargolens.com) at deploy time.
  LANDING_URL: z.string().default(''),
  CC_API_BASE_URL: z.string().default('https://api-cert.customscity.com'),
  CC_API_TOKEN: z.string().optional(),
  CC_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  // Terminal 49 — container tracking. Optional; the feature self-disables
  // when TERMINAL49_API_KEY is blank (the /tracking/status route reports
  // disabled and the UI hides the page).
  TERMINAL49_API_BASE_URL: z.string().default('https://api.terminal49.com/v2'),
  TERMINAL49_API_KEY:      z.string().default(''),
  // Email (Azure Communication Services SMTP)
  EMAIL_HOST: z.string().default('smtp.azurecomm.net'),
  EMAIL_PORT: z.coerce.number().default(587),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASS: z.string().optional(),
  EMAIL_FROM: z.string().default('noreply@mycargolens.com'),
  EMAIL_FROM_NAME: z.string().default('MyCargoLens'),
  // Stripe (Billing) — optional in dev, required in production (enforced below)
  STRIPE_SECRET_KEY: z.string().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().default(''),
  STRIPE_PUBLISHABLE_KEY: z.string().default(''),
  // Sentry (audit Phase 10). Empty default → Sentry is off in dev / CI
  // and the SDK never initializes. Set to a real DSN in prod via GitHub
  // Secrets → upsert_env → VPS .env. Release tag flows from the deploy
  // SHA so errors group by version.
  SENTRY_DSN: z.string().default(''),
  SENTRY_ENVIRONMENT: z.string().default('production'),
  SENTRY_RELEASE: z.string().default(''),
  // AI provider — Compliance Center features. All optional with sensible
  // defaults; server boots fine without them (graceful degradation via
  // services/ai.ts). When AI_API_KEY is unset the /ai-status endpoint
  // reports disabled and the UI hides AI buttons.
  AI_ASSESSMENT_ENABLED:    z.coerce.boolean().default(false),
  AI_PROVIDER:              z.enum(['openai']).default('openai'),
  AI_MODEL:                 z.string().default('gpt-4o-mini'),
  AI_API_KEY:               z.string().default(''),
  AI_MAX_TOKENS:            z.coerce.number().int().positive().default(2048),
  AI_TEMPERATURE:           z.coerce.number().min(0).max(2).default(0.3),
  // Per-user daily call cap. Resets at UTC midnight.
  AI_RATE_LIMIT_PER_USER:   z.coerce.number().int().positive().default(50),
  // Native HTS classifier (docs/specs/native-hts-classifier.md): its own
  // model (empty = AI_MODEL) and its own daily call budget per user, since one
  // classification makes up to three calls.
  HTS_AI_MODEL:             z.string().default(''),
  HTS_AI_DAILY_CALLS:       z.coerce.number().int().positive().default(450),
  // Reasoning models only (o-series, GPT-5+): how hard each classifier call thinks.
  HTS_AI_REASONING_EFFORT:  z.enum(['low', 'medium', 'high']).default('medium'),
  // Model for the blind second opinion (default: HTS_AI_MODEL). A different
  // model means agreement is evidence from two models, not one model twice.
  HTS_AI_VERIFY_MODEL:      z.string().default(''),
  // CBP CROSS rulings as precedent in the classifier's prompts ('off' for
  // evaluation runs without precedent).
  HTS_PRECEDENT:            z.enum(['on', 'off']).default('on'),
  // Usage limits, in classifications (~$0.12 of AI each). Plans will set the
  // organization allowance later; see docs/specs/native-hts-classifier.md.
  // Defaults fit a ~$50/month classifier budget on gpt-4o (~$0.055 each).
  HTS_LIMIT_PER_MINUTE:     z.coerce.number().int().positive().default(3),
  HTS_LIMIT_USER_DAILY:     z.coerce.number().int().positive().default(20),
  HTS_LIMIT_ORG_MONTHLY:    z.coerce.number().int().positive().default(100),
  HTS_LIMIT_GLOBAL_DAILY:   z.coerce.number().int().positive().default(150),
  HTS_LIMIT_GLOBAL_MONTHLY: z.coerce.number().int().positive().default(900),
  // Document extraction (docs/specs/document-extraction.md): the model that
  // reads documents (empty = AI_MODEL), its output room per document (a long
  // invoice needs several thousand tokens), and a per-user daily call backstop.
  DOC_AI_MODEL:             z.string().default(''),
  DOC_AI_MAX_TOKENS:        z.coerce.number().int().positive().default(12000),
  DOC_AI_DAILY_CALLS:       z.coerce.number().int().positive().default(300),
  // OCR for scans and photos: Azure AI Document Intelligence, Read model. Both empty = no OCR, and a
  // scan or photo is reported as not readable yet. The endpoint is the resource's own
  // (https://<name>.cognitiveservices.azure.com).
  DOC_OCR_ENDPOINT:         z.string().default(''),
  DOC_OCR_KEY:              z.string().default(''),
  // When true, sets OpenAI's `store: false` flag so prompts can't enter
  // their training corpus (zero-retention policy for trade data).
  AI_DISABLE_TRAINING_DATA: z.coerce.boolean().default(true),
  // AI Assistant / live chat widget (both app + marketing surfaces). Reuses the
  // AI_* provider config above for the OpenAI calls; these tune chat behaviour
  // and the anonymous-visitor security model. CHAT_SESSION_SECRET signs the
  // opaque conversationToken handed to anonymous marketing visitors — it has a
  // dev default so the server boots locally, but is REQUIRED in production
  // (enforced below) since a guessable secret would let one visitor read
  // another's conversation.
  CHAT_ENABLED:          z.coerce.boolean().default(true),
  CHAT_SESSION_SECRET:   z.string().min(16).default('dev-chat-session-secret-change-me'),
  CHAT_MAX_TOKENS:       z.coerce.number().int().positive().default(1024),
  CHAT_MAX_HISTORY:      z.coerce.number().int().positive().default(12),
  // Per-anonymous-visitor daily AI call cap (authed users use AI_RATE_LIMIT_PER_USER).
  CHAT_ANON_DAILY_CAP:   z.coerce.number().int().positive().default(30),
  // Where marketing-surface escalations are emailed (reuses the ACS sender).
  CHAT_SUPPORT_EMAIL:    z.string().default('support@mycargolens.com'),
  // 'false' keeps alerts about unanswered or interrupted sends to CBP with staff (services/cbp/unanswered.ts).
  CBP_ALERT_CUSTOMERS:   z.enum(['true', 'false']).default('true'),
  // Marketing leads (routes/contact.ts, services/leads.ts). Every contact-form
  // and /book-a-demo submission is stored in `leads` first, then the team is
  // emailed. LEADS_NOTIFY_TO: comma-separated recipients for sales leads
  // (demo + enterprise); other subjects still go to support@.
  LEADS_NOTIFY_TO: z.string().default('ibrahim.rayana@mycargolens.com'),
  // Prospect confirmation email (conversion plan §4.6 email 1). OFF until the
  // founder approves its copy. Parsed literally: only "true" turns it on.
  LEAD_CONFIRMATION_EMAIL: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Multi-factor auth — AES-256-GCM key that encrypts TOTP secrets at rest
  // (services/mfaCrypto.ts). 32 bytes as 64 hex chars. Optional in dev (a
  // JWT-derived key is used as a fallback), REQUIRED in production (enforced
  // below) — losing/rotating it makes every enrolled TOTP secret undecryptable.
  MFA_ENC_KEY: z
    .string()
    .refine((v) => v === '' || /^[0-9a-fA-F]{64}$/.test(v), {
      message: 'MFA_ENC_KEY must be 64 hex characters (32 bytes)',
    })
    .optional(),
  // Which dashboard people see: off = the classic page, staff = platform admins
  // get the new one, all = everyone. Rolling back is setting this to off.
  DASHBOARD_V2: z.enum(['off', 'staff', 'all']).default('off'),
  // The same choice for the Shipments page.
  SHIPMENTS_V2: z.enum(['off', 'staff', 'all']).default('off'),
  // Who asks CBP directly for manifest queries (CQ) instead of the gateway:
  // off = nobody, staff = platform admins, all = every org filing natively.
  // Off until CBP confirms CQ on our profile (docs/specs/native-manifest-query.md).
  MANIFEST_QUERY_NATIVE: z.enum(['off', 'staff', 'all']).default('off'),
  // Who may send in-bonds (QP/WP) to CBP: off = nobody, staff = platform
  // admins, all = every org with the in-bond capability (docs/specs/native-inbond.md).
  INBOND_NATIVE: z.enum(['off', 'staff', 'all']).default('off'),
  // In-bond is not certified on our production profile (IB = N). Only "true"
  // lets in-bond reach CBP's production environment; set it after CBP sets IB = Y.
  INBOND_PROD_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // ACE Air Manifest, house air waybills (docs/specs/air-ams-native.md): off =
  // nobody and the air queue is never read, staff = platform admins, all =
  // every org. Not certified by CBP: AIR_AMS_PROD_ENABLED keeps air away from
  // CBP's production environment until CBP certifies us.
  AIR_AMS_NATIVE: z.enum(['off', 'staff', 'all']).default('off'),
  AIR_AMS_PROD_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Documents to CBP's Document Image System (docs/specs/dis.md): off = nobody
  // (answers to what was sent are still read), staff = platform admins, all =
  // every org. Not certified by CBP: DIS_PROD_ENABLED keeps it away from CBP's
  // production environment, and DIS_CERT_SEND from its test system until CBP is
  // ready for our tests and Ibrahim says go. Without it they are only built.
  DIS_NATIVE: z.enum(['off', 'staff', 'all']).default('off'),
  DIS_PROD_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  DIS_CERT_SEND: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // FDA data on entries (docs/specs/fda-pga.md): off = no PGA data is saved or
  // sent, staff = platform admins, all = every org. FDA_PGA_PROD_ENABLED keeps
  // it away from CBP's production environment until our client rep confirms
  // FDA authorization and Ibrahim says go.
  FDA_PGA: z.enum(['off', 'staff', 'all']).default('off'),
  FDA_PGA_PROD_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // FDA's Data Dashboard API (OII Unified Logon): past import refusals, read
  // once a week. Empty = not read, and no refusals are shown.
  FDA_DASHBOARD_USER: z.string().default(''),
  FDA_DASHBOARD_KEY:  z.string().default(''),
  // Document extraction (docs/specs/document-extraction.md): prefill an ISF from
  // shipping documents. off = the routes answer 404 and the wizard is unchanged,
  // staff = platform admins, all = everyone. Rolling back is setting this to off.
  DOC_EXTRACTION: z.enum(['off', 'staff', 'all']).default('off'),
  // FDA product code suggestions (docs/specs/fda-pga.md, "AI suggestions"):
  // staff = platform admins only, and it stays there until the held-out gate
  // passes and is recorded in the spec. Own model, second-pass model and
  // daily call budget per user (one suggestion is three calls).
  FDA_SUGGEST: z.enum(['off', 'staff', 'all']).default('off'),
  // The pair the evaluation was run with; the second opinion is another model on purpose.
  FDA_AI_MODEL:             z.string().default('gpt-5.5'),
  FDA_AI_VERIFY_MODEL:      z.string().default('gpt-4o'),
  FDA_AI_DAILY_CALLS:       z.coerce.number().int().positive().default(300),
  // Its allowance: one extraction is one set of documents read. About $0.04 of AI each.
  DOC_LIMIT_USER_DAILY:     z.coerce.number().int().positive().default(20),
  DOC_LIMIT_ORG_MONTHLY:    z.coerce.number().int().positive().default(100),
  DOC_LIMIT_GLOBAL_MONTHLY: z.coerce.number().int().positive().default(600),
  // Days an extraction that was never applied to a filing is kept, with its files.
  DOC_RETENTION_DAYS:       z.coerce.number().int().positive().default(7),
  // Client records: off = the routes answer 404 and the menu has no Clients page,
  // staff = platform admins, all = everyone. Rolling back is setting this to off.
  CLIENT_FILES: z.enum(['off', 'staff', 'all']).default('off'),
  // A cargo release first, its summary later (docs/specs/release-first.md):
  // off = not offered, staff = platform admins, all = everyone.
  RELEASE_FIRST: z.enum(['off', 'staff', 'all']).default('off'),
  // Approval before sending (docs/specs/filing-approval.md): who can turn it on.
  // Not a way to switch it off for an organization that uses it.
  APPROVALS: z.enum(['off', 'staff', 'all']).default('off'),
  // CBP statements (docs/specs/cbp-ach.md): who sees them in the app. They are
  // stored whatever this says; staff always see them. off = nobody else.
  CBP_STATEMENTS: z.enum(['off', 'staff', 'all']).default('off'),
  // Native CBP connection (services/cbp/environment.ts): ABI_TRANSPORT,
  // CBP_ENVIRONMENT (staging = CERT, production = PROD), mq-bridge URL+token.
  ...cbpEnvShape,
  // Copies of CBP messages and entry numbers outside this server
  // (services/offsiteCopy.ts). Blank = on in production, off elsewhere.
  // Switched off in a hurry, so off, false, no and 0 all work; anything else is on.
  OFFSITE_COPY: z.string().trim().toLowerCase().default('')
    .transform((v): 'on' | 'off' | undefined => (v === '' ? undefined : ['off', 'false', 'no', '0'].includes(v) ? 'off' : 'on')),
  OFFSITE_COPY_URL: z.string().trim().default(''),
  OFFSITE_COPY_TOKEN: z.string().trim().default(''),
  OFFSITE_COPY_PREFIX: z.string().trim().default(''),
  OFFSITE_COPY_PUBLIC_KEY: z.string().trim().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

// CBP environment safety (all NODE_ENVs: staging also runs as production).
// The live MQ transport must declare which CBP environment it talks to, so
// staging can never reach CBP PROD and production never CBP CERT.
const cbpProblems = cbpConfigProblems(env);
if (cbpProblems.length > 0) {
  console.error(`❌ Unsafe CBP connection configuration: ${cbpProblems.join('; ')}`);
  process.exit(1);
}

// Production-only hard requirements — fail fast at boot rather than at runtime
if (env.NODE_ENV === 'production') {
  const missing: string[] = [];
  if (!env.CC_API_TOKEN) missing.push('CC_API_TOKEN');
  if (!env.EMAIL_USER)   missing.push('EMAIL_USER');
  if (!env.EMAIL_PASS)   missing.push('EMAIL_PASS');
  // A guessable chat secret lets one anonymous visitor forge another's
  // conversationToken — must be a real secret in prod. Enforced unconditionally
  // (not gated on CHAT_ENABLED) so chat can't later be toggled on at runtime
  // while still signing tokens with the publicly-known dev default.
  if (env.CHAT_SESSION_SECRET === 'dev-chat-session-secret-change-me') {
    missing.push('CHAT_SESSION_SECRET');
  }
  // In dev, mfaCrypto derives a key from JWT_ACCESS_SECRET; prod must supply a
  // dedicated key so MFA secrets survive a JWT-secret rotation and can't be
  // decrypted by anyone who only has the (shorter-lived) JWT secret.
  if (!env.MFA_ENC_KEY) missing.push('MFA_ENC_KEY');
  if (missing.length > 0) {
    console.error(`❌ Missing required production environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }
}
