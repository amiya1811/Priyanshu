#!/usr/bin/env python3
"""
Priyanshu Nishad Portfolio — Database-Backed Server
- Streams all videos, thumbnails, images, and audio from database/portfolio.db
  with HTTP 206 byte-range support in WAL mode.
- Public Contact Form endpoint (POST /api/contact) saved in contact_messages.
- Secret Studio Settings authentication (email + PIN/password, initial 2801),
  password reset, and protected Reel CRUD (add/edit/delete) + Inbox viewer.
"""

import argparse
import hashlib
import hmac
import json
import os
import re
import sqlite3
import tempfile
import threading
import urllib.parse
import uuid
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "database", "portfolio.db")
CHUNK_SIZE = 262144  # 256 KB streaming chunks

_db_write_lock = threading.Lock()


def hash_password(password: str, salt_hex: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120000
    ).hex()


def init_db_wal():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS admin_auth (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                email TEXT NOT NULL,
                salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS admin_sessions (
                token TEXT PRIMARY KEY,
                email TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS contact_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sender_email TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL,
                is_read INTEGER NOT NULL DEFAULT 0
            );
            """
        )
        if not conn.execute("SELECT 1 FROM admin_auth WHERE id = 1").fetchone():
            salt = os.urandom(16).hex()
            pw_hash = hash_password("2801", salt)
            conn.execute(
                "INSERT INTO admin_auth (id, email, salt, password_hash, updated_at) VALUES (1, ?, ?, ?, ?)",
                ("priyanshusahani050@gmail.com", salt, pw_hash, datetime.now(timezone.utc).isoformat()),
            )
        conn.commit()
    finally:
        conn.close()


def get_conn(readonly=True):
    if readonly:
        uri = f"file:{urllib.parse.quote(DB_PATH.replace(os.sep, '/'))}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False, timeout=30.0)
    else:
        conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30.0)
        conn.execute("PRAGMA busy_timeout=15000;")
    conn.row_factory = sqlite3.Row
    return conn


def slugify(text):
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (slug[:36] or "reel") + "-" + uuid.uuid4().hex[:6]


def serialize_reel(row):
    return {
        "id": row["id"],
        "title": row["title"],
        "series": row["series"],
        "category": row["category"],
        "dur": row["dur"],
        "res": row["res"],
        "tools": row["tools"],
        "desc": row["description"],
        "ref1Featured": bool(row["ref1_featured"]),
        "isUserAdded": bool(row["is_user_added"]),
        "videoUrl": f"/media/video/{urllib.parse.quote(row['id'])}",
        "thumbUrl": f"/media/thumb/{urllib.parse.quote(row['id'])}",
    }


class PortfolioHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def log_message(self, format, *args):
        pass

    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self, max_bytes=1048576):
        content_len = int(self.headers.get("Content-Length", "0"))
        if content_len <= 0 or content_len > max_bytes:
            return None
        raw = self.rfile.read(content_len)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    def require_admin(self):
        token = self.headers.get("X-Admin-Token", "").strip()
        if not token:
            self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Authentication required."})
            return None
        conn = get_conn(readonly=True)
        try:
            row = conn.execute(
                "SELECT token, email FROM admin_sessions WHERE token = ?", (token,)
            ).fetchone()
            if not row:
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Session expired. Please sign in again."})
                return None
            return row
        finally:
            conn.close()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path.startswith("/database") or path.endswith(".py") or path.endswith(".bat"):
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return

        if path == "/api/reels":
            self.handle_get_reels()
            return

        if path == "/api/admin/verify":
            sess = self.require_admin()
            if sess:
                self.send_json(HTTPStatus.OK, {"authenticated": True, "email": sess["email"]})
            return

        if path == "/api/admin/messages":
            if self.require_admin():
                self.handle_get_messages()
            return

        if path.startswith("/media/"):
            self.handle_stream_media(path)
            return

        if path == "/":
            self.path = "/index.html"

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/api/contact":
            self.handle_contact_submit()
            return

        if path == "/api/admin/login":
            self.handle_admin_login()
            return

        if path == "/api/admin/logout":
            self.handle_admin_logout()
            return

        if path == "/api/admin/change-password":
            if self.require_admin():
                self.handle_change_password()
            return

        if path == "/api/upload-blob":
            if self.require_admin():
                kind = query.get("kind", ["video"])[0]
                self.handle_upload_blob(kind)
            return

        if path == "/api/reels":
            if self.require_admin():
                self.handle_create_reel()
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path.startswith("/api/reels/"):
            if self.require_admin():
                reel_id = urllib.parse.unquote(path[len("/api/reels/"):]).strip("/")
                self.handle_update_reel(reel_id)
            return
        self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path.startswith("/api/reels/"):
            if self.require_admin():
                reel_id = urllib.parse.unquote(path[len("/api/reels/"):]).strip("/")
                self.handle_delete_reel(reel_id)
            return
        if path.startswith("/api/admin/messages/"):
            if self.require_admin():
                msg_id = path[len("/api/admin/messages/"):].strip("/")
                self.handle_delete_message(msg_id)
            return
        self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")

    # ------------------------------------------------------------------
    # ADMIN AUTHENTICATION
    # ------------------------------------------------------------------
    def handle_admin_login(self):
        payload = self.read_json_body()
        if not payload:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        email = str(payload.get("email", "")).strip().lower()
        password = str(payload.get("password", ""))

        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                auth = conn.execute("SELECT email, salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
                if not auth or email != auth["email"].strip().lower():
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Incorrect email or PIN/password."})
                    return

                candidate = hash_password(password, auth["salt"])
                if not hmac.compare_digest(candidate, auth["password_hash"]):
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Incorrect email or PIN/password."})
                    return

                token = uuid.uuid4().hex + os.urandom(16).hex()
                conn.execute(
                    "INSERT INTO admin_sessions (token, email, created_at) VALUES (?, ?, ?)",
                    (token, auth["email"], datetime.now(timezone.utc).isoformat()),
                )
                conn.commit()
                self.send_json(HTTPStatus.OK, {"token": token, "email": auth["email"]})
            finally:
                conn.close()

    def handle_admin_logout(self):
        token = self.headers.get("X-Admin-Token", "").strip()
        if token:
            with _db_write_lock:
                conn = get_conn(readonly=False)
                try:
                    conn.execute("DELETE FROM admin_sessions WHERE token = ?", (token,))
                    conn.commit()
                finally:
                    conn.close()
        self.send_json(HTTPStatus.OK, {"loggedOut": True})

    def handle_change_password(self):
        payload = self.read_json_body()
        if not payload:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        current_pw = str(payload.get("currentPassword", ""))
        new_pw = str(payload.get("newPassword", ""))
        if len(new_pw) < 4:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "New password/PIN must be at least 4 characters."})
            return

        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                auth = conn.execute("SELECT salt, password_hash FROM admin_auth WHERE id = 1").fetchone()
                if not auth or not hmac.compare_digest(hash_password(current_pw, auth["salt"]), auth["password_hash"]):
                    self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "Current PIN/password is incorrect."})
                    return

                new_salt = os.urandom(16).hex()
                new_hash = hash_password(new_pw, new_salt)
                conn.execute(
                    "UPDATE admin_auth SET salt = ?, password_hash = ?, updated_at = ? WHERE id = 1",
                    (new_salt, new_hash, datetime.now(timezone.utc).isoformat()),
                )
                conn.commit()
                self.send_json(HTTPStatus.OK, {"updated": True})
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # CONTACT FORM & ADMIN INBOX
    # ------------------------------------------------------------------
    def handle_contact_submit(self):
        payload = self.read_json_body()
        if not payload:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid request payload."})
            return

        sender_email = str(payload.get("email", "")).strip()
        message = str(payload.get("message", "")).strip()

        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", sender_email):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please enter a valid email address."})
            return
        if len(message) < 3:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Please write a brief message."})
            return

        now_iso = datetime.now(timezone.utc).isoformat()
        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                cur = conn.execute(
                    "INSERT INTO contact_messages (sender_email, message, created_at, is_read) VALUES (?, ?, ?, 0)",
                    (sender_email, message, now_iso),
                )
                conn.commit()
                self.send_json(HTTPStatus.CREATED, {"id": cur.lastrowid, "saved": True, "createdAt": now_iso})
            finally:
                conn.close()

    def handle_get_messages(self):
        conn = get_conn(readonly=True)
        try:
            rows = conn.execute(
                "SELECT id, sender_email, message, created_at, is_read FROM contact_messages ORDER BY id DESC"
            ).fetchall()
            msgs = [
                {
                    "id": r["id"],
                    "email": r["sender_email"],
                    "message": r["message"],
                    "createdAt": r["created_at"],
                    "isRead": bool(r["is_read"]),
                }
                for r in rows
            ]
            self.send_json(HTTPStatus.OK, {"messages": msgs})
        finally:
            conn.close()

    def handle_delete_message(self, msg_id):
        try:
            mid = int(msg_id)
        except ValueError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid message ID"})
            return
        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                conn.execute("DELETE FROM contact_messages WHERE id = ?", (mid,))
                conn.commit()
                self.send_json(HTTPStatus.OK, {"deleted": mid})
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # REELS & MEDIA STREAMING
    # ------------------------------------------------------------------
    def handle_get_reels(self):
        conn = get_conn(readonly=True)
        try:
            rows = conn.execute(
                """
                SELECT id, title, series, category, dur, res, tools, description,
                       ref1_featured, sort_order, is_user_added
                FROM reels
                ORDER BY is_user_added DESC, sort_order ASC, created_at DESC
                """
            ).fetchall()
            self.send_json(HTTPStatus.OK, {"reels": [serialize_reel(r) for r in rows]})
        finally:
            conn.close()

    def handle_stream_media(self, path):
        parts = [urllib.parse.unquote(p) for p in path.split("/") if p]
        if len(parts) < 3:
            self.send_error(HTTPStatus.NOT_FOUND, "Invalid media path")
            return

        group, ident = parts[1], parts[2]
        if group == "video":
            blob_key = f"video:{ident}"
        elif group == "thumb":
            blob_key = f"thumb:{ident}"
        elif group == "asset":
            blob_key = ident
        else:
            self.send_error(HTTPStatus.NOT_FOUND, "Unknown media group")
            return

        conn = get_conn(readonly=True)
        try:
            row = conn.execute(
                "SELECT id, mime_type, byte_size FROM media_blobs WHERE key = ?",
                (blob_key,),
            ).fetchone()
            if not row:
                self.send_error(HTTPStatus.NOT_FOUND, "Media not found")
                return

            rowid = row["id"]
            mime_type = row["mime_type"]
            total_size = row["byte_size"]

            range_header = self.headers.get("Range")
            start = 0
            end = total_size - 1
            status = HTTPStatus.OK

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
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self.send_header("Content-Range", f"bytes */{total_size}")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return

                    end = min(end, total_size - 1)
                    status = HTTPStatus.PARTIAL_CONTENT

            length = max(0, end - start + 1)

            self.send_response(status)
            self.send_header("Content-Type", mime_type)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
            # Shorter cache on dynamic reels so updated covers/videos reflect immediately
            self.send_header("Cache-Control", "public, max-age=60" if group != "asset" else "public, max-age=3600")
            self.end_headers()

            if length == 0:
                return

            with conn.blobopen("media_blobs", "data", rowid, readonly=True) as blob:
                blob.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = blob.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        break
                    remaining -= len(chunk)
        finally:
            conn.close()

    def handle_upload_blob(self, kind):
        if kind not in {"video", "thumbnail"}:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid blob kind"})
            return

        content_len = int(self.headers.get("Content-Length", "0"))
        if content_len <= 0:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Empty upload payload"})
            return

        if content_len > 500 * 1024 * 1024:
            self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "File exceeds 500 MB limit"})
            return

        mime_type = self.headers.get("X-Mime-Type") or (
            "video/mp4" if kind == "video" else "image/jpeg"
        )
        temp_key = f"pending:{kind}:{uuid.uuid4().hex}"

        try:
            with tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024) as tmp:
                remaining = content_len
                while remaining > 0:
                    data = self.rfile.read(min(CHUNK_SIZE, remaining))
                    if not data:
                        raise IOError("Unexpected EOF during blob upload")
                    tmp.write(data)
                    remaining -= len(data)
                tmp.seek(0)

                with _db_write_lock:
                    conn = get_conn(readonly=False)
                    try:
                        cur = conn.execute(
                            "INSERT INTO media_blobs (kind, key, mime_type, byte_size, data) VALUES (?, ?, ?, ?, zeroblob(?))",
                            (kind, temp_key, mime_type, content_len, content_len),
                        )
                        rowid = cur.lastrowid
                        with conn.blobopen("media_blobs", "data", rowid, readonly=False) as blob:
                            while True:
                                chunk = tmp.read(CHUNK_SIZE)
                                if not chunk:
                                    break
                                blob.write(chunk)
                        conn.commit()
                        self.send_json(HTTPStatus.CREATED, {"blobId": rowid, "byteSize": content_len})
                    except Exception as exc:
                        conn.rollback()
                        self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                    finally:
                        conn.close()
        except Exception as exc:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def handle_create_reel(self):
        payload = self.read_json_body()
        if not payload:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        title = str(payload.get("title", "")).strip()
        series = str(payload.get("series", "Personal Project")).strip() or "Personal Project"
        category = str(payload.get("category", "Reels & Shorts")).strip() or "Reels & Shorts"
        dur = str(payload.get("dur", "00:30")).strip() or "00:30"
        res = str(payload.get("res", "1080×1920")).strip() or "1080×1920"
        tools = str(payload.get("tools", "Premiere Pro · After Effects")).strip() or "Premiere Pro"
        desc = str(payload.get("desc", "")).strip() or f"{title} — custom portfolio edit by Priyanshu Nishad."
        ref1_featured = 1 if payload.get("ref1Featured", True) else 0
        video_blob_id = int(payload.get("videoBlobId", 0))
        thumb_blob_id = int(payload.get("thumbBlobId", 0))

        if not title or video_blob_id <= 0 or thumb_blob_id <= 0:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing title, videoBlobId, or thumbBlobId"})
            return

        reel_id = slugify(title)
        now_iso = datetime.now(timezone.utc).isoformat()

        with _db_write_lock:
            conn = get_conn(readonly=False)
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
                        ref1_featured, now_iso, video_blob_id, thumb_blob_id,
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
                self.send_json(HTTPStatus.CREATED, {"reel": serialize_reel(row)})
            except Exception as exc:
                conn.rollback()
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            finally:
                conn.close()

    def handle_update_reel(self, reel_id):
        payload = self.read_json_body()
        if not payload:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                existing = conn.execute("SELECT * FROM reels WHERE id = ?", (reel_id,)).fetchone()
                if not existing:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Reel not found"})
                    return

                title = str(payload.get("title", existing["title"])).strip() or existing["title"]
                series = str(payload.get("series", existing["series"])).strip() or existing["series"]
                category = str(payload.get("category", existing["category"])).strip() or existing["category"]
                tools = str(payload.get("tools", existing["tools"])).strip() or existing["tools"]
                desc = str(payload.get("desc", existing["description"])).strip() or existing["description"]
                dur = str(payload.get("dur", existing["dur"])).strip() or existing["dur"]
                res = str(payload.get("res", existing["res"])).strip() or existing["res"]
                ref1_featured = 1 if payload.get("ref1Featured", bool(existing["ref1_featured"])) else 0

                old_v_id = existing["video_blob_id"]
                old_t_id = existing["thumb_blob_id"]
                new_v_id = int(payload.get("videoBlobId") or 0)
                new_t_id = int(payload.get("thumbBlobId") or 0)

                final_v_id = old_v_id
                final_t_id = old_t_id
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
                self.send_json(HTTPStatus.OK, {"reel": serialize_reel(row)})
            except Exception as exc:
                conn.rollback()
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            finally:
                conn.close()

    def handle_delete_reel(self, reel_id):
        with _db_write_lock:
            conn = get_conn(readonly=False)
            try:
                total = conn.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
                if total <= 1:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "At least one reel must remain in the portfolio."})
                    return
                row = conn.execute(
                    "SELECT video_blob_id, thumb_blob_id FROM reels WHERE id = ?",
                    (reel_id,),
                ).fetchone()
                if not row:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "Reel not found"})
                    return
                conn.execute("DELETE FROM reels WHERE id = ?", (reel_id,))
                conn.execute(
                    "DELETE FROM media_blobs WHERE id IN (?, ?)",
                    (row["video_blob_id"], row["thumb_blob_id"]),
                )
                conn.commit()
                self.send_json(HTTPStatus.OK, {"deleted": reel_id})
            finally:
                conn.close()


def main():
    parser = argparse.ArgumentParser(description="Priyanshu Portfolio DB Server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8080)))
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    if not os.path.exists(DB_PATH):
        raise FileNotFoundError(f"Database not found: {DB_PATH}")

    init_db_wal()
    server = ThreadingHTTPServer((args.host, args.port), PortfolioHandler)
    print(f"Serving Priyanshu Portfolio from {DB_PATH} at http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
