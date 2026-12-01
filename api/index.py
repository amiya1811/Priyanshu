"""
Priyanshu Nishad Portfolio — Vercel Serverless Python Backend (FastAPI)
- Production: Neon PostgreSQL (DATABASE_URL) with BYTEA storage for non-video assets & small direct uploads
- Local Fallback: SQLite database/portfolio.db (when DATABASE_URL is unset)
"""

import hashlib
import hmac
import os
import re
import sqlite3
import urllib.parse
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
MAX_PG_BLOB_BYTES = 4 * 1024 * 1024  # Safe cap under Vercel's 4.5 MB serverless request/response limit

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
    return bool(get_database_url())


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
    try:
        return psycopg.connect(db_url, row_factory=dict_row, connect_timeout=10)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database connection error: {exc}")


def sqlite_connect(readonly: bool = True):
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


def serialize_reel(row: dict, pg_mode: bool = False) -> dict:
    rid = row["id"]
    if pg_mode:
        video_url = (row.get("video_url") or "").strip()
        thumb_url = (row.get("thumb_url") or "").strip()
    else:
        video_url = (row.get("video_url") or "").strip() or f"/media/video/{urllib.parse.quote(rid)}"
        thumb_url = (row.get("thumb_url") or "").strip() or f"/media/thumb/{urllib.parse.quote(rid)}"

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
        "isUserAdded": bool(row["is_user_added"]),
        "hasVideo": bool(video_url),
        "videoUrl": video_url,
        "thumbUrl": thumb_url,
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
            "mediaStorage": "postgres_bytea",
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
                """
                SELECT id, title, series, category, dur, res, tools, description,
                       ref1_featured, sort_order, is_user_added, video_url, thumb_url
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
                   ref1_featured, sort_order, is_user_added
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
# MEDIA UPLOAD (NEON POSTGRESQL BYTEA FOR PRODUCTION, BLOB FOR LOCAL SQLITE)
# Note: Vercel Serverless Functions limit request bodies to 4.5 MB.
# ==============================================================================

@app.post("/api/admin/presign-upload")
async def presign_upload(request: Request, x_admin_token: Optional[str] = Header(default=None)):
    require_admin(x_admin_token)
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON.")

    kind = str(payload.get("kind", "video"))
    if kind not in {"video", "thumbnail"}:
        raise HTTPException(status_code=400, detail="Invalid upload kind.")

    if is_postgres_mode():
        return {"mode": "direct_blob", "maxUploadBytes": MAX_PG_BLOB_BYTES}
    return {"mode": "local_blob"}


@app.post("/api/upload-blob", status_code=201)
async def upload_blob(
    request: Request,
    kind: str = Query(default="video"),
    x_admin_token: Optional[str] = Header(default=None),
    x_mime_type: Optional[str] = Header(default=None),
):
    require_admin(x_admin_token)
    if kind not in {"video", "thumbnail"}:
        raise HTTPException(status_code=400, detail="Invalid blob kind.")

    raw = await request.body()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty upload payload.")

    mime_type = x_mime_type or ("video/mp4" if kind == "video" else "image/jpeg")
    temp_key = f"pending:{kind}:{uuid.uuid4().hex}"

    if is_postgres_mode():
        if len(raw) > MAX_PG_BLOB_BYTES:
            raise HTTPException(
                status_code=413,
                detail="File exceeds Vercel's 4 MB direct-to-PostgreSQL serverless upload limit.",
            )
        digest = hashlib.sha256(raw).hexdigest()
        with pg_connect() as conn:
            conn.execute(
                """
                INSERT INTO site_assets (key, kind, mime_type, byte_size, object_key, public_url, sha256, data)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (temp_key, kind, mime_type, len(raw), "", "", digest, raw),
            )
            conn.commit()
        return {"assetKey": temp_key, "byteSize": len(raw)}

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
# REEL CRUD (NEON POSTGRESQL OR LOCAL SQLITE)
# ==============================================================================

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
    dur = str(payload.get("dur", "00:30")).strip() or "00:30"
    res = str(payload.get("res", "1080×1920")).strip() or "1080×1920"
    tools = str(payload.get("tools", "Premiere Pro · After Effects")).strip() or "Premiere Pro"
    desc = str(payload.get("desc", "")).strip() or f"{title} — custom portfolio edit by Priyanshu Nishad."
    ref1_featured = bool(payload.get("ref1Featured", True))

    if not title:
        raise HTTPException(status_code=400, detail="Missing title.")

    reel_id = slugify(title)
    now_iso = datetime.now(timezone.utc).isoformat()

    if is_postgres_mode():
        video_asset_key = str(payload.get("videoAssetKey") or payload.get("videoKey") or "").strip()
        thumb_asset_key = str(payload.get("thumbAssetKey") or payload.get("thumbKey") or "").strip()
        ext_video_url = str(payload.get("videoUrl", "")).strip()
        ext_thumb_url = str(payload.get("thumbUrl", "")).strip()
        video_size = int(payload.get("videoSize") or 0)
        thumb_size = int(payload.get("thumbSize") or 0)

        if not video_asset_key and not ext_video_url:
            raise HTTPException(status_code=400, detail="Missing uploaded videoAssetKey or videoUrl.")

        final_v_key = f"video:{reel_id}" if video_asset_key else ""
        final_v_url = f"/media/video/{urllib.parse.quote(reel_id)}" if video_asset_key else ext_video_url
        final_t_key = f"thumb:{reel_id}" if thumb_asset_key else ""
        final_t_url = f"/media/thumb/{urllib.parse.quote(reel_id)}" if thumb_asset_key else ext_thumb_url

        with pg_connect() as conn:
            if video_asset_key:
                v_row = conn.execute("SELECT byte_size FROM site_assets WHERE key = %s", (video_asset_key,)).fetchone()
                if not v_row:
                    raise HTTPException(status_code=400, detail="Uploaded video asset not found in database.")
                video_size = int(v_row["byte_size"])
                conn.execute(
                    "UPDATE site_assets SET key = %s, public_url = %s WHERE key = %s",
                    (final_v_key, final_v_url, video_asset_key),
                )

            if thumb_asset_key:
                t_row = conn.execute("SELECT byte_size FROM site_assets WHERE key = %s", (thumb_asset_key,)).fetchone()
                if t_row:
                    thumb_size = int(t_row["byte_size"])
                    conn.execute(
                        "UPDATE site_assets SET key = %s, public_url = %s WHERE key = %s",
                        (final_t_key, final_t_url, thumb_asset_key),
                    )
                else:
                    final_t_key, final_t_url = "", ""

            row = conn.execute(
                """
                INSERT INTO reels (
                    id, title, series, category, dur, res, tools, description,
                    ref1_featured, sort_order, is_user_added, created_at,
                    video_key, thumb_key, video_url, thumb_url, video_size, thumb_size
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, -1, TRUE, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, title, series, category, dur, res, tools, description,
                          ref1_featured, sort_order, is_user_added, video_url, thumb_url
                """,
                (
                    reel_id, title, series, category, dur, res, tools, desc,
                    ref1_featured, now_iso,
                    final_v_key, final_t_key, final_v_url, final_t_url, video_size, thumb_size,
                ),
            ).fetchone()
            conn.commit()
            return {"reel": serialize_reel(dict(row), pg_mode=True)}

    video_blob_id = int(payload.get("videoBlobId") or 0)
    thumb_blob_id = int(payload.get("thumbBlobId") or 0)
    if video_blob_id <= 0 or thumb_blob_id <= 0:
        raise HTTPException(status_code=400, detail="Missing videoBlobId or thumbBlobId.")

    conn = sqlite_connect(readonly=False)
    try:
        conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"video:{reel_id}", video_blob_id))
        conn.execute("UPDATE media_blobs SET key = ? WHERE id = ?", (f"thumb:{reel_id}", thumb_blob_id))
        conn.execute(
            """
            INSERT INTO reels (
                id, title, series, category, dur, res, tools, description,
                ref1_featured, sort_order, is_user_added, created_at, video_blob_id, thumb_blob_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, -1, 1, ?, ?, ?)
            """,
            (
                reel_id, title, series, category, dur, res, tools, desc,
                1 if ref1_featured else 0, now_iso, video_blob_id, thumb_blob_id,
            ),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT id, title, series, category, dur, res, tools, description,
                   ref1_featured, sort_order, is_user_added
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

            new_v_asset = str(payload.get("videoAssetKey") or "").strip()
            new_t_asset = str(payload.get("thumbAssetKey") or "").strip()

            final_v_key, final_v_url = existing["video_key"], existing["video_url"]
            new_v_size = int(existing["video_size"] or 0)
            if new_v_asset:
                v_row = conn.execute("SELECT byte_size FROM site_assets WHERE key = %s", (new_v_asset,)).fetchone()
                if not v_row:
                    raise HTTPException(status_code=400, detail="Replacement video asset not found.")
                new_v_size = int(v_row["byte_size"])
                final_v_key = f"video:{reel_id}"
                final_v_url = f"/media/video/{urllib.parse.quote(reel_id)}"
                if existing["video_key"]:
                    conn.execute("DELETE FROM site_assets WHERE key = %s", (final_v_key,))
                conn.execute(
                    "UPDATE site_assets SET key = %s, public_url = %s WHERE key = %s",
                    (final_v_key, final_v_url, new_v_asset),
                )

            final_t_key, final_t_url = existing["thumb_key"], existing["thumb_url"]
            new_t_size = int(existing["thumb_size"] or 0)
            if new_t_asset:
                t_row = conn.execute("SELECT byte_size FROM site_assets WHERE key = %s", (new_t_asset,)).fetchone()
                if not t_row:
                    raise HTTPException(status_code=400, detail="Replacement thumbnail asset not found.")
                new_t_size = int(t_row["byte_size"])
                final_t_key = f"thumb:{reel_id}"
                final_t_url = f"/media/thumb/{urllib.parse.quote(reel_id)}"
                if existing["thumb_key"]:
                    conn.execute("DELETE FROM site_assets WHERE key = %s", (final_t_key,))
                conn.execute(
                    "UPDATE site_assets SET key = %s, public_url = %s WHERE key = %s",
                    (final_t_key, final_t_url, new_t_asset),
                )

            row = conn.execute(
                """
                UPDATE reels
                SET title = %s, series = %s, category = %s, dur = %s, res = %s, tools = %s,
                    description = %s, ref1_featured = %s,
                    video_key = %s, video_url = %s, video_size = %s,
                    thumb_key = %s, thumb_url = %s, thumb_size = %s
                WHERE id = %s
                RETURNING id, title, series, category, dur, res, tools, description,
                          ref1_featured, sort_order, is_user_added, video_url, thumb_url
                """,
                (
                    title, series, category, dur, res, tools, desc, ref1_featured,
                    final_v_key, final_v_url, new_v_size,
                    final_t_key, final_t_url, new_t_size,
                    reel_id,
                ),
            ).fetchone()
            conn.commit()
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
                description = ?, ref1_featured = ?, video_blob_id = ?, thumb_blob_id = ?
            WHERE id = ?
            """,
            (title, series, category, dur, res, tools, desc, ref1_featured, final_v_id, final_t_id, reel_id),
        )
        for bid in blobs_to_delete:
            conn.execute("DELETE FROM media_blobs WHERE id = ?", (bid,))
        conn.commit()

        row = conn.execute(
            """
            SELECT id, title, series, category, dur, res, tools, description,
                   ref1_featured, sort_order, is_user_added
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
            row = conn.execute("SELECT video_key, thumb_key FROM reels WHERE id = %s", (reel_id,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Reel not found.")
            conn.execute("DELETE FROM reels WHERE id = %s", (reel_id,))
            keys_to_drop = [k for k in (row["video_key"], row["thumb_key"]) if k]
            if keys_to_drop:
                conn.execute("DELETE FROM site_assets WHERE key = ANY(%s)", (keys_to_drop,))
            conn.commit()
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

