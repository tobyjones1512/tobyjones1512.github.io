-- Only needed if you already ran the first schema.sql. Run once:
-- npx wrangler d1 execute caffeine-store --remote --file=migrations/002_subscriptions.sql
ALTER TABLE licences ADD COLUMN subscription_id TEXT;
ALTER TABLE licences ADD COLUMN last_synced INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS licences_subscription ON licences(subscription_id);
