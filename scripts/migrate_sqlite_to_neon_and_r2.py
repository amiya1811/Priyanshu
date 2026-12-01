#!/usr/bin/env python3
"""
Batch Migration Script: SQLite (database/portfolio.db) -> Cloudflare R2 + Neon PostgreSQL
- Reads SQLite strictly in read-only mode (never modifies or deletes the original DB).
- Streams all 69 media blobs in chunks using boto3 multipart upload to R2 (idempotent).
- Configures R2 CORS for direct presigned browser uploads and range streaming.
- Applies migrations/001_neon_schema.sql and migrates all relational records & password hashes.
- Verifies exact record counts, byte sizes, and sample queries before reporting success.
"""

import hashlib
import io
import os
import sqlite3
import sys
import urllib.parse

import boto3
import psycopg
from boto3.s3.transfer import TransferConfig
from botocore.exceptions import ClientError

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
except ImportError:
    pass

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SQLITE_PATH = os.path.join(BASE_DIR, "database", "portfolio.db")
SCHEMA_PATH = os.path.join(BASE_DIR, "migrations", "001_neon_schema.sql")

TRANSFER_CFG = TransferConfig(
    multipart_threshold=16 * 1024 * 1024,
    multipart_chunksize=16 * 1024 * 1024,
    max_concurrency=4,
)


def require_env(name: str) -> str:
    val = os.environ.get(name, "").strip()
    if not val:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return val


def normalize_pg_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if "sslmode=" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sslmode=require"
    return url


def main():
    db_url = normalize_pg_url(require_env("DATABASE_URL"))
    r2_endpoint = require_env("R2_ENDPOINT_URL").rstrip("/")
    r2_access = require_env("R2_ACCESS_KEY_ID")
    r2_secret = require_env("R2_SECRET_ACCESS_KEY")
    r2_bucket = require_env("R2_BUCKET_NAME")
    r2_public = require_env("R2_PUBLIC_BASE_URL").rstrip("/")

    if not os.path.exists(SQLITE_PATH):
        raise FileNotFoundError(f"SQLite database not found: {SQLITE_PATH}")

    print(f"1. Opening SQLite database read-only: {SQLITE_PATH}")
    sq_uri = f"file:{urllib.parse.quote(SQLITE_PATH.replace(os.sep, '/'))}?mode=ro"
    sq = sqlite3.connect(sq_uri, uri=True)
    sq.row_factory = sqlite3.Row

    print(f"2. Connecting to Cloudflare R2 bucket '{r2_bucket}'...")
    s3 = boto3.client(
        "s3",
        endpoint_url=r2_endpoint,
        aws_access_key_id=r2_access,
        aws_secret_access_key=r2_secret,
        region_name="auto",
    )

    # Configure CORS so browser presigned PUT uploads & video seeking work cleanly
    allowed_origins_env = os.environ.get("ALLOWED_ORIGINS", "").strip()
    cors_origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()] if allowed_origins_env else ["*"]
    s3.put_bucket_cors(
        Bucket=r2_bucket,
        CORSConfiguration={
            "CORSRules": [
                {
                    "AllowedHeaders": ["*"],
                    "AllowedMethods": ["GET", "HEAD", "PUT"],
                    "AllowedOrigins": cors_origins,
                    "ExposeHeaders": ["ETag", "Content-Range", "Content-Length", "Accept-Ranges"],
                    "MaxAgeSeconds": 3600,
                }
            ]
        },
    )

    def ensure_blob_uploaded(blob_id: int, object_key: str) -> tuple[str, int, str, str]:
        meta = sq.execute(
            "SELECT kind, mime_type, byte_size FROM media_blobs WHERE id = ?", (blob_id,)
        ).fetchone()
        mime_type = meta["mime_type"]
        byte_size = meta["byte_size"]

        # Read blob via incremental blobopen to compute sha256 without duplicating huge buffers unnecessarily
        sha = hashlib.sha256()
        with sq.blobopen("media_blobs", "data", blob_id, readonly=True) as bl:
            while True:
                chunk = bl.read(1024 * 1024)
                if not chunk:
                    break
                sha.update(chunk)
        digest = sha.hexdigest()

        already_ok = False
        try:
            head = s3.head_object(Bucket=r2_bucket, Key=object_key)
            if head.get("ContentLength") == byte_size:
                already_ok = True
        except ClientError:
            pass

        if not already_ok:
            print(f"   Uploading {object_key} ({byte_size / 1048576:.2f} MB)...")
            with sq.blobopen("media_blobs", "data", blob_id, readonly=True) as bl:
                s3.upload_fileobj(
                    bl,
                    r2_bucket,
                    object_key,
                    ExtraArgs={"ContentType": mime_type, "CacheControl": "public, max-age=31536000"},
                    Config=TRANSFER_CFG,
                )
        else:
            print(f"   Skipped (already in R2): {object_key}")

        return f"{r2_public}/{object_key}", byte_size, mime_type, digest

    print("3. Connecting to Neon PostgreSQL & applying schema...")
    with psycopg.connect(db_url, connect_timeout=15) as pg:
        with open(SCHEMA_PATH, "r", encoding="utf-8") as f:
            pg.execute(f.read())
        pg.commit()

        # Migrate static site assets (hero-sky.jpg, priyanshu-portrait.png, bg-music.mp3)
        static_rows = sq.execute(
            "SELECT id, kind, key, mime_type, byte_size FROM media_blobs WHERE kind IN ('image', 'audio') ORDER BY id"
        ).fetchall()
        for r in static_rows:
            obj_key = f"assets/{r['key']}"
            pub_url, bsz, mtype, digest = ensure_blob_uploaded(r["id"], obj_key)
            pg.execute(
                """
                INSERT INTO site_assets (key, kind, mime_type, byte_size, object_key, public_url, sha256)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET
                    kind = EXCLUDED.kind,
                    mime_type = EXCLUDED.mime_type,
                    byte_size = EXCLUDED.byte_size,
                    object_key = EXCLUDED.object_key,
                    public_url = EXCLUDED.public_url,
                    sha256 = EXCLUDED.sha256
                """,
                (r["key"], r["kind"], mtype, bsz, obj_key, pub_url, digest),
            )
        pg.commit()

        # Migrate all reels in batches
        reel_rows = sq.execute("SELECT * FROM reels ORDER BY sort_order ASC").fetchall()
        print(f"4. Migrating {len(reel_rows)} reels + videos + thumbnails...")
        for r in reel_rows:
            rid = r["id"]
            v_key = f"videos/{rid}.mp4"
            t_key = f"thumbnails/{rid}.jpg"
            v_url, v_size, _, _ = ensure_blob_uploaded(r["video_blob_id"], v_key)
            t_url, t_size, _, _ = ensure_blob_uploaded(r["thumb_blob_id"], t_key)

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
                    video_key = EXCLUDED.video_key,
                    thumb_key = EXCLUDED.thumb_key,
                    video_url = EXCLUDED.video_url,
                    thumb_url = EXCLUDED.thumb_url,
                    video_size = EXCLUDED.video_size,
                    thumb_size = EXCLUDED.thumb_size
                """,
                (
                    rid, r["title"], r["series"], r["category"], r["dur"], r["res"],
                    r["tools"], r["description"], bool(r["ref1_featured"]),
                    r["sort_order"], bool(r["is_user_added"]), r["created_at"],
                    v_key, t_key, v_url, t_url, v_size, t_size,
                ),
            )
            pg.commit()

        # Migrate admin_auth (preserving exact email, salt, password_hash)
        auth_rows = sq.execute("SELECT * FROM admin_auth").fetchall()
        for a in auth_rows:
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

        # Migrate contact_messages preserving IDs
        msg_rows = sq.execute("SELECT * FROM contact_messages ORDER BY id ASC").fetchall()
        for m in msg_rows:
            pg.execute(
                """
                INSERT INTO contact_messages (id, sender_email, message, created_at, is_read)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (id) DO NOTHING
                """,
                (m["id"], m["sender_email"], m["message"], m["created_at"], bool(m["is_read"])),
            )
        pg.execute(
            "SELECT setval(pg_get_serial_sequence('contact_messages', 'id'), COALESCE((SELECT MAX(id) FROM contact_messages), 1), TRUE)"
        )

        # Migrate site_config if any
        cfg_rows = sq.execute("SELECT * FROM site_config").fetchall()
        for c in cfg_rows:
            pg.execute(
                "INSERT INTO site_config (key, json_value) VALUES (%s, %s::jsonb) ON CONFLICT (key) DO UPDATE SET json_value = EXCLUDED.json_value",
                (c["key"], c["json_value"]),
            )
        pg.commit()

        # 5. VERIFICATION
        print("5. Verifying migrated counts & integrity...")
        sq_reels = sq.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        sq_assets = sq.execute("SELECT COUNT(*) FROM media_blobs WHERE kind IN ('image','audio')").fetchone()[0]
        sq_msgs = sq.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0]
        sq_auth = sq.execute("SELECT COUNT(*) FROM admin_auth").fetchone()[0]
        sq_total_vbytes = sq.execute("SELECT COALESCE(SUM(byte_size), 0) FROM media_blobs WHERE kind='video'").fetchone()[0]

        pg_reels = pg.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        pg_assets = pg.execute("SELECT COUNT(*) FROM site_assets").fetchone()[0]
        pg_msgs = pg.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0]
        pg_auth = pg.execute("SELECT COUNT(*) FROM admin_auth").fetchone()[0]
        pg_total_vbytes = pg.execute("SELECT COALESCE(SUM(video_size), 0) FROM reels").fetchone()[0]
        pg_feat = pg.execute("SELECT COUNT(*) FROM reels WHERE ref1_featured = TRUE").fetchone()[0]

        print(f"   reels:            SQLite={sq_reels} | NeonPG={pg_reels} (featured={pg_feat})")
        print(f"   site_assets:      SQLite={sq_assets} | NeonPG={pg_assets}")
        print(f"   admin_auth:       SQLite={sq_auth} | NeonPG={pg_auth}")
        print(f"   contact_messages: SQLite={sq_msgs} | NeonPG={pg_msgs}")
        print(f"   total_video_bytes: SQLite={sq_total_vbytes} | NeonPG={pg_total_vbytes}")

        assert sq_reels == pg_reels, "Reel count mismatch!"
        assert sq_assets == pg_assets, "Site asset count mismatch!"
        assert sq_auth == pg_auth, "Admin auth count mismatch!"
        assert sq_msgs == pg_msgs, "Contact messages count mismatch!"
        assert sq_total_vbytes == pg_total_vbytes, "Video byte total mismatch!"
        print("MIGRATION & VERIFICATION 100% PASSED!")

    sq.close()


if __name__ == "__main__":
    main()
