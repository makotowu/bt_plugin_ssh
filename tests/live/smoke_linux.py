#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Live, self-cleaning smoke test for the Linux host adapter and service layer.

Run ONLY on a disposable Linux test machine or snapshot, as root:
    sudo python3 tests/live/smoke_linux.py --yes [--ssh]

The script creates one throwaway account whose name starts with "sshcsmoke",
tests real useradd/usermod/chpasswd/authorized_keys operations via the service
layer, optionally verifies public-key SSH login on 127.0.0.1, deletes the test
account and cleans up its temporary data. It never edits sshd_config and never
removes an account outside the sshcsmoke prefix.
"""
import argparse
import os
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import traceback

PLUGIN_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if PLUGIN_DIR not in sys.path:
    sys.path.insert(0, PLUGIN_DIR)

from sshcenter.errors import AppError
from sshcenter.host import RealHost
from sshcenter.paths import Paths
from sshcenter.service import Service
from sshcenter.store import Store


def generate_key(key_path, comment):
    subprocess.run(
        ["ssh-keygen", "-t", "ed25519", "-N", "", "-C", comment, "-f", key_path],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=20,
    )
    os.chmod(key_path, 0o600)
    with open(key_path + ".pub", "r", encoding="utf-8") as handle:
        return handle.read().strip()


def main(argv=None):
    parser = argparse.ArgumentParser(description="Live smoke test for ssh_center")
    parser.add_argument("--yes", action="store_true", help="confirm this disposable test may create and delete one test account")
    parser.add_argument("--ssh", action="store_true", help="also verify public-key SSH login to 127.0.0.1")
    args = parser.parse_args(argv)
    if not args.yes:
        print("Refusing: pass --yes on a disposable Linux test machine.")
        return 2
    if os.name != "posix" or sys.platform != "linux" or os.geteuid() != 0:
        print("Refusing: this test must run as root on Linux.")
        return 2
    if not shutil.which("useradd") or not shutil.which("ssh-keygen"):
        print("Refusing: useradd/ssh-keygen are required.")
        return 2

    username = "sshcsmoke" + secrets.token_hex(4)
    workdir = tempfile.mkdtemp(prefix="ssh_center_smoke_")
    os.chmod(workdir, 0o700)
    key_dir = os.path.join(workdir, "client_keys")
    os.mkdir(key_dir, 0o700)
    private_key = os.path.join(key_dir, "id_ed25519")
    second_private = os.path.join(key_dir, "id_ed25519_second")
    checks = []
    skipped = []
    details = {}
    created = False
    account_removed = False

    def record(name, passed, detail=""):
        text = str(detail or "").replace("\n", " ")[:240]
        checks.append({"name": name, "ok": bool(passed), "detail": text})
        print("[%s] %s%s" % ("PASS" if passed else "FAIL", name, (" — " + text) if text else ""))
        if not passed:
            raise AssertionError(name + (": " + text if text else ""))

    def service_call(op, params):
        return service.handle(op, params, "smoke-admin", "127.0.0.1")

    host = RealHost(Paths())
    temp_paths = Paths(plugin_dir=PLUGIN_DIR, data_dir=os.path.join(workdir, "data"))
    temp_paths.ensure()
    store = Store(temp_paths)
    service = Service(host, temp_paths, store)
    account = None
    ssh_available = False
    ssh_port = None
    runtime_error = None
    try:
        first_pub = generate_key(private_key, "ssh-center-smoke-1")
        second_pub = generate_key(second_private, "ssh-center-smoke-2")

        baseline = service_call("dashboard.get", {})
        record("dashboard and account scope are readable", baseline["accounts"]["total"] >= 1, "accounts=%s" % baseline["accounts"]["total"])
        matches = service_call("accounts.list", {"search": username})
        record("generated test username is unused", matches["total"] == 0)
        logs = service_call("logs.query", {"range": "24h", "status": "all", "page_size": 20})
        record("login log query returns a structured source", "available" in logs["source"], logs["source"].get("label", ""))
        details["log_source"] = logs["source"].get("label", "")

        sshd = baseline.get("sshd") or {}
        ssh_port = (sshd.get("ports") or [None])[0]
        ssh_available = bool(args.ssh and sshd.get("state") == "active" and ssh_port and shutil.which("ssh"))
        if args.ssh and not ssh_available:
            skipped.append("SSH login checks: sshd not active or no detected port / ssh client")

        created_data = service_call("accounts.create", {
            "username": username, "shell": "/bin/bash", "password_mode": "generate",
            "public_key": first_pub,
        })
        created = True
        account = host.get_account(username)
        record("useradd + chpasswd + key import", account is not None and len(created_data.get("generated_password", "")) == 20 and created_data["key_added"])
        record("created account has login shell", created_data["account"]["ssh_shell"] and created_data["account"]["password_state"] == "set")
        key_path = os.path.join(account["home"], ".ssh", "authorized_keys")
        key_stat = os.stat(key_path)
        dir_stat = os.stat(os.path.dirname(key_path))
        record("authorized_keys and .ssh modes/ownership are safe",
               stat.S_IMODE(key_stat.st_mode) == 0o600 and stat.S_IMODE(dir_stat.st_mode) == 0o700
               and key_stat.st_uid == account["uid"] and dir_stat.st_uid == account["uid"])

        def try_ssh(key_file):
            command = [
                "ssh", "-i", key_file, "-p", str(ssh_port),
                "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
                "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "IdentitiesOnly=yes",
                "-o", "PreferredAuthentications=publickey", "-o", "ControlMaster=no",
                "-o", "ControlPath=none", "%s@127.0.0.1" % username, "id -un",
            ]
            try:
                return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15)
            except Exception as exc:
                return None

        if ssh_available:
            login = try_ssh(private_key)
            record("new public key can log in over SSH",
                   login is not None and login.returncode == 0 and login.stdout.decode("utf-8", "replace").strip() == username,
                   "" if login is None else login.stderr.decode("utf-8", "replace")[-160:])
        else:
            details["ssh_login"] = "skipped"

        service_call("keys.add", {"username": username, "public_key": second_pub})
        listing = service_call("keys.list", {"username": username})
        record("second public key is written and listed", len(listing["keys"]) == 2 and listing["can_edit"])
        second_fp = [k for k in listing["keys"] if k["comment"] == "ssh-center-smoke-2"][0]["fingerprint"]
        service_call("keys.remove", {"username": username, "fingerprint": second_fp})
        listing = service_call("keys.list", {"username": username})
        record("key removal updates authorized_keys", len(listing["keys"]) == 1)
        backups = service_call("keys.backups", {"username": username})
        record("key changes create backups", len(backups["items"]) >= 2, "backups=%d" % len(backups["items"]))
        two_key_backup = [item for item in backups["items"] if item["key_count"] == 2][0]
        service_call("keys.restore", {"username": username, "backup_id": two_key_backup["id"]})
        listing = service_call("keys.list", {"username": username})
        record("backup restore brings both keys back", len(listing["keys"]) == 2)

        locked = service_call("accounts.lock_password", {"username": username})
        record("password lock reaches /etc/shadow", locked["account"]["password_state"] == "locked" and host.shadow_hash(username).startswith("!"))
        if ssh_available:
            time.sleep(0.2)
            login_locked = try_ssh(private_key)
            record("password lock does not block public-key login", login_locked is not None and login_locked.returncode == 0 and login_locked.stdout.decode("utf-8", "replace").strip() == username, "" if login_locked is None else login_locked.stderr.decode("utf-8", "replace")[-160:])
        unlocked = service_call("accounts.unlock_password", {"username": username})
        record("password unlock reaches /etc/shadow", unlocked["account"]["password_state"] == "set" and not host.shadow_hash(username).startswith("!"))

        nologin = (host.shell_options().get("nologin") or [None])[0]
        record("system exposes a nologin shell", bool(nologin))
        disabled = service_call("accounts.set_shell", {"username": username, "shell": nologin})
        record("SSH login shell can be disabled", not disabled["account"]["ssh_shell"] and host.get_account(username)["shell"] == nologin)
        if ssh_available:
            time.sleep(0.3)
            denied = try_ssh(private_key)
            record("disabled login shell rejects new SSH sessions", denied is None or denied.returncode != 0)
        enabled = service_call("accounts.set_shell", {"username": username, "shell": "/bin/bash"})
        record("SSH login shell can be restored with its previous shell preselected", enabled["account"]["ssh_shell"] and enabled["account"]["previous_shell"] == "")
        if ssh_available:
            time.sleep(0.3)
            login2 = try_ssh(private_key)
            record("public key still logs in after restoring the shell", login2 is not None and login2.returncode == 0 and login2.stdout.decode("utf-8", "replace").strip() == username, "" if login2 is None else login2.stderr.decode("utf-8", "replace")[-160:])

        # The SSH checks start real sessions, so systemd-logind may keep a per-user
        # manager or (sd-pam) helper alive briefly. Stop only this test user's
        # leftover processes before exercising the delete path (the active-process
        # guard itself is covered by unit tests and intentionally blocks deletion).
        if shutil.which("loginctl"):
            subprocess.run(["loginctl", "terminate-user", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if shutil.which("pkill"):
            subprocess.run(["pkill", "-TERM", "-u", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.0)
        delete_data = None
        last_delete_error = ""
        for attempt in range(6):
            try:
                delete_data = service_call("accounts.delete", {"username": username, "remove_home": True, "confirm_username": username})
                break
            except AppError as exc:
                last_delete_error = exc.message
                if exc.code == "CONFLICT" and attempt < 5:
                    time.sleep(1.0)
                    continue
                raise
        if delete_data is None:
            raise AssertionError("account deletion was blocked: " + last_delete_error)
        account_removed = host.get_account(username) is None
        created = not account_removed
        record("account deletion removes passwd entry and home", account_removed and delete_data is not None and delete_data["home_removed"] and not os.path.exists(account["home"]))
        record("deletion keeps a key backup", bool(delete_data and delete_data["backup_created"]))

        audit = service_call("audit.list", {"page": 1, "page_size": 100})
        actions = [item["action"] for item in audit["items"]]
        record("audit trail contains the real mutations", all(name in actions for name in ("account.create", "key.add", "key.remove", "key.restore", "account.lock_password", "account.unlock_password", "account.set_shell", "account.delete")), "rows=%d" % audit["total"])
        audit_text = " ".join(item["message"] for item in audit["items"])
        record("audit text does not contain the generated password", created_data["generated_password"] not in audit_text)
    except Exception as exc:
        runtime_error = exc
        print("SMOKE FAILED: %s: %s" % (type(exc).__name__, exc))
        traceback.print_exc()
    finally:
        try:
            still = host.get_account(username) if username.startswith("sshcsmoke") else None
            if still is not None:
                print("Cleaning up test account %s ..." % username)
                subprocess.run(["pkill", "-KILL", "-u", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                time.sleep(0.3)
                subprocess.run(["userdel", "-r", "--", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if host.get_account(username) is not None:
                    subprocess.run(["userdel", "-f", "--", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                print("Test account cleaned up.")
            if username.startswith("sshcsmoke") and host.get_group(username) is not None:
                subprocess.run(["groupdel", "--", username], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            print("WARNING: cleanup of %s may be incomplete; remove it manually." % username)
            traceback.print_exc()
        shutil.rmtree(workdir, ignore_errors=True)

    hard_failed = bool(runtime_error is not None or not checks or any(not item["ok"] for item in checks))
    if skipped:
        for line in skipped:
            print("[SKIP] " + line)
    if hard_failed or (args.ssh and not ssh_available):
        print("Smoke result: FAILED or incomplete (%d checks)" % len(checks))
        return 1
    print("Smoke result: OK (%d checks%s)" % (len(checks), ", %d skipped" % len(skipped) if skipped else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())

