export const operationsSchema = `
ALTER TABLE company ADD COLUMN IF NOT EXISTS operations jsonb NOT NULL DEFAULT '{}';
ALTER TABLE company ADD COLUMN IF NOT EXISTS announcement jsonb;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS reviewer boolean NOT NULL DEFAULT false;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS trial_until date;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS trial_goal integer NOT NULL DEFAULT 1;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS trial_since timestamptz;
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS availability text NOT NULL DEFAULT '';
ALTER TABLE deputies ADD COLUMN IF NOT EXISTS brigade text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS deputy_training (
  deputy_id text PRIMARY KEY REFERENCES deputies(telegram_id),
  id uuid NOT NULL UNIQUE,
  step integer NOT NULL DEFAULT 0 CHECK(step BETWEEN 0 AND 4),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  viewed_at timestamptz,
  completed_at timestamptz
);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS owner_note text NOT NULL DEFAULT '';
ALTER TABLE applications ADD COLUMN IF NOT EXISTS answers jsonb NOT NULL DEFAULT '[]';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS decision_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS telegram_photos jsonb;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS review_after timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS quoted_rates jsonb;
CREATE INDEX IF NOT EXISTS audit_report_events ON audit ((detail->>'report'),id DESC) WHERE detail ? 'report';
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS delivery_result text;
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS visual_hash bit(192);
CREATE TABLE IF NOT EXISTS report_revisions (
  report_id uuid NOT NULL REFERENCES reports, version integer NOT NULL,
  fields jsonb NOT NULL, evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(report_id,version)
);
CREATE TABLE IF NOT EXISTS report_photo_notes (
  report_id uuid NOT NULL REFERENCES reports, version integer NOT NULL,
  stage text NOT NULL CHECK(stage IN ('start','end')), note text NOT NULL,
  PRIMARY KEY(report_id,version,stage)
);
CREATE TABLE IF NOT EXISTS activity_events (
  event_key text PRIMARY KEY, telegram_id text NOT NULL, name text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('bot','app')), happened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_latest ON activity_events(happened_at DESC);
CREATE TABLE IF NOT EXISTS rate_periods (
  starts_on date PRIMARY KEY, rates jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS money_entries (
  id uuid PRIMARY KEY, amount bigint NOT NULL CHECK(amount>=0), kind text NOT NULL CHECK(kind IN ('bonus','balance')),
  deputy_id text REFERENCES deputies, note text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz
);
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS comparison bigint;
CREATE TABLE IF NOT EXISTS month_closings (
  month date PRIMARY KEY, snapshot jsonb NOT NULL, closed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS work_assignments (
  id uuid PRIMARY KEY, title text NOT NULL, deputy_id text NOT NULL REFERENCES deputies,
  assigned_at timestamptz NOT NULL DEFAULT now(), report_id uuid UNIQUE REFERENCES reports
);
CREATE TABLE IF NOT EXISTS work_assignment_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, assignment_id uuid NOT NULL REFERENCES work_assignments,
  deputy_id text NOT NULL REFERENCES deputies, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contests ADD COLUMN IF NOT EXISTS finalized_at timestamptz;
ALTER TABLE contests ADD COLUMN IF NOT EXISTS results jsonb;
CREATE TABLE IF NOT EXISTS contest_brigades (
  contest_id uuid NOT NULL REFERENCES contests, deputy_id text NOT NULL REFERENCES deputies,
  brigade text NOT NULL, PRIMARY KEY(contest_id,deputy_id)
);
CREATE TABLE IF NOT EXISTS staged_evidence (
  key uuid PRIMARY KEY, deputy_id text NOT NULL REFERENCES deputies,
  stage text NOT NULL CHECK(stage IN ('start','end')), bytes bytea NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day'
);
CREATE TABLE IF NOT EXISTS support_requests (
  id uuid PRIMARY KEY,
  author_id text NOT NULL,
  author_name text NOT NULL,
  description text NOT NULL,
  screen text NOT NULL,
  app_version text NOT NULL,
  screenshot bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS transfer_id uuid REFERENCES transfers(id);
CREATE UNIQUE INDEX IF NOT EXISTS support_requests_transfer ON support_requests(transfer_id);
CREATE INDEX IF NOT EXISTS transfer_items_report ON transfer_items(report_id);
-- Earlier single-report confirmations did not create a transfer record.
WITH unrecorded AS (
  SELECT p.report_id,p.deputy_id,r.account,p.paid_at,
    p.paid_amount-coalesce((SELECT sum(t.amount) FROM transfer_items t WHERE t.report_id=p.report_id),0) AS amount
  FROM payouts p JOIN reports r ON r.id=p.report_id WHERE p.paid_at IS NOT NULL
), inserted AS (
  INSERT INTO transfers(id,request_id,deputy_id,amount,account,created_at)
  SELECT report_id,report_id,deputy_id,amount,account,paid_at FROM unrecorded WHERE amount>0
  ON CONFLICT DO NOTHING RETURNING id,amount
)
INSERT INTO transfer_items(transfer_id,report_id,amount)
SELECT id,id,amount FROM inserted;
CREATE INDEX IF NOT EXISTS support_requests_created ON support_requests(created_at DESC);
CREATE TABLE IF NOT EXISTS broadcasts (
  id uuid PRIMARY KEY,
  text text NOT NULL,
  photo bytea,
  members text[],
  options jsonb NOT NULL DEFAULT '[]',
  confirm_read boolean NOT NULL DEFAULT false,
  allow_reply boolean NOT NULL DEFAULT true,
  multiple boolean NOT NULL DEFAULT false,
  priority boolean NOT NULL DEFAULT false,
  scheduled_at timestamptz,
  closes_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  cancelled_at timestamptz
);
CREATE TABLE IF NOT EXISTS broadcast_deliveries (
  broadcast_id uuid NOT NULL REFERENCES broadcasts(id),
  deputy_id text NOT NULL REFERENCES deputies(telegram_id),
  sent_at timestamptz,
  message_id bigint,
  failure text,
  confirmed_at timestamptz,
  votes smallint[] NOT NULL DEFAULT '{}',
  responded_at timestamptz,
  prompted_message bigint,
  reminded_at timestamptz,
  PRIMARY KEY(broadcast_id,deputy_id)
);
CREATE TABLE IF NOT EXISTS broadcast_replies (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  broadcast_id uuid NOT NULL,
  deputy_id text NOT NULL,
  body text NOT NULL,
  photo_file_id text,
  from_owner boolean NOT NULL DEFAULT false,
  telegram_message bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(broadcast_id,deputy_id) REFERENCES broadcast_deliveries(broadcast_id,deputy_id),
  UNIQUE (deputy_id,telegram_message)
);
`;
