# -*- coding: utf-8 -*-
"""SQLite storage for audit records and plugin-only metadata."""
import os
import sqlite3


class Store(object):
    def __init__(self, paths):
        self.paths = paths
        self.paths.ensure()
        self._init()

    def _connect(self):
        conn = sqlite3.connect(self.paths.db_path, timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 5000")
        return conn

    def _init(self):
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    "CREATE TABLE IF NOT EXISTS audit ("
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                    "ts INTEGER NOT NULL, actor TEXT NOT NULL, client_ip TEXT NOT NULL, "
                    "action TEXT NOT NULL, target TEXT NOT NULL, result TEXT NOT NULL, message TEXT NOT NULL)"
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts)")
                conn.execute(
                    "CREATE TABLE IF NOT EXISTS key_meta ("
                    "username TEXT NOT NULL, fingerprint TEXT NOT NULL, added_at INTEGER NOT NULL, "
                    "added_by TEXT NOT NULL, comment TEXT NOT NULL, PRIMARY KEY(username, fingerprint))"
                )
                conn.execute(
                    "CREATE TABLE IF NOT EXISTS shell_memory ("
                    "username TEXT PRIMARY KEY, previous_shell TEXT NOT NULL, disabled_at INTEGER NOT NULL)"
                )
                conn.execute("PRAGMA user_version = 1")
        finally:
            conn.close()
        try:
            os.chmod(self.paths.db_path, 0o600)
        except OSError:
            pass

    @staticmethod
    def _like(value):
        escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        return "%" + escaped + "%"

    # ---------- audit ----------
    def add_audit(self, ts, actor, client_ip, action, target, result, message):
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    "INSERT INTO audit(ts, actor, client_ip, action, target, result, message) VALUES(?,?,?,?,?,?,?)",
                    (int(ts), actor, client_ip, action, target, result, message),
                )
        finally:
            conn.close()
        self.prune_audit(ts)

    def prune_audit(self, now_ts, days=90, max_rows=20000):
        cutoff = int(now_ts) - int(days) * 86400
        conn = self._connect()
        try:
            with conn:
                conn.execute("DELETE FROM audit WHERE ts < ?", (cutoff,))
                conn.execute(
                    "DELETE FROM audit WHERE id NOT IN (SELECT id FROM audit ORDER BY id DESC LIMIT ?)",
                    (int(max_rows),),
                )
        finally:
            conn.close()

    def list_audit(self, page, page_size, keyword=""):
        conn = self._connect()
        where = ""
        args = []
        if keyword:
            where = (" WHERE actor LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\' "
                     "OR action LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\'")
            pattern = self._like(keyword)
            args = [pattern, pattern, pattern, pattern]
        try:
            total = conn.execute("SELECT COUNT(*) FROM audit" + where, args).fetchone()[0]
            offset = (page - 1) * page_size
            rows = conn.execute(
                "SELECT id, ts, actor, client_ip, action, target, result, message FROM audit" + where +
                " ORDER BY id DESC LIMIT ? OFFSET ?", args + [page_size, offset],
            ).fetchall()
            return int(total), [dict(row) for row in rows]
        finally:
            conn.close()

    # ---------- key metadata ----------
    def get_key_meta_map(self, username):
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT fingerprint, added_at, added_by, comment FROM key_meta WHERE username = ?",
                (username,),
            ).fetchall()
            return dict((row["fingerprint"], dict(row)) for row in rows)
        finally:
            conn.close()

    def set_key_meta(self, username, fingerprint, added_at, added_by, comment):
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO key_meta(username, fingerprint, added_at, added_by, comment) VALUES(?,?,?,?,?)",
                    (username, fingerprint, int(added_at), added_by, comment),
                )
        finally:
            conn.close()

    def delete_key_meta(self, username, fingerprint):
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    "DELETE FROM key_meta WHERE username = ? AND fingerprint = ?", (username, fingerprint)
                )
        finally:
            conn.close()

    # ---------- shell memory ----------
    def get_shell_memory(self, username):
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT previous_shell, disabled_at FROM shell_memory WHERE username = ?", (username,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def set_shell_memory(self, username, previous_shell, disabled_at):
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO shell_memory(username, previous_shell, disabled_at) VALUES(?,?,?)",
                    (username, previous_shell, int(disabled_at)),
                )
        finally:
            conn.close()

    def clear_shell_memory(self, username):
        conn = self._connect()
        try:
            with conn:
                conn.execute("DELETE FROM shell_memory WHERE username = ?", (username,))
        finally:
            conn.close()

    def delete_user_meta(self, username):
        conn = self._connect()
        try:
            with conn:
                conn.execute("DELETE FROM key_meta WHERE username = ?", (username,))
                conn.execute("DELETE FROM shell_memory WHERE username = ?", (username,))
        finally:
            conn.close()
