-- Needed once for stores created before Pigeon (two plans per product). Run once:
-- npx wrangler d1 execute caffeine-store --remote --file=migrations/003_plans.sql
-- Existing licences keep a NULL plan, which means the product's default plan (iGroup yearly).
ALTER TABLE licences ADD COLUMN plan TEXT;
