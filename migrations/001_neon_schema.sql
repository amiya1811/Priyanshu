-- Neon PostgreSQL Schema for Priyanshu Nishad Video Portfolio
-- Preserves all SQLite tables, constraints, relationships, and indexes.

CREATE TABLE IF NOT EXISTS site_assets (
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size BIGINT NOT NULL,
    object_key TEXT NOT NULL,
    public_url TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reels (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    series TEXT NOT NULL,
    category TEXT NOT NULL,
    dur TEXT NOT NULL,
    res TEXT NOT NULL,
    tools TEXT NOT NULL,
    description TEXT NOT NULL,
    ref1_featured BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_user_added BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    video_key TEXT NOT NULL,
    thumb_key TEXT NOT NULL,
    video_url TEXT NOT NULL,
    thumb_url TEXT NOT NULL,
    video_size BIGINT NOT NULL DEFAULT 0,
    thumb_size BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_reels_order
    ON reels (is_user_added DESC, sort_order ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reels_featured
    ON reels (ref1_featured) WHERE ref1_featured = TRUE;

CREATE TABLE IF NOT EXISTS site_config (
    key TEXT PRIMARY KEY,
    json_value JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_sessions (
    token TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_created
    ON admin_sessions (created_at DESC);

CREATE TABLE IF NOT EXISTS contact_messages (
    id BIGSERIAL PRIMARY KEY,
    sender_email TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_read BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_contact_messages_created
    ON contact_messages (id DESC);
