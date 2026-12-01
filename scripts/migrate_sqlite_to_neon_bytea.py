#!/usr/bin/env python3
"""
Safe Read-Only SQLite -> Neon PostgreSQL Migration (Non-Video BYTEA Edition)
- Opens database/portfolio.db strictly in ?mode=ro read-only mode (never modifies it).
- Loads DATABASE_URL from .env (never prints or logs credentials).
- Applies non-destructive schema migrations (001_neon_schema.sql + 002_neon_media_bytea.sql).
- Migrates all 33 reels metadata, admin_auth credentials, contact_messages, site_config,
  and all non-video media blobs (images, thumbnails, audio) as BYTEA with SHA-256 hashes.
- Explicitly skips all video blobs while keeping video_url empty until videos are uploaded.
- Validates exact row counts and per-asset SHA-256 + byte-size parity after migration.
"""

import hashlib
import json
import os
import sqlite3
import urllib.parse

import psycopg

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(BASE_DIR, ".env")
SQLITE_PATH = os.path.join(BASE_DIR, "database", "portfolio.db")
SCHEMA_001 = os.path.join(BASE_DIR, "migrations", "001_neon_schema.sql")
SCHEMA_002 = os.path.join(BASE_DIR, "migrations", "002_neon_media_bytea.sql")

ALLOWED_MEDIA_KINDS = ("image", "thumbnail", "audio")


def load_env_file(path: str):
    if not os.path.isfile(path):
        return
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def get_pg_url() -> str:
    raw = os.environ.get("DATABASE_URL", "").strip().strip('"').strip("'")
    if not raw:
        raise RuntimeError("DATABASE_URL is missing or empty in .env / environment.")
    if raw.startswith("postgres://"):
        raw = "postgresql://" + raw[len("postgres://") :]
    if "sslmode=" not in raw:
        raw += ("&" if "?" in raw else "?") + "sslmode=require"
    return raw


def canonical_public_url(kind: str, key: str) -> str:
    if kind == "thumbnail" and key.startswith("thumb:"):
        ident = key[len("thumb:") :]
        return f"/media/thumb/{urllib.parse.quote(ident)}"
    return f"/media/asset/{urllib.parse.quote(key)}"


def main():
    load_env_file(ENV_PATH)
    pg_url = get_pg_url()

    if not os.path.isfile(SQLITE_PATH):
        raise FileNotFoundError(f"SQLite database not found: {SQLITE_PATH}")

    sq_uri = f"file:{urllib.parse.quote(SQLITE_PATH.replace(os.sep, '/'))}?mode=ro"
    sq = sqlite3.connect(sq_uri, uri=True)
    sq.row_factory = sqlite3.Row

    expected_assets = {}

    try:
        with psycopg.connect(pg_url, connect_timeout=15) as pg:
            # 1. Ensure schema exists cleanly (non-destructive)
            for schema_file in (SCHEMA_001, SCHEMA_002):
                with open(schema_file, encoding="utf-8") as sf:
                    pg.execute(sf.read())
            pg.commit()
            print("1. Schema verified (001_neon_schema.sql + 002_neon_media_bytea.sql).")

            # 2. Migrate non-video media blobs ONLY (image, thumbnail, audio)
            blobs = sq.execute(
                """
                SELECT id, kind, key, mime_type, byte_size, data
                FROM media_blobs
                WHERE kind IN ('image', 'thumbnail', 'audio')
                ORDER BY id ASC
                """
            ).fetchall()

            for row in blobs:
                raw_bytes = bytes(row["data"])
                digest = hashlib.sha256(raw_bytes).hexdigest()
                kind = row["kind"]
                key = row["key"]
                mime_type = row["mime_type"]
                byte_size = len(raw_bytes)
                public_url = canonical_public_url(kind, key)

                if byte_size != row["byte_size"]:
                    raise RuntimeError(f"Size mismatch reading SQLite blob {key}: {byte_size} != {row['byte_size']}")

                expected_assets[key] = (kind, mime_type, byte_size, digest, public_url)

                pg.execute(
                    """
                    INSERT INTO site_assets (
                        key, kind, mime_type, byte_size, object_key, public_url, sha256, data
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (key) DO UPDATE SET
                        kind = EXCLUDED.kind,
                        mime_type = EXCLUDED.mime_type,
                        byte_size = EXCLUDED.byte_size,
                        object_key = EXCLUDED.object_key,
                        public_url = EXCLUDED.public_url,
                        sha256 = EXCLUDED.sha256,
                        data = EXCLUDED.data
                    """,
                    (key, kind, mime_type, byte_size, "", public_url, digest, raw_bytes),
                )
            pg.commit()
            print(f"2. Migrated {len(expected_assets)} non-video BYTEA assets (video blobs skipped).")

            # 3. Migrate all reel metadata (preserving order, featured flags, user-added flags)
            reel_rows = sq.execute(
                """
                SELECT r.id, r.title, r.series, r.category, r.dur, r.res, r.tools,
                       r.description, r.ref1_featured, r.sort_order, r.is_user_added, r.created_at,
                       tb.key AS thumb_blob_key, tb.byte_size AS thumb_byte_size
                FROM reels r
                LEFT JOIN media_blobs tb ON tb.id = r.thumb_blob_id
                ORDER BY r.sort_order ASC, r.created_at DESC
                """
            ).fetchall()

            for r in reel_rows:
                rid = r["id"]
                t_key = r["thumb_blob_key"] or f"thumb:{rid}"
                t_url = canonical_public_url("thumbnail", t_key) if t_key in expected_assets else ""
                t_size = int(r["thumb_byte_size"] or 0) if t_url else 0

                pg.execute(
                    """
                    INSERT INTO reels (
                        id, title, series, category, dur, res, tools, description,
                        ref1_featured, sort_order, is_user_added, created_at,
                        video_key, thumb_key, video_url, thumb_url, video_size, thumb_size
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        title = EXCLUDED.title,
                        series = EXCLUDED.series,
                        category = EXCLUDED.category,
                        dur = EXCLUDED.dur,
                        res = EXCLUDED.res,
                        tools = EXCLUDED.tools,
                        description = EXCLUDED.description,
                        ref1_featured = EXCLUDED.ref1_featured,
                        sort_order = EXCLUDED.sort_order,
                        is_user_added = EXCLUDED.is_user_added,
                        created_at = EXCLUDED.created_at,
                        thumb_key = CASE WHEN reels.thumb_url <> '' THEN reels.thumb_key ELSE EXCLUDED.thumb_key END,
                        thumb_url = CASE WHEN reels.thumb_url <> '' THEN reels.thumb_url ELSE EXCLUDED.thumb_url END,
                        thumb_size = CASE WHEN reels.thumb_url <> '' THEN reels.thumb_size ELSE EXCLUDED.thumb_size END
                    """,
                    (
                        rid,
                        r["title"],
                        r["series"],
                        r["category"],
                        r["dur"],
                        r["res"],
                        r["tools"],
                        r["description"],
                        bool(r["ref1_featured"]),
                        int(r["sort_order"]),
                        bool(r["is_user_added"]),
                        r["created_at"],
                        "",
                        t_key if t_url else "",
                        "",
                        t_url,
                        0,
                        t_size,
                    ),
                )
            pg.commit()
            print(f"3. Migrated {len(reel_rows)} reel metadata records (video URLs kept empty until uploaded).")

            # 4. Migrate admin_auth cleanly
            admin_rows = sq.execute(
                "SELECT id, email, salt, password_hash, updated_at FROM admin_auth"
            ).fetchall()
            for a in admin_rows:
                pg.execute(
                    """
                    INSERT INTO admin_auth (id, email, salt, password_hash, updated_at)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        email = EXCLUDED.email,
                        salt = EXCLUDED.salt,
                        password_hash = EXCLUDED.password_hash,
                        updated_at = EXCLUDED.updated_at
                    """,
                    (a["id"], a["email"], a["salt"], a["password_hash"], a["updated_at"]),
                )
            pg.commit()
            print(f"4. Migrated {len(admin_rows)} admin_auth record.")

            # 5. Migrate site_config & contact_messages & admin_sessions if present
            cfg_rows = sq.execute("SELECT key, json_value FROM site_config").fetchall()
            for cfg in cfg_rows:
                pg.execute(
                    """
                    INSERT INTO site_config (key, json_value)
                    VALUES (%s, %s::jsonb)
                    ON CONFLICT (key) DO UPDATE SET json_value = EXCLUDED.json_value
                    """,
                    (cfg["key"], cfg["json_value"]),
                )

            msg_rows = sq.execute(
                "SELECT id, sender_email, message, created_at, is_read FROM contact_messages"
            ).fetchall()
            for m in msg_rows:
                pg.execute(
                    """
                    INSERT INTO contact_messages (id, sender_email, message, created_at, is_read)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (m["id"], m["sender_email"], m["message"], m["created_at"], bool(m["is_read"])),
                )
            if msg_rows:
                pg.execute(
                    "SELECT setval(pg_get_serial_sequence('contact_messages', 'id'), COALESCE((SELECT MAX(id) FROM contact_messages), 1), true)"
                )

            sess_rows = sq.execute("SELECT token, email, created_at FROM admin_sessions").fetchall()
            for s in sess_rows:
                pg.execute(
                    """
                    INSERT INTO admin_sessions (token, email, created_at)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (token) DO NOTHING
                    """,
                    (s["token"], s["email"], s["created_at"]),
                )
            pg.commit()
            print(f"5. Synced auxiliary tables (site_config={len(cfg_rows)}, contact_messages={len(msg_rows)}, admin_sessions={len(sess_rows)}).")

            # 6. Strict Post-Migration Parity Verification
            pg_reel_count = pg.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
            pg_featured_count = pg.execute("SELECT COUNT(*) FROM reels WHERE ref1_featured = TRUE").fetchone()[0]
            pg_user_added_count = pg.execute("SELECT COUNT(*) FROM reels WHERE is_user_added = TRUE").fetchone()[0]
            pg_admin_count = pg.execute("SELECT COUNT(*) FROM admin_auth").fetchone()[0]
            pg_video_asset_count = pg.execute("SELECT COUNT(*) FROM site_assets WHERE kind = 'video'").fetchone()[0]
            pg_nonvideo_count = pg.execute(
                "SELECT COUNT(*) FROM site_assets WHERE kind IN ('image', 'thumbnail', 'audio')"
            ).fetchone()[0]

            sq_featured_count = sq.execute("SELECT COUNT(*) FROM reels WHERE ref1_featured = 1").fetchone()[0]
            sq_user_added_count = sq.execute("SELECT COUNT(*) FROM reels WHERE is_user_added = 1").fetchone()[0]

            assert pg_reel_count == len(reel_rows), f"Reel count mismatch: {pg_reel_count} != {len(reel_rows)}"
            assert pg_featured_count == sq_featured_count, f"Featured count mismatch: {pg_featured_count} != {sq_featured_count}"
            assert pg_user_added_count == sq_user_added_count, f"User-added count mismatch: {pg_user_added_count} != {sq_user_added_count}"
            assert pg_admin_count == len(admin_rows), f"Admin auth count mismatch: {pg_admin_count} != {len(admin_rows)}"
            assert pg_video_asset_count == 0, f"Unexpected video blobs in Neon: {pg_video_asset_count}"
            assert pg_nonvideo_count == len(expected_assets), f"Non-video asset count mismatch: {pg_nonvideo_count} != {len(expected_assets)}"

            # Verify every single migrated BYTEA blob hash & byte length against SQLite
            pg_assets = pg.execute(
                "SELECT key, kind, mime_type, byte_size, sha256, public_url, data FROM site_assets WHERE kind IN ('image', 'thumbnail', 'audio')"
            ).fetchall()

            for key, kind, mime_type, byte_size, sha_col, public_url, data_buf in pg_assets:
                exp_kind, exp_mime, exp_size, exp_sha, exp_url = expected_assets[key]
                actual_bytes = bytes(data_buf or b"")
                actual_sha = hashlib.sha256(actual_bytes).hexdigest()
                assert kind == exp_kind, f"Kind mismatch for {key}"
                assert mime_type == exp_mime, f"MIME mismatch for {key}"
                assert byte_size == exp_size == len(actual_bytes), f"Size mismatch for {key}"
                assert sha_col == exp_sha == actual_sha, f"SHA-256 mismatch for {key}"
                assert public_url == exp_url, f"Public URL mismatch for {key}"

            print(
                f"6. Validation PASSED: reels={pg_reel_count} (featured={pg_featured_count}, user_added={pg_user_added_count}), "
                f"non_video_bytea={pg_nonvideo_count}, video_blobs_in_neon={pg_video_asset_count}, "
                f"admin_auth={pg_admin_count}, all {len(pg_assets)} SHA-256 checksums match!"
            )
    finally:
        sq.close()


if __name__ == "__main__":
    main()
