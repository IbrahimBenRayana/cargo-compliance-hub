-- Presentation fixes for the LOCAL promo database only (mycargolens_promo).
-- Run after prisma/seed.ts and src/scripts/seedDemoData.ts.
-- A fictional operator instead of the seed's name, and no platform-admin menu.
UPDATE users SET first_name = 'Dana', last_name = 'Whitfield', is_platform_admin = false
 WHERE email = 'demo@mycargolens.com';
-- A plan with entries and a (fake) card on file, so no plan banners or locked pages.
INSERT INTO subscriptions (id, org_id, plan_id, status, default_payment_method_id, card_brand, card_last4, card_exp_month, card_exp_year, updated_at)
SELECT gen_random_uuid(), o.id, 'entry', 'card_on_file', 'pm_promo_local', 'visa', '4242', 12, 2030, now()
  FROM organizations o
ON CONFLICT (org_id) DO UPDATE SET plan_id = 'entry', status = 'card_on_file';
-- Entry prices set (never shown) so the dashboard has no "pricing not set up" banner.
UPDATE subscriptions SET entry_linked_cents = 1, entry_only_cents = 1;
-- A made-up filer code of the org's own, so the real one never appears on screen.
INSERT INTO org_cbp_configs (id, org_id, gateway, filer_code, isf_filer_mode_default, service_center_approved_at, updated_at)
SELECT gen_random_uuid(), o.id, 'NATIVE', 'DM1', 'CLIENT', now(), now() FROM organizations o
ON CONFLICT (org_id) DO UPDATE SET filer_code = 'DM1', isf_filer_mode_default = 'CLIENT', service_center_approved_at = now();
UPDATE filings SET isf_filer_mode = 'CLIENT', isf_filer_code = 'DM1' WHERE isf_filer_mode IS NOT NULL OR status = 'draft';
-- Type 86 was discontinued by CBP: its seeded draft must never be on screen.
DELETE FROM abi_documents WHERE entry_type = '86';
-- The draft the film validates: a real US port code, and one HTS number cut short,
-- so the rule check has something true to catch on camera.
UPDATE filings SET foreign_port_of_unlading = '3901',
       commodities = jsonb_set(commodities, '{0,htsCode}', '"9401"')
 WHERE master_bol = 'HLCU349102260' AND status = 'draft';
-- The same draft gets a container, so the AI pre-flight review
-- talks about the HTS number and not about empty optional fields.
UPDATE filings SET
       containers = '[{"number": "HLXU8841207", "type": "40GP", "sealNumber": "HL-DE221904"}]'::jsonb
 WHERE master_bol = 'HLCU349102260' AND status = 'draft';

-- ── Team, audit log and API page (added 2026-12-08) ─────────────────────────
-- Fictional colleagues (they cannot sign in: no usable password), one pending invitation.
INSERT INTO users (id, org_id, email, password_hash, first_name, last_name, role, email_verified, mfa_enabled, last_login_at, created_at, updated_at)
SELECT gen_random_uuid(), o.id, v.email, '!', v.first, v.last, v.role, true, true, now() - v.seen, now() - v.joined, now()
  FROM organizations o,
       (VALUES ('marcus.oyelaran@usimports.example', 'Marcus', 'Oyelaran', 'admin',    interval '42 minutes', interval '212 days'),
               ('priya.raman@usimports.example',     'Priya',  'Raman',    'operator', interval '3 hours',    interval '164 days'),
               ('tomas.herrera@usimports.example',   'Tomas',  'Herrera',  'operator', interval '1 day',      interval '97 days'),
               ('elena.kovacs@usimports.example',    'Elena',  'Kovacs',   'viewer',   interval '6 days',     interval '51 days')
       ) AS v(email, first, last, role, seen, joined)
ON CONFLICT (email) DO UPDATE SET last_login_at = EXCLUDED.last_login_at;
UPDATE users SET created_at = now() - interval '240 days', last_login_at = now() WHERE email = 'demo@mycargolens.com';
DELETE FROM org_invitations;
INSERT INTO org_invitations (id, org_id, invited_by, email, role, token, status, expires_at, created_at)
SELECT gen_random_uuid(), u.org_id, u.id, 'jordan.blake@usimports.example', 'operator', 'promo-' || gen_random_uuid(), 'pending', now() + interval '5 days', now() - interval '2 days'
  FROM users u WHERE u.email = 'demo@mycargolens.com';

-- A readable audit trail: real action names, fictional people, spread over the last days.
DELETE FROM audit_logs;
INSERT INTO audit_logs (id, org_id, user_id, action, entity_type, created_at)
SELECT gen_random_uuid(), u.org_id, u.id, v.action, v.entity, now() - v.ago
  FROM (VALUES ('priya.raman@usimports.example',     'filing.submitted',             'filing',       interval '18 minutes'),
               ('marcus.oyelaran@usimports.example', 'user.login_mfa',               'user',         interval '42 minutes'),
               ('priya.raman@usimports.example',     'filing.created_from_template', 'filing',       interval '1 hour 5 minutes'),
               ('demo@mycargolens.com',              'abi_document.sent',            'abi_document', interval '2 hours 10 minutes'),
               ('priya.raman@usimports.example',     'user.login_mfa',               'user',         interval '3 hours'),
               ('tomas.herrera@usimports.example',   'filing.amended',               'filing',       interval '1 day 1 hour'),
               ('tomas.herrera@usimports.example',   'filing.submitted',             'filing',       interval '1 day 2 hours'),
               ('marcus.oyelaran@usimports.example', 'template.created',             'template',     interval '1 day 5 hours'),
               ('demo@mycargolens.com',              'invitation.created',           'invitation',   interval '2 days'),
               ('demo@mycargolens.com',              'api_key.create',               'api_key',      interval '2 days 3 hours'),
               ('priya.raman@usimports.example',     'filing.duplicated',            'filing',       interval '3 days'),
               ('marcus.oyelaran@usimports.example', 'member.role_changed',          'user',         interval '4 days'),
               ('tomas.herrera@usimports.example',   'filing.created',               'filing',       interval '4 days 6 hours'),
               ('demo@mycargolens.com',              'organization.updated',         'organization', interval '5 days'),
               ('elena.kovacs@usimports.example',    'user.login_mfa',               'user',         interval '6 days'),
               ('priya.raman@usimports.example',     'filing.submitted',             'filing',       interval '6 days 4 hours'),
               ('marcus.oyelaran@usimports.example', 'filing.cancelled',             'filing',       interval '7 days'),
               ('elena.kovacs@usimports.example',    'user.mfa_enabled',             'user',         interval '8 days'),
               ('elena.kovacs@usimports.example',    'invitation.accepted',          'invitation',   interval '8 days 1 hour')
       ) AS v(email, action, entity, ago)
  JOIN users u ON u.email = v.email;

-- API keys and a webhook: made-up values. The hashes are of nothing: these keys open nothing.
DELETE FROM api_keys; DELETE FROM webhook_endpoints;
INSERT INTO api_keys (id, org_id, name, prefix, key_hash, scopes, created_by, last_used_at, created_at)
SELECT gen_random_uuid(), u.org_id, v.name, v.prefix, 'promo-not-a-hash-' || v.prefix, v.scopes, u.id, now() - v.used, now() - v.made
  FROM users u,
       (VALUES ('TMS integration',   'mcl_live_demo4f2a', ARRAY['filings:read','filings:write'], interval '6 minutes', interval '2 days 3 hours'),
               ('Reporting (read)',  'mcl_live_demo91c7', ARRAY['filings:read','entries:read'],  interval '5 hours',   interval '38 days')
       ) AS v(name, prefix, scopes, used, made)
 WHERE u.email = 'demo@mycargolens.com';
INSERT INTO webhook_endpoints (id, org_id, url, secret, secret_prefix, events, active, description, created_by, last_status, last_delivery_at, created_at, updated_at)
SELECT gen_random_uuid(), u.org_id, 'https://tms.usimports.example/hooks/customs', 'whsec_demo_not_a_secret', 'whsec_demo', ARRAY['filing.accepted','filing.rejected','entry.accepted'], true, 'TMS status updates', u.id, 200, now() - interval '18 minutes', now() - interval '2 days 3 hours', now()
  FROM users u WHERE u.email = 'demo@mycargolens.com';
