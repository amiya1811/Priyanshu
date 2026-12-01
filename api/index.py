"""
Priyanshu Nishad Portfolio — Vercel Serverless Python Backend (FastAPI)
- Production: Neon PostgreSQL (DATABASE_URL) + Cloudflare R2 (presigned direct uploads & CDN redirects)
- Local Fallback: SQLite database/portfolio.db (when DATABASE_URL is unset)
"""

import hashlib
import hmac
import json
import os
import re
import sqlite3
import tempfile
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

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
    url = os.environ.get("DATABASE_URL", "").strip()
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


def get_r2_config() -> Optional[dict]:
    endpoint = os.environ.get("R2_ENDPOINT_URL", "").strip().rstrip("/")
    access_key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    bucket = os.environ.get("R2_BUCKET_NAME", "").strip()
    public_base = os.environ.get("R2_PUBLIC_BASE_URL", "").strip().rstrip("/")
    if endpoint and access_key and secret_key and bucket and public_base:
        return {
            "endpoint": endpoint,
            "access_key": access_key,
            "secret_key": secret_key,
            "bucket": bucket,
            "public_base": public_base,
        }
    return None


def hash_password(password: str, salt_hex: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120000
    ).hex()


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (slug[:36] or "reel") + "-" + uuid.uuid4().hex[:6]


# ==============================================================================
# PURE-PYTHON AWS SIGV4 PRESIGNER & DELETE FOR CLOUDFLARE R2
# ==============================================================================

def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _signing_key(secret_key: str, date_stamp: str, region: str = "auto", service: str = "s3") -> bytes:
    k_date = _sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, service)
    return _sign(k_service, "aws4_request")


def presign_r2_put(object_key: str, content_type: str, expires: int = 900) -> str:
    cfg = get_r2_config()
    if not cfg:
        raise RuntimeError("R2 object storage is not configured")

    parsed = urllib.parse.urlparse(cfg["endpoint"])
    host = parsed.netloc
    scheme = parsed.scheme or "https"

    now = datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    region = "auto"
    service = "s3"
    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"

    encoded_key = urllib.parse.quote(object_key.lstrip("/"), safe="/-_.~")
    canonical_uri = f"/{cfg['bucket']}/{encoded_key}"

    params = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": f"{cfg['access_key']}/{credential_scope}",
        "X-Amz-Date": amz_date,
        "X-Amz-Expires": str(expires),
        "X-Amz-SignedHeaders": "content-type;host",
    }
    canonical_qs = "&".join(
        f"{urllib.parse.quote(k, safe='')}={urllib.parse.quote(v, safe='')}"
        for k, v in sorted(params.items())
    )
    canonical_headers = f"content-type:{content_type}\nhost:{host}\n"
    signed_headers = "content-type;host"
    canonical_request = "\n".join(
        ["PUT", canonical_uri, canonical_qs, canonical_headers, signed_headers, "UNSIGNED-PAYLOAD"]
    )
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )
    sig_key = _signing_key(cfg["secret_key"], date_stamp, region, service)
    signature = hmac.new(sig_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{scheme}://{host}{canonical_uri}?{canonical_qs}&X-Amz-Signature={signature}"


def delete_r2_object(object_key: str):
    cfg = get_r2_config()
    if not cfg or not object_key:
        return
    try:
        parsed = urllib.parse.urlparse(cfg["endpoint"])
        host = parsed.netloc
        scheme = parsed.scheme or "https"
        now = datetime.now(timezone.utc)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = now.strftime("%Y%m%d")
        region = "auto"
        service = "s3"
        credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"

        encoded_key = urllib.parse.quote(object_key.lstrip("/"), safe="/-_.~")
        canonical_uri = f"/{cfg['bucket']}/{encoded_key}"
        payload_hash = hashlib.sha256(b"").hexdigest()
        canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
        signed_headers = "host;x-amz-content-sha256;x-amz-date"
        canonical_request = "\n".join(
            ["DELETE", canonical_uri, "", canonical_headers, signed_headers, payload_hash]
        )
        string_to_sign = "\n".join(
            [
                "AWS4-HMAC-SHA256",
                amz_date,
                credential_scope,
                hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
            ]
        )
        sig_key = _signing_key(cfg["secret_key"], date_stamp, region, service)
        signature = hmac.new(sig_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
        auth_hdr = (
            f"AWS4-HMAC-SHA256 Credential={cfg['access_key']}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )
        req = urllib.request.Request(
            f"{scheme}://{host}{canonical_uri}",
            method="DELETE",
            headers={
                "Host": host,
                "x-amz-date": amz_date,
                "x-amz-content-sha256": payload_hash,
                "Authorization": auth_hdr,
            },
        )
        urllib.request.urlopen(req, timeout=8).read()
    except Exception:
        pass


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


def serialize_reel(row: dict) -> dict:
    rid = row["id"]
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
        "videoUrl": row.get("video_url") or f"/media/video/{urllib.parse.quote(rid)}",
        "thumbUrl": row.get("thumb_url") or f"/media/thumb/{urllib.parse.quote(rid)}",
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
    pg_mode = is_postgres_mode()
    r2_configured = bool(get_r2_config())
    if pg_mode:
        with pg_connect() as conn:
            cnt = conn.execute("SELECT COUNT(*) AS c FROM reels").fetchone()["c"]
        return {"status": "ok", "database": "postgresql", "objectStorage": "r2" if r2_configured else "none", "reelsCount": cnt}
    conn = sqlite_connect(readonly=True)
    try:
        cnt = conn.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        return {"status": "ok", "database": "sqlite", "objectStorage": "local_blob", "reelsCount": cnt}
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
                content={"reels": [serialize_reel(dict(r)) for r in rows]},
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
            content={"reels": [serialize_reel(dict(r)) for r in rows]},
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
        with pg_connect() as conn:
            target_url = None
            if group == "video":
                row = conn.execute("SELECT video_url FROM reels WHERE id = %s", (ident,)).fetchone()
                if row:
                    target_url = row["video_url"]
            elif group == "thumb":
                row = conn.execute("SELECT thumb_url FROM reels WHERE id = %s", (ident,)).fetchone()
                if row:
                    target_url = row["thumb_url"]
            elif group == "asset":
                row = conn.execute("SELECT public_url FROM site_assets WHERE key = %s", (ident,)).fetchone()
                if row:
                    target_url = row["public_url"]

            if not target_url:
                raise HTTPException(status_code=404, detail="Media not found")
            return RedirectResponse(
                url=target_url,
                status_code=307,
                headers={"Cache-Control": "public, max-age=300"},
            )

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
# MEDIA UPLOAD (PRESIGNED DIRECT-TO-R2 FOR PRODUCTION, BLOB FOR LOCAL SQLITE)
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

    cfg = get_r2_config()
    if not cfg:
        if is_postgres_mode():
            raise HTTPException(status_code=503, detail="Object storage (R2_*) environment variables are not configured.")
        return {"mode": "local_blob"}

    mime_type = str(payload.get("mimeType") or ("video/mp4" if kind == "video" else "image/jpeg"))
    raw_name = str(payload.get("fileName") or ("upload.mp4" if kind == "video" else "cover.jpg"))
    ext = os.path.splitext(raw_name)[1].lower()
    if not re.match(r"^\.[a-z0-9]{2,5}$", ext):
        ext = ".mp4" if kind == "video" else ".jpg"

    folder = "videos" if kind == "video" else "thumbnails"
    object_key = f"{folder}/{uuid.uuid4().hex}{ext}"
    upload_url = presign_r2_put(object_key, mime_type)
    public_url = f"{cfg['public_base']}/{object_key}"

    return {
        "mode": "presigned",
        "uploadUrl": upload_url,
        "objectKey": object_key,
        "publicUrl": public_url,
        "contentType": mime_type,
    }


@app.post("/api/upload-blob", status_code=201)
async def upload_blob_local(
    request: Request,
    kind: str = Query(default="video"),
    x_admin_token: Optional[str] = Header(default=None),
    x_mime_type: Optional[str] = Header(default=None),
):
    require_admin(x_admin_token)
    if is_postgres_mode():
        raise HTTPException(status_code=400, detail="Use /api/admin/presign-upload in production mode.")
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
        video_key = str(payload.get("videoKey", "")).strip()
        thumb_key = str(payload.get("thumbKey", "")).strip()
        video_url = str(payload.get("videoUrl", "")).strip()
        thumb_url = str(payload.get("thumbUrl", "")).strip()
        video_size = int(payload.get("videoSize") or 0)
        thumb_size = int(payload.get("thumbSize") or 0)

        if not video_key or not video_url or not thumb_key or not thumb_url:
            raise HTTPException(status_code=400, detail="Missing R2 videoUrl/thumbUrl metadata.")

        with pg_connect() as conn:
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
                    video_key, thumb_key, video_url, thumb_url, video_size, thumb_size,
                ),
            ).fetchone()
            conn.commit()
            return {"reel": serialize_reel(dict(row))}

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
        return {"reel": serialize_reel(dict(row))}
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

            new_v_key = str(payload.get("videoKey") or "").strip()
            new_v_url = str(payload.get("videoUrl") or "").strip()
            new_v_size = int(payload.get("videoSize") or existing["video_size"] or 0)
            new_t_key = str(payload.get("thumbKey") or "").strip()
            new_t_url = str(payload.get("thumbUrl") or "").strip()
            new_t_size = int(payload.get("thumbSize") or existing["thumb_size"] or 0)

            old_keys_to_delete = []
            final_v_key, final_v_url = existing["video_key"], existing["video_url"]
            if new_v_key and new_v_url and new_v_key != existing["video_key"]:
                old_keys_to_delete.append(existing["video_key"])
                final_v_key, final_v_url = new_v_key, new_v_url

            final_t_key, final_t_url = existing["thumb_key"], existing["thumb_url"]
            if new_t_key and new_t_url and new_t_key != existing["thumb_key"]:
                old_keys_to_delete.append(existing["thumb_key"])
                final_t_key, final_t_url = new_t_key, new_t_url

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
            for k in old_keys_to_delete:
                delete_r2_object(k)
            return {"reel": serialize_reel(dict(row))}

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
        return {"reel": serialize_reel(dict(row))}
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
            conn.commit()
            delete_r2_object(row["video_key"])
            delete_r2_object(row["thumb_key"])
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
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles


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

