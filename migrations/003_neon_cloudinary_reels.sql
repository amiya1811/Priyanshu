-- Non-destructive, idempotent migration adding Cloudinary video/image metadata
-- and playback fields to the existing Neon PostgreSQL `reels` table.
-- Preserves all 33 existing reel records, ordering, featured flags, and `site_assets` BYTEA rows.

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT NOT NULL DEFAULT '';

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS thumb_public_id TEXT NOT NULL DEFAULT '';

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS resource_type TEXT NOT NULL DEFAULT '';

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT '';

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS duration_sec DOUBLE PRECISION NOT NULL DEFAULT 0;

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS width INTEGER NOT NULL DEFAULT 0;

ALTER TABLE reels
    ADD COLUMN IF NOT EXISTS height INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_reels_cloudinary_pid
    ON reels (cloudinary_public_id)
    WHERE cloudinary_public_id <> '';
