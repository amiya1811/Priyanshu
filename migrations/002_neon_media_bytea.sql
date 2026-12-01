-- Non-destructive, idempotent migration to store non-video media (images, thumbnails, audio)
-- directly in Neon PostgreSQL BYTEA alongside reel metadata and admin authentication.

ALTER TABLE site_assets
    ADD COLUMN IF NOT EXISTS data BYTEA;

ALTER TABLE site_assets
    ALTER COLUMN object_key SET DEFAULT '';

ALTER TABLE site_assets
    ALTER COLUMN public_url SET DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_site_assets_kind
    ON site_assets (kind);

ALTER TABLE reels
    ALTER COLUMN video_key SET DEFAULT '';

ALTER TABLE reels
    ALTER COLUMN thumb_key SET DEFAULT '';

ALTER TABLE reels
    ALTER COLUMN video_url SET DEFAULT '';

ALTER TABLE reels
    ALTER COLUMN thumb_url SET DEFAULT '';
