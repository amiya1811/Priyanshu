"""
Priyanshu Nishad Portfolio — Vercel Serverless Python Backend (FastAPI)
- Production: Neon PostgreSQL (DATABASE_URL) + Cloudinary Signed Direct Browser Uploads
- Local Fallback: SQLite database/portfolio.db (disabled in Vercel production)
"""

import hashlib
import hmac
import json
import os
import re
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SQLITE_DB_PATH = os.path.join(BASE_DIR, "database", "portfolio.db")
CHUNK_SIZE = 262144

app = FastAPI(title="Priyanshu Nishad Portfolio API", docs_url=None, redoc_url=None)

# CORS Configuration
_allowed_raw = os.environ.get("ALLOWED_ORIGINS", "").strip()
_allowed_origins = [o.strip() for o in _allowed_raw.split(",") if o.strip()] if _allowed_raw else ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=False if _allowed_origins == ["*"] else True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Admin-Token", "X-Mime-Type", "Range"],
)


# ==============================================================================
# ENVIRONMENT & RUNTIME HELPERS
# ==============================================================================

def get_database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip().strip('"').strip("'")
    if not url:
        return ""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if "sslmode=" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sslmode=require"
    return url


def is_postgres_mode() -> bool:
    if os.environ.get("VERCEL") == "1" and not get_database_url():
        raise HTTPException(
            status_code=503,
            detail="DATABASE_URL is missing. SQLite fallback is disabled on Vercel production.",
        )
    return bool(get_database_url())


def get_cloudinary_config() -> Optional[dict]:
    cloud_name = os.environ.get("CLOUDINARY_CLOUD_NAME", "").strip().strip('"').strip("'")
    api_key = os.environ.get("CLOUDINARY_API_KEY", "").strip().strip('"').strip("'")
    api_secret = os.environ.get("CLOUDINARY_API_SECRET", "").strip().strip('"').strip("'")
    if cloud_name and api_key and api_secret:
        return {
            "cloud_name": cloud_name,
            "api_key": api_key,
            "api_secret": api_secret,
        }
    return None


def require_cloudinary_config() -> dict:
    cfg = get_cloudinary_config()
    if not cfg:
        raise HTTPException(
            status_code=503,
            detail=(
                "Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, "
                "CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in environment variables."
            ),
        )
    return cfg


def _cloudinary_sign(params: dict, api_secret: str) -> str:
    """Compute official Cloudinary SHA-1 parameter signature."""
    pairs = [
        f"{k}={v}"
        for k, v in sorted(params.items())
        if v is not None and v != "" and k not in {"file", "api_key", "resource_type", "cloud_name"}
    ]
    payload = "&".join(pairs) + api_secret
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()


def _cloudinary_verify_upload_signature(
    public_id: str,
    version: str,
    received_signature: str,
    api_secret: str,
) -> bool:
    """Cryptographically verify that upload metadata originated from Cloudinary."""
    if not public_id or not version or not received_signature:
        return False
    expected = _cloudinary_sign({"public_id": public_id, "version": str(version)}, api_secret)
    return hmac.compare_digest(expected, str(received_signature).strip().lower())


def _cloudinary_auto_thumb_url(cloud_name: str, public_id: str) -> str:
    if not cloud_name or not public_id:
        return ""
    safe_pid = urllib.parse.quote(public_id.lstrip("/"), safe="/-_.~")
    return f"https://res.cloudinary.com/{cloud_name}/video/upload/so_1,f_jpg,q_auto/{safe_pid}.jpg"


def _cloudinary_destroy(public_id: str, resource_type: str = "video") -> bool:
    cfg = get_cloudinary_config()
    if not cfg or not public_id:
        return False
    res_type = resource_type if resource_type in {"video", "image", "raw"} else "video"
    ts = str(int(time.time()))
    sig = _cloudinary_sign({"public_id": public_id, "timestamp": ts}, cfg["api_secret"])
    body = urllib.parse.urlencode(
        {
            "public_id": public_id,
            "timestamp": ts,
            "api_key": cfg["api_key"],
            "signature": sig,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        f"https://api.cloudinary.com/v1_1/{cfg['cloud_name']}/{res_type}/destroy",
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore") or "{}")
            return data.get("result") in {"ok", "not found"}
    except Exception:
        return False


def _cloudinary_destroy_if_unreferenced(
    conn, exclude_reel_id: str, public_id: str, resource_type: str = "video"
) -> bool:
    if not public_id:
        return False
    ref_cnt = conn.execute(
        """
        SELECT COUNT(*) AS c
        FROM reels
        WHERE id <> %s AND (cloudinary_public_id = %s OR thumb_public_id = %s)
        """,
        (exclude_reel_id, public_id, public_id),
    ).fetchone()["c"]
    if ref_cnt > 0:
        return False
    return _cloudinary_destroy(public_id, resource_type=resource_type)


def _format_duration_mmss(seconds: float) -> str:
    if not seconds or seconds <= 0:
        return "00:30"
    total = int(round(seconds))
    return f"{total // 60:02d}:{total % 60:02d}"


def hash_password(password: str, salt_hex: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120000
    ).hex()


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (slug[:36] or "reel") + "-" + uuid.uuid4().hex[:6]


def _parse_byte_range(range_header: Optional[str], total_size: int) -> tuple[int, int, int]:
    """Parse HTTP Range header; returns (status_code, start, end) with 416 on invalid range."""
    if not range_header or total_size <= 0:
        return (200, 0, max(0, total_size - 1))
    m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
    if not m:
        return (200, 0, total_size - 1)
    s_str, e_str = m.groups()
    if s_str:
        start = int(s_str)
        end = int(e_str) if e_str else total_size - 1
    elif e_str:
        suffix = int(e_str)
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        return (200, 0, total_size - 1)

    if start >= total_size or start > end:
        return (416, start, end)
    end = min(end, total_size - 1)
    return (206, start, end)


# ==============================================================================
# DATABASE CONNECTIONS (NEON POSTGRESQL OR LOCAL SQLITE FALLBACK)
# ==============================================================================

def pg_connect():
    import psycopg
    from psycopg.rows import dict_row

    db_url = get_database_url()
    if not db_url:
        raise HTTPException(status_code=503, detail="DATABASE_URL is not configured.")
    try:
        return psycopg.connect(db_url, row_factory=dict_row, connect_timeout=10)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database connection error: {exc}")


def sqlite_connect(readonly: bool = True):
    if os.environ.get("VERCEL") == "1":
        raise HTTPException(
            status_code=503,
            detail="DATABASE_URL is required in Vercel production (SQLite fallback disabled).",
        )
    if not os.path.exists(SQLITE_DB_PATH):
        raise HTTPException(status_code=503, detail="Local SQLite database not found and DATABASE_URL is unset.")
    if readonly:
        uri = f"file:{urllib.parse.quote(SQLITE_DB_PATH.replace(os.sep, '/'))}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False, timeout=30.0)
    else:
        conn = sqlite3.connect(SQLITE_DB_PATH, check_same_thread=False, timeout=30.0)
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA busy_timeout=15000;")
    conn.row_factory = sqlite3.Row
    return conn


REEL_PG_SELECT_COLS = """
    id, title, series, category, dur, res, tools, description,
    ref1_featured, sort_order, is_user_added, created_at,
    video_url, thumb_url, video_size, thumb_size,
    cloudinary_public_id, thumb_public_id, resource_type, format,
    duration_sec, width, height
"""


def serialize_reel(row: dict, pg_mode: bool = False) -> dict:
    rid = row["id"]
    if pg_mode:
        video_url = (row.get("video_url") or "").strip()
        thumb_url = (row.get("thumb_url") or "").strip()
    else:
        video_url = (row.get("video_url") or "").strip() or f"/media/video/{urllib.parse.quote(rid)}"
        thumb_url = (row.get("thumb_url") or "").strip() or f"/media/thumb/{urllib.parse.quote(rid)}"

    created_val = row.get("created_at")
    created_iso = created_val.isoformat() if hasattr(created_val, "isoformat") else str(created_val or "")

    return {
        "id": rid,
        "title": row["title"],
        "series": row["series"],
        "category": row["category"],
        "dur": row["dur"],
        "res": row["res"],
        "tools": row["tools"],
        "desc": row["description"],
        "ref1Featured": bool(row["ref1_featured"]),
        "sortOrder": int(row.get("sort_order") or 0),
        "isUserAdded": bool(row["is_user_added"]),
        "hasVideo": bool(video_url),
        "videoUrl": video_url,
        "thumbUrl": thumb_url,
        "publicId": (row.get("cloudinary_public_id") or "").strip(),
        "thumbPublicId": (row.get("thumb_public_id") or "").strip(),
        "resourceType": (row.get("resource_type") or "").strip(),
        "format": (row.get("format") or "").strip(),
        "durationSec": float(row.get("duration_sec") or 0),
        "width": int(row.get("width") or 0),
        "height": int(row.get("height") or 0),
        "createdAt": created_iso,
    }


def require_admin(x_admin_token: Optional[str]) -> str:
    token = (x_admin_token or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required.")

    if is_postgres_mode():
        with pg_connect() as conn:
            row = conn.execute(
                "SELECT email FROM admin_sessions WHERE token = %s", (token,)
            ).fetchone()
            if not row:
                raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
            return row["email"]
    else:
        conn = sqlite_connect(readonly=True)
        try:
            row = conn.execute(
                "SELECT email FROM admin_sessions WHERE token = ?", (token,)
            ).fetchone()
            if not row:
                raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
            return row["email"]
        finally:
            conn.close()


# ==============================================================================
# HEALTH & PUBLIC REELS ROUTES
# ==============================================================================

@app.get("/api/health")
def health_check():
    if is_postgres_mode():
        with pg_connect() as conn:
            cnt = conn.execute("SELECT COUNT(*) AS c FROM reels").fetchone()["c"]
            assets_cnt = conn.execute("SELECT COUNT(*) AS c FROM site_assets").fetchone()["c"]
        return {
            "status": "ok",
            "database": "postgresql",
            "mediaStorage": "cloudinary" if get_cloudinary_config() else "cloudinary_unconfigured",
            "cloudinaryConfigured": bool(get_cloudinary_config()),
            "reelsCount": cnt,
            "assetsCount": assets_cnt,
        }
    conn = sqlite_connect(readonly=True)
    try:
        cnt = conn.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        return {
            "status": "ok",
            "database": "sqlite",
            "mediaStorage": "local_blob",
            "reelsCount": cnt,
        }
    finally:
        conn.close()


@app.get("/api/reels")
def get_reels():
    if is_postgres_mode():
        with pg_connect() as conn:
            rows = conn.execute(
                f"""
                SELECT {REEL_PG_SELECT_COLS}
                FROM reels
                ORDER BY is_user_added DESC, sort_order ASC, created_at DESC
                """
            ).fetchall()
            return JSONResponse(
                content={"reels": [serialize_reel(dict(r), pg_mode=True) for r in rows]},
                headers={"Cache-Control": "no-store"},
            )
    conn = sqlite_connect(readonly=True)
    try:
        rows = conn.execute(
            """
            SELECT id, title, series, category, dur, res, tools, description,
                   ref1_featured, sort_order, is_user_added, created_at
            FROM reels
            ORDER BY is_user_added DESC, sort_order ASC, created_at DESC
            """
        ).fetchall()
        return JSONResponse(
            content={"reels": [serialize_reel(dict(r), pg_mode=False) for r in rows]},
            headers={"Cache-Control": "no-store"},
        )
    finally:
        conn.close()


# ==============================================================================
# MEDIA SERVING (/media/video/<id>, /media/thumb/<id>, /media/asset/<key>)
# ==============================================================================

@app.get("/media/{group}/{ident:path}")
def serve_media(group: str, ident: str, request: Request):
    if is_postgres_mode():
        if group == "asset":
            asset_key = ident
        elif group == "thumb":
            asset_key = f"thumb:{ident}"
        elif group == "video":
            asset_key = f"video:{ident}"
        else:
            raise HTTPException(status_code=404, detail="Unknown media group")

        with pg_connect() as conn:
            row = conn.execute(
                """
                SELECT key, kind, mime_type, byte_size, sha256, public_url, (data IS NOT NULL) AS has_data
                FROM site_assets
                WHERE key = %s
                """,
                (asset_key,),
            ).fetchone()

            if not row:
                if group == "video":
                    r_row = conn.execute("SELECT video_url FROM reels WHERE id = %s", (ident,)).fetchone()
                    ext_url = (r_row["video_url"] or "").strip() if r_row else ""
                    if ext_url.startswith(("http://", "https://")):
                        return RedirectResponse(url=ext_url, status_code=307, headers={"Cache-Control": "public, max-age=300"})
                    raise HTTPException(status_code=404, detail="Video not uploaded yet")
                if group == "thumb":
                    r_row = conn.execute("SELECT thumb_url FROM reels WHERE id = %s", (ident,)).fetchone()
                    ext_url = (r_row["thumb_url"] or "").strip() if r_row else ""
                    if ext_url.startswith(("http://", "https://")):
                        return RedirectResponse(url=ext_url, status_code=307, headers={"Cache-Control": "public, max-age=300"})
                raise HTTPException(status_code=404, detail="Media not found")

            if not row["has_data"]:
                ext_url = (row["public_url"] or "").strip()
                if ext_url.startswith(("http://", "https://")):
                    return RedirectResponse(url=ext_url, status_code=307, headers={"Cache-Control": "public, max-age=300"})
                raise HTTPException(status_code=404, detail="Media binary unavailable")

            etag = f'"{row["sha256"]}"' if row.get("sha256") else None
            cache_ctrl = "public, max-age=3600" if group == "asset" else "public, max-age=300"
            if etag and request.headers.get("if-none-match", "").strip() == etag:
                return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_ctrl})

            total_size = int(row["byte_size"] or 0)
            mime_type = row["mime_type"] or "application/octet-stream"
            status, start, end = _parse_byte_range(request.headers.get("range"), total_size)

            if status == 416:
                return JSONResponse(
                    status_code=416,
                    content={"error": "Range Not Satisfiable"},
                    headers={"Content-Range": f"bytes */{total_size}"},
                )

            req_len = max(0, end - start + 1) if total_size > 0 else 0
            if total_size == 0:
                slice_bytes = b""
            elif status == 206:
                d_row = conn.execute(
                    "SELECT substr(data, %s, %s) AS chunk FROM site_assets WHERE key = %s",
                    (start + 1, req_len, asset_key),
                ).fetchone()
                slice_bytes = bytes(d_row["chunk"] or b"") if d_row else b""
            else:
                d_row = conn.execute(
                    "SELECT data AS chunk FROM site_assets WHERE key = %s",
                    (asset_key,),
                ).fetchone()
                slice_bytes = bytes(d_row["chunk"] or b"") if d_row else b""

            headers = {
                "Accept-Ranges": "bytes",
                "Content-Length": str(len(slice_bytes)),
                "Cache-Control": cache_ctrl,
            }
            if etag:
                headers["ETag"] = etag
            if status == 206:
                headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"

            return Response(content=slice_bytes, status_code=status, media_type=mime_type, headers=headers)

    # Local SQLite fallback with HTTP 206 byte-range streaming
    if group == "video":
        blob_key = f"video:{ident}"
    elif group == "thumb":
        blob_key = f"thumb:{ident}"
    elif group == "asset":
        blob_key = ident
    else:
        raise HTTPException(status_code=404, detail="Unknown media group")

    conn = sqlite_connect(readonly=True)
    row = conn.execute(
        "SELECT id, mime_type, byte_size FROM media_blobs WHERE key = ?", (blob_key,)
    ).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Media not found")

    rowid = row["id"]
    mime_type = row["mime_type"]
    total_size = row["byte_size"]
    range_header = request.headers.get("range")

    start = 0
    end = total_size - 1
    status = 200

    if range_header and total_size > 0:
        m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
        if m:
            s_str, e_str = m.groups()
            if s_str:
                start = int(s_str)
                end = int(e_str) if e_str else total_size - 1
            elif e_str:
                suffix = int(e_str)
                start = max(0, total_size - suffix)
                end = total_size - 1
            if start >= total_size or start > end:
                conn.close()
                return JSONResponse(status_code=416, content={"error": "Range Not Satisfiable"}, headers={"Content-Range": f"bytes */{total_size}"})
            end = min(end, total_size - 1)
            status = 206

    length = max(0, end - start + 1)
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(length),
        "Cache-Control": "public, max-age=60" if group != "asset" else "public, max-age=3600",
    }
    if status == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"

    def iter_blob():
        try:
            with conn.blobopen("media_blobs", "data", rowid, readonly=True) as blob:
                blob.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = blob.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    yield chunk
                    remaining -= len(chunk)
        finally:
            conn.close()

    return StreamingResponse(iter_blob(), status_code=status, media_type=mime_type, headers=headers)


# ==============================================================================
# CONTACT FORM
# ==============================================================================

@app.post("/api/contact", status_code=201)
async def submit_contact(request: Request):
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON payload.")

    sender_email = str(payload.get("email", "")).strip()
    message = str(payload.get("message", "")).strip()

    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", sender_email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if len(message) < 3:
        raise HTTPException(status_code=400, detail="Please write a brief message.")

    now_iso = datetime.now(timezone.utc).isoformat()
    if is_postgres_mode():
        with pg_connect() as conn:
            row = conn.execute(
                """
                INSERT INTO contact_messages (sender_email, message, created_at, is_read)
                VALUES (%s, %s, %s, FALSE) RETURNING id
                """,
                (sender_email, message, now_iso),
            ).fetchone()
            conn.commit()
            return {"id": row["id"], "saved": True, "createdAt": now_iso}

    conn = sqlite_connect(readonly=False)
    try:
        cur = conn.execute(
            "INSERT INTO contact_messages (sender_email, message, created_at, is_read) VALUES (?, ?, ?, 0)",
            (sender_email, message, now_iso),
        )
        conn.commit()
        return {"id": cur.lastrowid, "saved": True, "createdAt": now_iso}
    finally:
        conn.close()


# ==============================================================================
# ADMIN AUTHENTICATION & INBOX
# ==============================================================================

@app.post("/api/admin/login")
async def admin_login(request: Request):
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    email = str(payload.get("email", "")).strip().lower()
    password = str(payload.get("password", ""))

    if is_postgres_mode():
        with pg_connect() as conn:
            auth = conn.execute("SELECT email, salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
            if not auth or email != auth["email"].strip().lower():
                raise HTTPException(status_code=401, detail="Incorrect email or PIN/password.")
            if not hmac.compare_digest(hash_password(password, auth["salt"]), auth["password_hash"]):
                raise HTTPException(status_code=401, detail="Incorrect email or PIN/password.")
            token = uuid.uuid4().hex + os.urandom(16).hex()
            conn.execute(
                "INSERT INTO admin_sessions (token, email, created_at) VALUES (%s, %s, %s)",
                (token, auth["email"], datetime.now(timezone.utc).isoformat()),
            )
            conn.commit()
            return {"token": token, "email": auth["email"]}

    conn = sqlite_connect(readonly=False)
    try:
        auth = conn.execute("SELECT email, salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
        if not auth or email != auth["email"].strip().lower():
            raise HTTPException(status_code=401, detail="Incorrect email or PIN/password.")
        if not hmac.compare_digest(hash_password(password, auth["salt"]), auth["password_hash"]):
            raise HTTPException(status_code=401, detail="Incorrect email or PIN/password.")
        token = uuid.uuid4().hex + os.urandom(16).hex()
        conn.execute(
            "INSERT INTO admin_sessions (token, email, created_at) VALUES (?, ?, ?)",
            (token, auth["email"], datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
        return {"token": token, "email": auth["email"]}
    finally:
        conn.close()


@app.get("/api/admin/verify")
def admin_verify(x_admin_token: Optional[str] = Header(default=None)):
    email = require_admin(x_admin_token)
    return {"authenticated": True, "email": email}


@app.post("/api/admin/logout")
def admin_logout(x_admin_token: Optional[str] = Header(default=None)):
    token = (x_admin_token or "").strip()
    if token:
        if is_postgres_mode():
            with pg_connect() as conn:
                conn.execute("DELETE FROM admin_sessions WHERE token = %s", (token,))
                conn.commit()
        else:
            conn = sqlite_connect(readonly=False)
            try:
                conn.execute("DELETE FROM admin_sessions WHERE token = ?", (token,))
                conn.commit()
            finally:
                conn.close()
    return {"loggedOut": True}


@app.post("/api/admin/change-password")
async def change_password(request: Request, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    current_pw = str(payload.get("currentPassword", ""))
    new_pw = str(payload.get("newPassword", ""))
    if len(new_pw) < 4:
        raise HTTPException(status_code=400, detail="New password/PIN must be at least 4 characters.")

    new_salt = os.urandom(16).hex()
    new_hash = hash_password(new_pw, new_salt)
    now_iso = datetime.now(timezone.utc).isoformat()

    if is_postgres_mode():
        with pg_connect() as conn:
            auth = conn.execute("SELECT salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
            if not auth or not hmac.compare_digest(hash_password(current_pw, auth["salt"]), auth["password_hash"]):
                raise HTTPException(status_code=401, detail="Current PIN/password is incorrect.")
            conn.execute(
                "UPDATE admin_auth SET salt = %s, password_hash = %s, updated_at = %s WHERE id = 1",
                (new_salt, new_hash, now_iso),
            )
            conn.commit()
            return {"updated": True}

    conn = sqlite_connect(readonly=False)
    try:
        auth = conn.execute("SELECT salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
        if not auth or not hmac.compare_digest(hash_password(current_pw, auth["salt"]), auth["password_hash"]):
            raise HTTPException(status_code=401, detail="Current PIN/password is incorrect.")
        conn.execute(
            "UPDATE admin_auth SET salt = ?, password_hash = ?, updated_at = ? WHERE id = 1",
            (new_salt, new_hash, now_iso),
        )
        conn.commit()
        return {"updated": True}
    finally:
        conn.close()


@app.get("/api/admin/messages")
def get_messages(x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    if is_postgres_mode():
        with pg_connect() as conn:
            rows = conn.execute(
                "SELECT id, sender_email, message, created_at, is_read FROM contact_messages ORDER BY id DESC"
            ).fetchall()
            return {
                "messages": [
                    {
                        "id": r["id"],
                        "email": r["sender_email"],
                        "message": r["message"],
                        "createdAt": r["created_at"].isoformat() if hasattr(r["created_at"], "isoformat") else str(r["created_at"]),
                        "isRead": bool(r["is_read"]),
                    }
                    for r in rows
                ]
            }

    conn = sqlite_connect(readonly=True)
    try:
        rows = conn.execute(
            "SELECT id, sender_email, message, created_at, is_read FROM contact_messages ORDER BY id DESC"
        ).fetchall()
        return {
            "messages": [
                {
                    "id": r["id"],
                    "email": r["sender_email"],
                    "message": r["message"],
                    "createdAt": r["created_at"],
                    "isRead": bool(r["is_read"]),
                }
                for r in rows
            ]
        }
    finally:
        conn.close()


@app.delete("/api/admin/messages/{msg_id}")
def delete_message(msg_id: int, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    if is_postgres_mode():
        with pg_connect() as conn:
            conn.execute("DELETE FROM contact_messages WHERE id = %s", (msg_id,))
            conn.commit()
            return {"deleted": msg_id}
    conn = sqlite_connect(readonly=False)
    try:
        conn.execute("DELETE FROM contact_messages WHERE id = ?", (msg_id,))
        conn.commit()
        return {"deleted": msg_id}
    finally:
        conn.close()


# ==============================================================================
# MEDIA UPLOAD (SIGNED DIRECT CLOUDINARY UPLOAD FOR PROD, BLOB FOR LOCAL SQLITE)
# ==============================================================================

async def _issue_upload_signature(request: Request, x_admin_token: Optional[str]):
    require_admin(x_admin_token)
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    kind = str(payload.get("kind", "video")).strip().lower()
    if kind not in {"video", "thumbnail"}:
        raise HTTPException(status_code=400, detail="Invalid upload kind. Must be 'video' or 'thumbnail'.")

    if not is_postgres_mode():
        return {"mode": "local_blob", "kind": kind}

    cfg = require_cloudinary_config()
    resource_type = "video" if kind == "video" else "image"
    folder = "priyanshu-portfolio/videos" if kind == "video" else "priyanshu-portfolio/thumbnails"
    timestamp = int(time.time())
    signed_params = {
        "folder": folder,
        "timestamp": str(timestamp),
    }
    signature = _cloudinary_sign(signed_params, cfg["api_secret"])

    return {
        "mode": "cloudinary",
        "kind": kind,
        "cloudName": cfg["cloud_name"],
        "apiKey": cfg["api_key"],
        "timestamp": timestamp,
        "folder": folder,
        "resourceType": resource_type,
        "uploadUrl": f"https://api.cloudinary.com/v1_1/{cfg['cloud_name']}/{resource_type}/upload",
        "signature": signature,
    }


@app.post("/api/cloudinary/signature")
async def cloudinary_signature(request: Request, x_admin_token: Optional[str] = Header(default=None)):
    return await _issue_upload_signature(request, x_admin_token)


@app.post("/api/admin/presign-upload")
async def presign_upload(request: Request, x_admin_token: Optional[str] = Header(default=None)):
    return await _issue_upload_signature(request, x_admin_token)


@app.post("/api/upload-blob", status_code=201)
async def upload_blob(
    request: Request,
    kind: str = Query(default="video"),
    x_admin_token: Optional[str] = Header(default=None),
    x_mime_type: Optional[str] = Header(default=None),
):
    require_admin(x_admin_token)
    if is_postgres_mode():
        raise HTTPException(
            status_code=400,
            detail="Binary media uploads through serverless functions are disabled in production. Upload directly to Cloudinary via /api/cloudinary/signature.",
        )
    if kind not in {"video", "thumbnail"}:
        raise HTTPException(status_code=400, detail="Invalid blob kind.")

    raw = await request.body()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty upload payload.")

    mime_type = x_mime_type or ("video/mp4" if kind == "video" else "image/jpeg")
    temp_key = f"pending:{kind}:{uuid.uuid4().hex}"

    conn = sqlite_connect(readonly=False)
    try:
        cur = conn.execute(
            "INSERT INTO media_blobs (kind, key, mime_type, byte_size, data) VALUES (?, ?, ?, ?, ?)",
            (kind, temp_key, mime_type, len(raw), sqlite3.Binary(raw)),
        )
        conn.commit()
        return {"blobId": cur.lastrowid, "byteSize": len(raw)}
    finally:
        conn.close()


# ==============================================================================
# REEL CRUD (NEON POSTGRESQL + CLOUDINARY METADATA OR LOCAL SQLITE)
# ==============================================================================

def _validate_cloudinary_media(
    cfg: dict,
    *,
    secure_url: str,
    public_id: str,
    version: str,
    signature: str,
    resource_type: str,
    expected_resource_type: str,
    label: str,
) -> tuple[str, str, str]:
    url = (secure_url or "").strip()
    pid = (public_id or "").strip()
    ver = str(version or "").strip()
    sig = (signature or "").strip()
    rtype = (resource_type or "").strip().lower()

    allowed_prefix = f"https://res.cloudinary.com/{cfg['cloud_name']}/"
    if not url.startswith(allowed_prefix):
        raise HTTPException(status_code=400, detail=f"Invalid Cloudinary {label} secure URL.")
    if not pid:
        raise HTTPException(status_code=400, detail=f"Missing Cloudinary {label} public_id.")
    if rtype != expected_resource_type:
        raise HTTPException(status_code=400, detail=f"Invalid Cloudinary {label} resource type.")
    if not _cloudinary_verify_upload_signature(pid, ver, sig, cfg["api_secret"]):
        raise HTTPException(status_code=400, detail=f"Cloudinary {label} upload signature verification failed.")
    return (url, pid, rtype)


@app.post("/api/reels", status_code=201)
async def create_reel(request: Request, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    title = str(payload.get("title", "")).strip()
    series = str(payload.get("series", "Personal Project")).strip() or "Personal Project"
    category = str(payload.get("category", "Reels & Shorts")).strip() or "Reels & Shorts"
    dur = str(payload.get("dur", "")).strip()
    res = str(payload.get("res", "")).strip()
    tools = str(payload.get("tools", "Premiere Pro · After Effects")).strip() or "Premiere Pro"
    desc = str(payload.get("desc", "")).strip() or f"{title} — custom portfolio edit by Priyanshu Nishad."
    ref1_featured = bool(payload.get("ref1Featured", True))

    if not title:
        raise HTTPException(status_code=400, detail="Missing title.")

    reel_id = slugify(title)
    now_iso = datetime.now(timezone.utc).isoformat()

    if is_postgres_mode():
        cfg = require_cloudinary_config()
        v_url_in = str(payload.get("videoSecureUrl") or payload.get("videoUrl") or "").strip()
        v_pid_in = str(payload.get("videoPublicId") or payload.get("videoKey") or "").strip()
        v_ver_in = str(payload.get("videoVersion") or "").strip()
        v_sig_in = str(payload.get("videoSignature") or "").strip()
        v_rtype_in = str(payload.get("videoResourceType") or "video").strip()
        v_format = str(payload.get("videoFormat") or "mp4").strip().lower()
        duration_sec = float(payload.get("videoDuration") or 0)
        width = int(payload.get("videoWidth") or 0)
        height = int(payload.get("videoHeight") or 0)
        video_size = int(payload.get("videoBytes") or payload.get("videoSize") or 0)

        video_url, video_pid, resource_type = _validate_cloudinary_media(
            cfg,
            secure_url=v_url_in,
            public_id=v_pid_in,
            version=v_ver_in,
            signature=v_sig_in,
            resource_type=v_rtype_in,
            expected_resource_type="video",
            label="video",
        )

        t_url_in = str(payload.get("thumbSecureUrl") or payload.get("thumbUrl") or "").strip()
        t_pid_in = str(payload.get("thumbPublicId") or payload.get("thumbKey") or "").strip()
        t_ver_in = str(payload.get("thumbVersion") or "").strip()
        t_sig_in = str(payload.get("thumbSignature") or "").strip()
        thumb_size = int(payload.get("thumbBytes") or payload.get("thumbSize") or 0)

        if t_pid_in and t_url_in:
            thumb_url, thumb_pid, _ = _validate_cloudinary_media(
                cfg,
                secure_url=t_url_in,
                public_id=t_pid_in,
                version=t_ver_in,
                signature=t_sig_in,
                resource_type=str(payload.get("thumbResourceType") or "image"),
                expected_resource_type="image",
                label="thumbnail",
            )
        else:
            thumb_pid = ""
            thumb_url = _cloudinary_auto_thumb_url(cfg["cloud_name"], video_pid)

        final_dur = dur or _format_duration_mmss(duration_sec)
        final_res = res or (f"{width}×{height}" if width and height else "1080×1920")

        with pg_connect() as conn:
            if payload.get("sortOrder") is not None and str(payload.get("sortOrder")).strip() != "":
                sort_order = int(payload["sortOrder"])
            else:
                min_row = conn.execute(
                    "SELECT COALESCE(MIN(sort_order), 0) AS m FROM reels WHERE is_user_added = TRUE"
                ).fetchone()
                sort_order = int(min_row["m"]) - 1 if min_row else -1

            row = conn.execute(
                f"""
                INSERT INTO reels (
                    id, title, series, category, dur, res, tools, description,
                    ref1_featured, sort_order, is_user_added, created_at,
                    video_key, thumb_key, video_url, thumb_url, video_size, thumb_size,
                    cloudinary_public_id, thumb_public_id, resource_type, format,
                    duration_sec, width, height
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, TRUE, %s,
                    %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s
                )
                RETURNING {REEL_PG_SELECT_COLS}
                """,
                (
                    reel_id, title, series, category, final_dur, final_res, tools, desc,
                    ref1_featured, sort_order, now_iso,
                    video_pid, thumb_pid, video_url, thumb_url, video_size, thumb_size,
                    video_pid, thumb_pid, resource_type, v_format,
                    duration_sec, width, height,
                ),
            ).fetchone()
            conn.commit()
            return {"reel": serialize_reel(dict(row), pg_mode=True)}

    dur = dur or "00:30"
    res = res or "1080×1920"
    video_blob_id = int(payload.get("videoBlobId") or 0)
    thumb_blob_id = int(payload.get("thumbBlobId") or 0)
    if video_blob_id <= 0 or thumb_blob_id <= 0:
        raise HTTPException(status_code=400, detail="Missing videoBlobId or thumbBlobId.")

    conn = sqlite_connect(readonly=False)
    try:
        sort_order = int(payload["sortOrder"]) if payload.get("sortOrder") is not None and str(payload.get("sortOrder")).strip() != "" else -1
        conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"video:{reel_id}", video_blob_id))
        conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"thumb:{reel_id}", thumb_blob_id))
        conn.execute(
            """
            INSERT INTO reels (
                id, title, series, category, dur, res, tools, description,
                ref1_featured, sort_order, is_user_added, created_at, video_blob_id, thumb_blob_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            """,
            (
                reel_id, title, series, category, dur, res, tools, desc,
                1 if ref1_featured else 0, sort_order, now_iso, video_blob_id, thumb_blob_id,
            ),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT id, title, series, category, dur, res, tools, description,
                   ref1_featured, sort_order, is_user_added, created_at
            FROM reels WHERE id = ?
            """,
            (reel_id,),
        ).fetchone()
        return {"reel": serialize_reel(dict(row), pg_mode=False)}
    finally:
        conn.close()


@app.put("/api/reels/{reel_id}")
async def update_reel(reel_id: str, request: Request, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    if is_postgres_mode():
        with pg_connect() as conn:
            existing = conn.execute("SELECT * FROM reels WHERE id = %s", (reel_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Reel not found.")

            title = str(payload.get("title", existing["title"])).strip() or existing["title"]
            series = str(payload.get("series", existing["series"])).strip() or existing["series"]
            category = str(payload.get("category", existing["category"])).strip() or existing["category"]
            tools = str(payload.get("tools", existing["tools"])).strip() or existing["tools"]
            desc = str(payload.get("desc", existing["description"])).strip() or existing["description"]
            dur = str(payload.get("dur", existing["dur"])).strip() or existing["dur"]
            res = str(payload.get("res", existing["res"])).strip() or existing["res"]
            ref1_featured = bool(payload.get("ref1Featured", existing["ref1_featured"]))
            sort_order = (
                int(payload["sortOrder"])
                if payload.get("sortOrder") is not None and str(payload.get("sortOrder")).strip() != ""
                else int(existing.get("sort_order") or 0)
            )

            final_v_key = existing["video_key"]
            final_v_url = existing["video_url"]
            final_v_pid = existing.get("cloudinary_public_id") or ""
            final_rtype = existing.get("resource_type") or ""
            final_fmt = existing.get("format") or ""
            final_dsec = float(existing.get("duration_sec") or 0)
            final_w = int(existing.get("width") or 0)
            final_h = int(existing.get("height") or 0)
            new_v_size = int(existing["video_size"] or 0)

            final_t_key = existing["thumb_key"]
            final_t_url = existing["thumb_url"]
            final_t_pid = existing.get("thumb_public_id") or ""
            new_t_size = int(existing["thumb_size"] or 0)

            old_video_pid_to_cleanup = ""
            old_thumb_pid_to_cleanup = ""

            v_url_in = str(payload.get("videoSecureUrl") or payload.get("videoUrl") or "").strip()
            v_pid_in = str(payload.get("videoPublicId") or "").strip()
            if v_pid_in and v_url_in:
                cfg = require_cloudinary_config()
                v_url_ok, v_pid_ok, v_rtype_ok = _validate_cloudinary_media(
                    cfg,
                    secure_url=v_url_in,
                    public_id=v_pid_in,
                    version=str(payload.get("videoVersion") or ""),
                    signature=str(payload.get("videoSignature") or ""),
                    resource_type=str(payload.get("videoResourceType") or "video"),
                    expected_resource_type="video",
                    label="video",
                )
                if final_v_pid and final_v_pid != v_pid_ok:
                    old_video_pid_to_cleanup = final_v_pid
                final_v_url = v_url_ok
                final_v_pid = v_pid_ok
                final_v_key = v_pid_ok
                final_rtype = v_rtype_ok
                final_fmt = str(payload.get("videoFormat") or final_fmt or "mp4").strip().lower()
                final_dsec = float(payload.get("videoDuration") or final_dsec or 0)
                final_w = int(payload.get("videoWidth") or final_w or 0)
                final_h = int(payload.get("videoHeight") or final_h or 0)
                new_v_size = int(payload.get("videoBytes") or payload.get("videoSize") or new_v_size or 0)
                if not payload.get("dur") and final_dsec > 0:
                    dur = _format_duration_mmss(final_dsec)
                if not payload.get("res") and final_w and final_h:
                    res = f"{final_w}×{final_h}"

                # Refresh auto thumbnail if no custom thumbnail is being kept or uploaded
                if not final_t_pid and not str(payload.get("thumbPublicId") or "").strip():
                    final_t_url = _cloudinary_auto_thumb_url(cfg["cloud_name"], v_pid_ok)

            t_url_in = str(payload.get("thumbSecureUrl") or payload.get("thumbUrl") or "").strip()
            t_pid_in = str(payload.get("thumbPublicId") or "").strip()
            if t_pid_in and t_url_in:
                cfg = require_cloudinary_config()
                t_url_ok, t_pid_ok, _ = _validate_cloudinary_media(
                    cfg,
                    secure_url=t_url_in,
                    public_id=t_pid_in,
                    version=str(payload.get("thumbVersion") or ""),
                    signature=str(payload.get("thumbSignature") or ""),
                    resource_type=str(payload.get("thumbResourceType") or "image"),
                    expected_resource_type="image",
                    label="thumbnail",
                )
                if final_t_pid and final_t_pid != t_pid_ok:
                    old_thumb_pid_to_cleanup = final_t_pid
                final_t_url = t_url_ok
                final_t_pid = t_pid_ok
                final_t_key = t_pid_ok
                new_t_size = int(payload.get("thumbBytes") or payload.get("thumbSize") or new_t_size or 0)

            row = conn.execute(
                f"""
                UPDATE reels
                SET title = %s, series = %s, category = %s, dur = %s, res = %s, tools = %s,
                    description = %s, ref1_featured = %s, sort_order = %s,
                    video_key = %s, video_url = %s, video_size = %s,
                    thumb_key = %s, thumb_url = %s, thumb_size = %s,
                    cloudinary_public_id = %s, thumb_public_id = %s,
                    resource_type = %s, format = %s, duration_sec = %s, width = %s, height = %s
                WHERE id = %s
                RETURNING {REEL_PG_SELECT_COLS}
                """,
                (
                    title, series, category, dur, res, tools,
                    desc, ref1_featured, sort_order,
                    final_v_key, final_v_url, new_v_size,
                    final_t_key, final_t_url, new_t_size,
                    final_v_pid, final_t_pid,
                    final_rtype, final_fmt, final_dsec, final_w, final_h,
                    reel_id,
                ),
            ).fetchone()
            conn.commit()

            # Cleanup replaced Cloudinary assets only AFTER PostgreSQL commits cleanly and only if unreferenced
            if old_video_pid_to_cleanup:
                _cloudinary_destroy_if_unreferenced(conn, reel_id, old_video_pid_to_cleanup, resource_type="video")
            if old_thumb_pid_to_cleanup:
                _cloudinary_destroy_if_unreferenced(conn, reel_id, old_thumb_pid_to_cleanup, resource_type="image")

            return {"reel": serialize_reel(dict(row), pg_mode=True)}

    conn = sqlite_connect(readonly=False)
    try:
        existing = conn.execute("SELECT * FROM reels WHERE id = ?", (reel_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Reel not found.")

        title = str(payload.get("title", existing["title"])).strip() or existing["title"]
        series = str(payload.get("series", existing["series"])).strip() or existing["series"]
        category = str(payload.get("category", existing["category"])).strip() or existing["category"]
        tools = str(payload.get("tools", existing["tools"])).strip() or existing["tools"]
        desc = str(payload.get("desc", existing["description"])).strip() or existing["description"]
        dur = str(payload.get("dur", existing["dur"])).strip() or existing["dur"]
        res = str(payload.get("res", existing["res"])).strip() or existing["res"]
        ref1_featured = 1 if payload.get("ref1Featured", bool(existing["ref1_featured"])) else 0
        sort_order = (
            int(payload["sortOrder"])
            if payload.get("sortOrder") is not None and str(payload.get("sortOrder")).strip() != ""
            else int(existing["sort_order"] or 0)
        )

        old_v_id, old_t_id = existing["video_blob_id"], existing["thumb_blob_id"]
        new_v_id = int(payload.get("videoBlobId") or 0)
        new_t_id = int(payload.get("thumbBlobId") or 0)
        final_v_id, final_t_id = old_v_id, old_t_id
        blobs_to_delete = []

        if new_v_id > 0 and new_v_id != old_v_id:
            conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"replaced:v:{uuid.uuid4().hex}", old_v_id))
            conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"video:{reel_id}", new_v_id))
            final_v_id = new_v_id
            blobs_to_delete.append(old_v_id)

        if new_t_id > 0 and new_t_id != old_t_id:
            conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"replaced:t:{uuid.uuid4().hex}", old_t_id))
            conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"thumb:{reel_id}", new_t_id))
            final_t_id = new_t_id
            blobs_to_delete.append(old_t_id)

        conn.execute(
            """
            UPDATE reels
            SET title = ?, series = ?, category = ?, dur = ?, res = ?, tools = ?,
                description = ?, ref1_featured = ?, sort_order = ?, video_blob_id = ?, thumb_blob_id = ?
            WHERE id = ?
            """,
            (title, series, category, dur, res, tools, desc, ref1_featured, sort_order, final_v_id, final_t_id, reel_id),
        )
        for bid in blobs_to_delete:
            conn.execute("DELETE FROM media_blobs WHERE id = ?", (bid,))
        conn.commit()

        row = conn.execute(
            """
            SELECT id, title, series, category, dur, res, tools, description,
                   ref1_featured, sort_order, is_user_added, created_at
            FROM reels WHERE id = ?
            """,
            (reel_id,),
        ).fetchone()
        return {"reel": serialize_reel(dict(row), pg_mode=False)}
    finally:
        conn.close()


@app.delete("/api/reels/{reel_id}")
def delete_reel(reel_id: str, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    if is_postgres_mode():
        with pg_connect() as conn:
            total = conn.execute("SELECT COUNT(*) AS c FROM reels").fetchone()["c"]
            if total <= 1:
                raise HTTPException(status_code=400, detail="At least one reel must remain in the portfolio.")
            row = conn.execute(
                "SELECT video_key, thumb_key, cloudinary_public_id, thumb_public_id, resource_type FROM reels WHERE id = %s",
                (reel_id,),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Reel not found.")

            v_pid = (row.get("cloudinary_public_id") or "").strip()
            t_pid = (row.get("thumb_public_id") or "").strip()
            v_rtype = (row.get("resource_type") or "video").strip() or "video"

            conn.execute("DELETE FROM reels WHERE id = %s", (reel_id,))
            keys_to_drop = [k for k in (row["video_key"], row["thumb_key"]) if k]
            if keys_to_drop:
                conn.execute("DELETE FROM site_assets WHERE key = ANY(%s)", (keys_to_drop,))
            conn.commit()

            if v_pid:
                _cloudinary_destroy_if_unreferenced(conn, reel_id, v_pid, resource_type=v_rtype)
            if t_pid:
                _cloudinary_destroy_if_unreferenced(conn, reel_id, t_pid, resource_type="image")

            return {"deleted": reel_id}

    conn = sqlite_connect(readonly=False)
    try:
        total = conn.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        if total <= 1:
            raise HTTPException(status_code=400, detail="At least one reel must remain in the portfolio.")
        row = conn.execute("SELECT video_blob_id, thumb_blob_id FROM reels WHERE id = ?", (reel_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Reel not found.")
        conn.execute("DELETE FROM reels WHERE id = ?", (reel_id,))
        conn.execute("DELETE FROM media_blobs WHERE id IN (?, ?)", (row["video_blob_id"], row["thumb_blob_id"]))
        conn.commit()
        return {"deleted": reel_id}
    finally:
        conn.close()


# Root HTML & static assets (served via Vercel Edge CDN when framework=null,
# and also handled directly if Vercel routes / or static paths to FastAPI)


def _serve_index_html():
    index_path = os.path.join(BASE_DIR, "index.html")
    if not os.path.isfile(index_path):
        raise HTTPException(status_code=404, detail="index.html not found")
    return FileResponse(index_path, media_type="text/html")


@app.get("/", include_in_schema=False)
def serve_root():
    return _serve_index_html()


@app.get("/index.html", include_in_schema=False)
def serve_index_alias():
    return _serve_index_html()


for _sub in ("css", "js"):
    _sub_path = os.path.join(BASE_DIR, _sub)
    if os.path.isdir(_sub_path):
        app.mount(f"/{_sub}", StaticFiles(directory=_sub_path), name=_sub)

