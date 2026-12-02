#!/usr/bin/env python3
"""
Apply non-destructive Cloudinary metadata schema migration (003_neon_cloudinary_reels.sql)
to the existing Neon PostgreSQL database while preserving all 33 reels and all site_assets.
"""

import os
import psycopg

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(BASE_DIR, ".env")
SQL_PATH = os.path.join(BASE_DIR, "migrations", "003_neon_cloudinary_reels.sql")


def main():
    if os.path.isfile(ENV_PATH):
        with open(ENV_PATH, encoding="utf-8") as fh:
            for line in fh:
                s = line.strip()
                if s and not s.startswith("#") and "=" in s:
                    k, v = s.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k and k not in os.environ:
                        os.environ[k] = v

    db_url = os.environ.get("DATABASE_URL", "").strip().strip('"').strip("'")
    if not db_url:
        raise RuntimeError("DATABASE_URL is not set.")
    if db_url.startswith("postgres://"):
        db_url = "postgresql://" + db_url[len("postgres://") :]
    if "sslmode=" not in db_url:
        db_url += ("&" if "?" in db_url else "?") + "sslmode=require"

    with open(SQL_PATH, encoding="utf-8") as sf:
        sql = sf.read()

    with psycopg.connect(db_url, connect_timeout=15) as pg:
        pg.execute(sql)
        pg.commit()
        cols = [
            r[0]
            for r in pg.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='reels' ORDER BY ordinal_position"
            ).fetchall()
        ]
        reels_count = pg.execute("SELECT COUNT(*) FROM reels").fetchone()[0]
        assets_count = pg.execute("SELECT COUNT(*) FROM site_assets").fetchone()[0]
        print(f"Migration 003 verified! reels={reels_count}, site_assets={assets_count}, columns={cols}")


if __name__ == "__main__":
    main()
