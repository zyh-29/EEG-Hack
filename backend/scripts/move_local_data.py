"""Move what Recall saved before login existed into an account.

Without login, everything belongs to the development user, so a new account
starts empty. Sign up in the app first, stop the backend, then from backend/:

  .venv/bin/python scripts/move_local_data.py --email you@example.com          # shows what would move
  .venv/bin/python scripts/move_local_data.py --email you@example.com --apply

Local storage only. The database is copied to data/recall-before-move.db first.
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings, get_settings  # noqa: E402
from app.repositories import USER_TABLES  # noqa: E402

PATH_COLUMNS = {"frames": ["storage_path"], "item_samples": ["storage_path"], "shelves": ["full_path", "empty_path"]}


def find_account(settings: Settings, email: str) -> str | None:
    key = settings.supabase_service_role_key
    page = 1
    while True:
        res = httpx.get(
            f"{settings.supabase_url}/auth/v1/admin/users",
            params={"page": page, "per_page": 200},
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=15,
        )
        res.raise_for_status()
        users = res.json()["users"]
        for user in users:
            if (user.get("email") or "").lower() == email.lower():
                return user["id"]
        if len(users) < 200:
            return None
        page += 1


def move(data_dir: Path, old: str, new: str, apply: bool) -> dict[str, int]:
    """Rows per table that belong to `old`; with apply, they and their files become `new`'s."""
    conn = sqlite3.connect(data_dir / "recall.db")
    try:
        counts = {
            t: conn.execute(f"SELECT COUNT(*) FROM {t} WHERE user_id = ?", (old,)).fetchone()[0] for t in USER_TABLES
        }
        if not apply:
            return counts
        backup = sqlite3.connect(data_dir / "recall-before-move.db")
        conn.backup(backup)
        backup.close()

        files = data_dir / "frames"
        moved: list[tuple[Path, Path]] = []
        try:
            for source in sorted(p for p in (files / old).rglob("*") if p.is_file()):
                target = files / new / source.relative_to(files / old)
                target.parent.mkdir(parents=True, exist_ok=True)
                source.rename(target)
                moved.append((source, target))
            conn.execute("PRAGMA defer_foreign_keys = ON")  # parents and children change owner together
            for table in USER_TABLES:
                for column in PATH_COLUMNS.get(table, []):
                    conn.execute(
                        f"UPDATE {table} SET {column} = ? || substr({column}, ?) WHERE user_id = ? AND {column} LIKE ?",
                        (new, len(old) + 1, old, f"{old}/%"),
                    )
                # OR IGNORE: the account may already have the same alert or watched item.
                conn.execute(f"UPDATE OR IGNORE {table} SET user_id = ? WHERE user_id = ?", (new, old))
            conn.commit()
        except BaseException:
            conn.rollback()
            for source, target in moved:
                target.rename(source)
            raise
        return counts
    finally:
        conn.close()


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--email", required=True, help="The account that gets the data")
    p.add_argument("--apply", action="store_true", help="Move it (default: only show what would move)")
    args = p.parse_args()

    settings = get_settings()
    if settings.storage_mode != "local" or not settings.supabase_configured:
        p.error("needs STORAGE_MODE=local, SUPABASE_URL and SUPABASE_SECRET_KEY in backend/.env")
    user_id = find_account(settings, args.email)
    if user_id is None:
        p.error("no account with that email; sign up in the app first")
    counts = move(settings.local_data_dir, str(settings.dev_user_id), user_id, args.apply)
    for table, n in counts.items():
        if n:
            print(f"  {table}: {n}")
    print("Moved." if args.apply else "Nothing changed. Stop the backend, then run again with --apply.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
