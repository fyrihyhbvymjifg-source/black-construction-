export const schema = `
CREATE TABLE IF NOT EXISTS company (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  name text NOT NULL DEFAULT 'BLACK CONSTRUCTION',
  timezone text NOT NULL DEFAULT 'Europe/Moscow',
  group_id text,
  reports_topic integer,
  payments_topic integer,
  stats_topic integer,
  stats_hour integer NOT NULL DEFAULT 9 CHECK (stats_hour BETWEEN 0 AND 23)
);
INSERT INTO company DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE company ADD COLUMN IF NOT EXISTS group_invite_url text;
ALTER TABLE company ADD COLUMN IF NOT EXISTS contest_settings jsonb;
CREATE TABLE IF NOT EXISTS deputies (
  telegram_id text PRIMARY KEY,
  nickname text NOT NULL,
  blocked boolean NOT NULL DEFAULT false,
  weekly_norm integer NOT NULL DEFAULT 5 CHECK (weekly_norm >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS deputy_nickname ON deputies(lower(nickname));
CREATE TABLE IF NOT EXISTS warnings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deputy_id text NOT NULL REFERENCES deputies,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leaves (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deputy_id text NOT NULL REFERENCES deputies,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  note text NOT NULL,
  CHECK (ends_on >= starts_on)
);
CREATE TABLE IF NOT EXISTS reports (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  deputy_id text NOT NULL REFERENCES deputies,
  kind text NOT NULL CHECK (kind IN ('high', 'medium')),
  status text NOT NULL CHECK (status IN ('active', 'submitted', 'revision', 'rejected', 'approved')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  account text NOT NULL,
  balance_before bigint NOT NULL CHECK (balance_before >= 0),
  balance_after bigint CHECK (balance_after >= 0),
  comment text NOT NULL DEFAULT '',
  review_note text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 0
);
ALTER TABLE reports ADD COLUMN IF NOT EXISTS cooldown text
  CHECK (cooldown ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE reports ALTER COLUMN balance_before DROP NOT NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS first_submitted_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS contest_verified boolean NOT NULL DEFAULT false;
UPDATE reports SET first_submitted_at=submitted_at WHERE first_submitted_at IS NULL AND submitted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS reports_first_submission ON reports(first_submitted_at) WHERE first_submitted_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS contests (
  id uuid PRIMARY KEY,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS contests_start ON contests(starts_at DESC);
ALTER TABLE contests ADD COLUMN IF NOT EXISTS settings jsonb;
CREATE TABLE IF NOT EXISTS telegram_report_drafts (
  chat_id text NOT NULL,
  topic_id integer NOT NULL,
  deputy_id text NOT NULL REFERENCES deputies,
  details jsonb,
  photos jsonb NOT NULL DEFAULT '[]',
  album_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, topic_id, deputy_id)
);
CREATE TABLE IF NOT EXISTS telegram_report_inputs (
  chat_id text NOT NULL,
  message_id integer NOT NULL,
  album_id text,
  consumed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, message_id)
);
CREATE TABLE IF NOT EXISTS telegram_report_prompts (
  chat_id text NOT NULL,
  message_id integer NOT NULL,
  topic_id integer NOT NULL,
  author_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS telegram_report_prompts_author
  ON telegram_report_prompts(chat_id, topic_id, author_id, created_at);
CREATE INDEX IF NOT EXISTS telegram_completed_albums ON telegram_report_inputs(chat_id,album_id) WHERE consumed;
CREATE UNIQUE INDEX IF NOT EXISTS active_report_per_deputy
  ON reports(deputy_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS reports_deputy_start ON reports(deputy_id, started_at DESC);
CREATE INDEX IF NOT EXISTS reports_approval ON reports(approved_at) WHERE status = 'approved';
CREATE TABLE IF NOT EXISTS evidence (
  report_id uuid NOT NULL REFERENCES reports,
  stage text NOT NULL CHECK (stage IN ('start','end')),
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  sha256 text NOT NULL UNIQUE,
  bytes bytea,
  telegram_file_id text,
  PRIMARY KEY (report_id,stage)
);
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS telegram_file_id text;
ALTER TABLE evidence ALTER COLUMN bytes DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='evidence'::regclass AND conname='evidence_storage') THEN
    ALTER TABLE evidence ADD CONSTRAINT evidence_storage CHECK ((bytes IS NULL) <> (telegram_file_id IS NULL));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS evidence_fingerprints (
  sha256 text PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES reports,
  stage text NOT NULL CHECK (stage IN ('start','end'))
);
INSERT INTO evidence_fingerprints(sha256,report_id,stage)
  SELECT sha256,report_id,stage FROM evidence ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS payouts (
  report_id uuid PRIMARY KEY REFERENCES reports,
  deputy_id text NOT NULL REFERENCES deputies,
  amount bigint NOT NULL CHECK (amount > 0),
  accrued_at timestamptz NOT NULL DEFAULT now(),
  authorized_at timestamptz,
  paid_at timestamptz,
  CHECK (paid_at IS NULL OR authorized_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS payouts_unpaid_deputy ON payouts(deputy_id) WHERE paid_at IS NULL;
CREATE TABLE IF NOT EXISTS audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  kind text NOT NULL,
  data jsonb NOT NULL,
  progress jsonb,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  last_error text
);
CREATE TABLE IF NOT EXISTS bot_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_update bigint NOT NULL DEFAULT 0
);
INSERT INTO bot_state DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS account text NOT NULL DEFAULT '';
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS remind_cooldown boolean NOT NULL DEFAULT false;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS telegram_chat text;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS telegram_message integer;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS source_chat text;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS source_message integer;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS paid_amount bigint NOT NULL DEFAULT 0;
UPDATE payouts SET paid_amount=amount WHERE paid_at IS NOT NULL AND paid_amount=0;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='payout_paid_amount_bounds') THEN
 ALTER TABLE payouts ADD CONSTRAINT payout_paid_amount_bounds CHECK (paid_amount>=0 AND paid_amount<=amount);
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS applications (
 id uuid PRIMARY KEY, telegram_id text NOT NULL, nickname text NOT NULL, experience text NOT NULL,
 availability text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS applications_pending ON applications(telegram_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS chat_sessions (
 telegram_id text PRIMARY KEY, flow text NOT NULL, step text NOT NULL, data jsonb NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat_receipts (update_id bigint PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS transfers (
 id uuid PRIMARY KEY, request_id uuid NOT NULL UNIQUE, deputy_id text NOT NULL REFERENCES deputies,
 amount bigint NOT NULL CHECK(amount>0), account text NOT NULL, proof_file_id text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS transfer_items (
 transfer_id uuid NOT NULL REFERENCES transfers, report_id uuid NOT NULL REFERENCES reports,
 amount bigint NOT NULL CHECK(amount>0), PRIMARY KEY(transfer_id,report_id)
);
CREATE TABLE IF NOT EXISTS cooldown_reminders (
 report_id uuid PRIMARY KEY REFERENCES reports, deputy_id text NOT NULL REFERENCES deputies,
 due_at timestamptz NOT NULL, delivered_at timestamptz
);

ALTER TABLE payouts ADD COLUMN IF NOT EXISTS revenue bigint;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS rent bigint;
UPDATE payouts p SET revenue=CASE r.kind WHEN 'high' THEN 1000000 ELSE 500000 END,
  rent=CASE r.kind WHEN 'high' THEN 150000 ELSE 100000 END
  FROM reports r WHERE r.id=p.report_id AND (p.revenue IS NULL OR p.rent IS NULL);
ALTER TABLE payouts ALTER COLUMN revenue SET NOT NULL;
ALTER TABLE payouts ALTER COLUMN rent SET NOT NULL;
`;
