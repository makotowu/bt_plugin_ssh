# -*- coding: utf-8 -*-
"""In-memory host used by unit tests. It never executes real system commands."""
import hashlib
import os
import time
from contextlib import contextmanager

from sshcenter.errors import AppError
from sshcenter.host import CmdResult


def make_ed25519_key(comment="test@example"):
    import base64
    blob = _ssh_string(b"ssh-ed25519") + _ssh_string(bytes(range(32)))
    return "ssh-ed25519 " + base64.b64encode(blob).decode("ascii") + " " + comment


def _ssh_string(value):
    return len(value).to_bytes(4, "big") + value


class FakeHost(object):
    def __init__(self):
        self.accounts = {}
        self.groups = {}
        self.shadow = {}
        self.key_files = {}
        self.processes = {}
        self.commands = []
        self.failures = {}
        self.responses = {}
        self.files = {}
        self.directories = set()
        self.removed_homes = set()
        self.available = set(["useradd", "usermod", "userdel", "chpasswd", "chage", "ps", "ssh-keygen", "pgrep"])
        self.key_tool_error = None
        self._now = 1700000000.0
        self._uid = 2000
        self.add_account("root", 0, 0, "/root", "/bin/bash", "root")
        self.shadow["root"] = "$6$fake$root$hash"
        self.add_account("alice", 1001, 1001, "/home/alice", "/bin/bash", "alice", "$6$fake$alice$hash")
        self.add_account("daemon", 1, 1, "/usr/sbin", "/usr/sbin/nologin", "daemon", "*")
        self.add_account("nobody", 65534, 65534, "/nonexistent", "/usr/sbin/nologin", "nobody", "*")
    # ---------- seed helpers ----------
    def add_account(self, username, uid, gid, home, shell, gecos="", shadow=None):
        self.accounts[username] = {
            "username": username, "uid": int(uid), "gid": int(gid), "gecos": gecos,
            "home": home, "shell": shell,
        }
        self.groups.setdefault(username, {"name": username, "gid": int(gid)})
        if shadow is not None:
            self.shadow[username] = shadow

    def fail_next(self, command, rc=1, stderr="simulated failure", stdout=""):
        self.failures.setdefault(command, []).append(CmdResult(rc, stdout, stderr))

    def commands_named(self, command):
        return [item["argv"] for item in self.commands if item["argv"] and item["argv"][0] == command]

    # ---------- time ----------
    def now(self):
        return self._now

    def timezone_info(self):
        return "UTC", 0

    def format_time(self, ts):
        return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(float(ts)))

    def command_exists(self, name):
        return name in self.available

    # ---------- commands ----------
    def run(self, argv, input_text=None, timeout=20):
        argv = list(argv)
        self.commands.append({"argv": argv, "input": input_text})
        program = argv[0]
        if self.failures.get(program):
            return self.failures[program].pop(0)
        if tuple(argv) in self.responses:
            return self.responses[tuple(argv)]
        if program == "useradd":
            return self._useradd(argv)
        if program == "usermod":
            return self._usermod(argv)
        if program == "userdel":
            return self._userdel(argv)
        if program == "chpasswd":
            return self._chpasswd(input_text or "")
        if program == "chage":
            return CmdResult(0, "", "")
        if program == "ps":
            return self._ps(argv)
        if program == "pgrep":
            return self._pgrep(argv)
        return self.responses.get((program,), CmdResult(0, "", ""))

    def _useradd(self, argv):
        shell = "/bin/sh"
        if "-s" in argv:
            shell = argv[argv.index("-s") + 1]
        username = argv[-1]
        if username in self.accounts:
            return CmdResult(9, "", "useradd: user already exists")
        if username in self.groups:
            return CmdResult(9, "", "useradd: group already exists")
        uid = self._uid
        self._uid += 1
        self.accounts[username] = {
            "username": username, "uid": uid, "gid": uid, "gecos": "",
            "home": "/home/" + username, "shell": shell,
        }
        self.groups[username] = {"name": username, "gid": uid}
        self.shadow[username] = "!"
        self.key_files.pop(username, None)
        self.removed_homes.discard("/home/" + username)
        return CmdResult(0, "", "")

    def _usermod(self, argv):
        username = argv[-1]
        if username not in self.accounts:
            return CmdResult(6, "", "usermod: user not found")
        if "-L" in argv:
            current = self.shadow.get(username)
            if current is None or current.startswith("!"):
                return CmdResult(0, "", "")
            self.shadow[username] = "!" + current
            return CmdResult(0, "", "")
        if "-U" in argv:
            current = self.shadow.get(username) or ""
            self.shadow[username] = current.lstrip("!")
            return CmdResult(0, "", "")
        if "-s" in argv:
            shell = argv[argv.index("-s") + 1]
            self.accounts[username]["shell"] = shell
            return CmdResult(0, "", "")
        return CmdResult(0, "", "")

    def _userdel(self, argv):
        username = argv[-1]
        if username not in self.accounts:
            return CmdResult(6, "", "userdel: user not found")
        account = self.accounts.pop(username)
        self.groups.pop(username, None)
        self.shadow.pop(username, None)
        if "-r" in argv:
            self.removed_homes.add(account["home"])
            self.key_files.pop(username, None)
        return CmdResult(0, "", "")

    def _chpasswd(self, input_text):
        line = input_text.strip()
        if ":" not in line:
            return CmdResult(1, "", "chpasswd: invalid input")
        username, password = line.split(":", 1)
        if username not in self.accounts:
            return CmdResult(1, "", "chpasswd: user not found")
        if not password:
            return CmdResult(1, "", "chpasswd: empty password")
        digest = hashlib.sha256(password.encode("utf-8")).hexdigest()
        self.shadow[username] = "$6$fake$" + digest
        return CmdResult(0, "", "")

    def _ps(self, argv):
        username = argv[argv.index("-u") + 1] if "-u" in argv else ""
        pids = self.processes.get(username) or []
        if pids:
            return CmdResult(0, "\n".join(str(pid) for pid in pids) + "\n", "")
        return CmdResult(1, "", "")

    def _pgrep(self, argv):
        username = argv[argv.index("-u") + 1] if "-u" in argv else ""
        pids = self.processes.get(username) or []
        if pids:
            return CmdResult(0, "\n".join(str(pid) for pid in pids) + "\n", "")
        return CmdResult(1, "", "")

    # ---------- accounts ----------
    def list_accounts(self):
        return [dict(value) for value in self.accounts.values()]

    def get_account(self, username):
        value = self.accounts.get(username)
        return dict(value) if value else None

    def get_group(self, name):
        value = self.groups.get(name)
        return dict(value) if value else None

    def get_group_by_gid(self, gid):
        for value in self.groups.values():
            if value["gid"] == int(gid):
                return dict(value)
        return None

    def uid_min(self):
        return 1000

    def shadow_hash(self, username):
        return self.shadow.get(username)

    def shell_options(self):
        login = ["/bin/bash", "/bin/sh"]
        nologin = ["/usr/sbin/nologin"]
        return {"login": login, "nologin": nologin, "all": login + nologin}

    # ---------- keys ----------
    def _base_key_state(self, account):
        stored = self.key_files.get(account["username"])
        if stored is not None:
            state = dict(stored)
        else:
            state = {"exists": False, "text": "", "issues": [], "warnings": []}
        state.setdefault("issues", [])
        state.setdefault("warnings", [])
        state.setdefault("exists", False)
        state.setdefault("text", "")
        state.update({
            "path": "~/.ssh/authorized_keys",
            "home": account.get("home") or "",
            "key_dir_exists": bool(state.get("exists")),
        })
        return state

    def inspect_key_file(self, account):
        return self._base_key_state(account)

    def write_key_file(self, account, text):
        state = self._base_key_state(account)
        if state.get("issues"):
            raise AppError("CONFLICT", state["issues"][0])
        self.key_files[account["username"]] = {
            "exists": True, "text": text, "issues": [], "warnings": [],
        }

    def check_public_key_with_tool(self, line):
        if self.key_tool_error:
            raise AppError("VALIDATION_ERROR", self.key_tool_error, {"field": "public_key"})

    # ---------- private files ----------
    def write_private_file(self, path, text):
        self.files[path] = text

    def read_private_file(self, path, max_bytes=1024 * 1024):
        return self.files.get(path)

    def list_dir(self, path):
        prefix = path.rstrip("/\\") + os.sep
        names = []
        for existing in list(self.files.keys()):
            if existing.startswith(prefix):
                remainder = existing[len(prefix):]
                if remainder and os.sep not in remainder and remainder not in names:
                    names.append(remainder)
        return names

    def remove_file(self, path):
        self.files.pop(path, None)

    def exists(self, path):
        return path not in self.removed_homes

    @contextmanager
    def mutation_lock(self, lock_path, wait_seconds=5.0):
        yield

