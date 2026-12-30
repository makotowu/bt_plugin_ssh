# -*- coding: utf-8 -*-
"""Operating-system adapter. Everything that touches the host lives here."""
import errno
import os
import secrets
import shutil
import stat
import subprocess
import tempfile
import time
from contextlib import contextmanager

from .errors import AppError

try:
    import grp
    import pwd
except ImportError:  # allows importing this module in unit tests on Windows
    grp = None
    pwd = None

CMD_SEARCH_PATH = "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/sbin:/usr/local/bin"
KEY_FILE_LIMIT = 1024 * 1024


class CmdResult(object):
    __slots__ = ("rc", "stdout", "stderr")

    def __init__(self, rc, stdout="", stderr=""):
        self.rc = rc
        self.stdout = stdout
        self.stderr = stderr


def _account_record(pw):
    return {
        "username": pw.pw_name,
        "uid": int(pw.pw_uid),
        "gid": int(pw.pw_gid),
        "gecos": pw.pw_gecos or "",
        "home": pw.pw_dir or "",
        "shell": pw.pw_shell or "",
    }


class RealHost(object):
    """Root-side implementation used inside the Baota panel process."""

    def __init__(self, paths):
        self.paths = paths

    # ---------- basic helpers ----------
    def now(self):
        return time.time()

    def timezone_info(self):
        now = time.time()
        local = time.localtime(now)
        isdst = bool(local.tm_isdst > 0)
        if isdst and time.daylight:
            offset = -time.altzone
        else:
            offset = -time.timezone
        name = getattr(local, "tm_zone", "") or (time.tzname[1] if isdst else time.tzname[0])
        return name, int(offset)

    def format_time(self, ts):
        return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(float(ts)))

    def resolve_command(self, name):
        if os.path.isabs(name):
            return name if os.path.isfile(name) and os.access(name, os.X_OK) else None
        search = (os.environ.get("PATH", "") + ":" + CMD_SEARCH_PATH).strip(":")
        return shutil.which(name, path=search)

    def command_exists(self, name):
        return self.resolve_command(name) is not None

    def run(self, argv, input_text=None, timeout=20):
        if not argv:
            raise AppError("INTERNAL", "内部命令为空")
        program = self.resolve_command(argv[0])
        if not program:
            raise AppError("UNSUPPORTED", "系统缺少命令：%s" % argv[0])
        command = [program] + list(argv[1:])
        env = dict(os.environ)
        env["LC_ALL"] = "C"
        env["LANG"] = "C"
        env["PATH"] = CMD_SEARCH_PATH + ":" + env.get("PATH", "")
        data = None
        if input_text is not None:
            data = input_text.encode("utf-8")
        try:
            proc = subprocess.run(
                command, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=timeout, env=env, close_fds=True,
            )
        except FileNotFoundError:
            raise AppError("UNSUPPORTED", "系统缺少命令：%s" % argv[0])
        except subprocess.TimeoutExpired:
            raise AppError("COMMAND_FAILED", "系统命令执行超时，请稍后重试")
        except OSError as exc:
            raise AppError("COMMAND_FAILED", "系统命令无法执行：%s" % exc.strerror)
        return CmdResult(
            proc.returncode,
            proc.stdout.decode("utf-8", "replace"),
            proc.stderr.decode("utf-8", "replace"),
        )

    # ---------- accounts ----------
    def list_accounts(self):
        return [_account_record(entry) for entry in pwd.getpwall()]

    def get_account(self, username):
        try:
            return _account_record(pwd.getpwnam(username))
        except KeyError:
            return None
    def get_group(self, name):
        try:
            group = grp.getgrnam(name)
            return {"name": group.gr_name, "gid": int(group.gr_gid)}
        except KeyError:
            return None

    def get_group_by_gid(self, gid):
        try:
            group = grp.getgrgid(int(gid))
            return {"name": group.gr_name, "gid": int(group.gr_gid)}
        except (KeyError, OverflowError, ValueError):
            return None

    def uid_min(self):
        value = None
        try:
            with open("/etc/login.defs", "r", encoding="utf-8", errors="replace") as handle:
                for line in handle:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    parts = line.split()
                    if len(parts) >= 2 and parts[0] == "UID_MIN":
                        value = int(parts[1])
                        break
        except (OSError, ValueError):
            pass
        if value is None or value < 1 or value > 65533:
            value = 1000
        return value

    def shadow_hash(self, username):
        try:
            handle = open("/etc/shadow", "r", encoding="utf-8", errors="replace")
        except (IOError, OSError) as exc:
            raise AppError("UNSUPPORTED", "无法读取系统密码状态（/etc/shadow）：%s" % (exc.strerror or "权限不足"))
        try:
            with handle:
                for line in handle:
                    if not line.startswith(username + ":"):
                        continue
                    parts = line.rstrip("\n").split(":")
                    if len(parts) < 2:
                        return None
                    return parts[1]
        except (IOError, OSError) as exc:
            raise AppError("UNSUPPORTED", "读取系统密码状态失败：%s" % (exc.strerror or "权限不足"))
        return None

    def shell_options(self):
        login = []
        try:
            with open("/etc/shells", "r", encoding="utf-8", errors="replace") as handle:
                for line in handle:
                    item = line.strip()
                    if item and item.startswith("/") and item not in login:
                        if os.path.isfile(item) and os.access(item, os.X_OK):
                            login.append(item)
        except OSError:
            pass
        if not login:
            for candidate in ("/bin/bash", "/bin/sh"):
                if os.path.isfile(candidate) and candidate not in login:
                    login.append(candidate)
        nologin = []
        for candidate in ("/usr/sbin/nologin", "/sbin/nologin", "/usr/bin/nologin", "/bin/false", "/usr/bin/false"):
            if os.path.isfile(candidate):
                nologin.append(candidate)
                break
        return {"login": login, "nologin": nologin, "all": login + nologin}

    # ---------- public key files ----------
    def _home_and_paths(self, account):
        home = account.get("home") or ""
        if not home or not os.path.isabs(home) or os.path.normpath(home) == "/":
            return None, None, None
        ssh_dir = os.path.join(home, ".ssh")
        key_file = os.path.join(ssh_dir, "authorized_keys")
        return home, ssh_dir, key_file

    def inspect_key_file(self, account):
        home, ssh_dir, key_file = self._home_and_paths(account)
        result = {
            "path": "~/.ssh/authorized_keys", "home": home or "", "exists": False,
            "text": "", "issues": [], "warnings": [], "key_dir_exists": False,
        }
        if not home:
            result["issues"].append("账号家目录无效，无法管理公钥")
            return result
        if not os.path.isdir(home):
            result["issues"].append("账号家目录不存在")
            return result
        uid = int(account.get("uid", -1))
        gid = int(account.get("gid", -1))
        try:
            dir_stat = os.lstat(ssh_dir)
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                return result
            result["issues"].append("无法检查 ~/.ssh：%s" % (exc.strerror or "未知错误"))
            return result
        result["key_dir_exists"] = True
        if stat.S_ISLNK(dir_stat.st_mode):
            result["issues"].append("~/.ssh 是符号链接，已拒绝写入")
            return result
        if not stat.S_ISDIR(dir_stat.st_mode):
            result["issues"].append("~/.ssh 不是目录，已拒绝写入")
            return result
        if dir_stat.st_uid not in (uid, 0):
            result["issues"].append("~/.ssh 的属主既不是目标用户也不是 root，已拒绝写入")
        if stat.S_IMODE(dir_stat.st_mode) != 0o700:
            result["warnings"].append("~/.ssh 权限为 %o，写入时会收敛为 700" % stat.S_IMODE(dir_stat.st_mode))
        try:
            file_stat = os.lstat(key_file)
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                return result
            result["issues"].append("无法检查 authorized_keys：%s" % (exc.strerror or "未知错误"))
            return result
        result["exists"] = True
        if stat.S_ISLNK(file_stat.st_mode):
            result["issues"].append("authorized_keys 是符号链接，已拒绝写入")
            return result
        if not stat.S_ISREG(file_stat.st_mode):
            result["issues"].append("authorized_keys 不是普通文件，已拒绝写入")
            return result
        if file_stat.st_uid not in (uid, 0):
            result["issues"].append("authorized_keys 的属主既不是目标用户也不是 root，已拒绝写入")
        if stat.S_IMODE(file_stat.st_mode) != 0o600:
            result["warnings"].append("authorized_keys 权限为 %o，写入时会收敛为 600" % stat.S_IMODE(file_stat.st_mode))
        if file_stat.st_size > KEY_FILE_LIMIT:
            result["issues"].append("authorized_keys 超过 1 MB，已拒绝读取和写入")
            return result
        if result["issues"]:
            return result
        try:
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(key_file, flags)
            try:
                if not stat.S_ISREG(os.fstat(fd).st_mode):
                    result["issues"].append("authorized_keys 不是普通文件，已拒绝读取")
                    return result
                chunks = []
                total = 0
                while True:
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > KEY_FILE_LIMIT:
                        result["issues"].append("authorized_keys 超过 1 MB，已拒绝读取和写入")
                        return result
                    chunks.append(chunk)
                result["text"] = b"".join(chunks).decode("utf-8", "replace")
            finally:
                os.close(fd)
        except OSError as exc:
            result["issues"].append("读取 authorized_keys 失败：%s" % (exc.strerror or "未知错误"))
        return result

    def write_key_file(self, account, text):
        # All writes are anchored to directory file descriptors opened with
        # O_NOFOLLOW, so a path swap to a symlink cannot redirect a root write.
        home, _, _ = self._home_and_paths(account)
        if not home:
            raise AppError("CONFLICT", "账号家目录无效，无法管理公钥")
        if not os.path.isdir(home):
            raise AppError("CONFLICT", "账号家目录不存在，无法管理公钥")
        uid = int(account.get("uid", -1))
        gid = int(account.get("gid", -1))
        nofollow = getattr(os, "O_NOFOLLOW", 0)
        directory_flag = getattr(os, "O_DIRECTORY", 0)
        home_fd = -1
        ssh_fd = -1
        fd = -1
        temp_name = ""
        try:
            try:
                home_fd = os.open(home, os.O_RDONLY | directory_flag)
            except OSError as exc:
                if exc.errno in (errno.ENOENT, errno.ENOTDIR):
                    raise AppError("CONFLICT", "账号家目录不存在或不是目录，无法管理公钥")
                raise
            created = False
            try:
                ssh_fd = os.open(".ssh", os.O_RDONLY | directory_flag | nofollow, dir_fd=home_fd)
            except OSError as exc:
                if exc.errno != errno.ENOENT:
                    raise AppError("CONFLICT", "~/.ssh 是符号链接或不是目录，已拒绝写入")
                try:
                    os.mkdir(".ssh", 0o700, dir_fd=home_fd)
                    created = True
                except OSError as mk_exc:
                    if mk_exc.errno != errno.EEXIST:
                        raise
                try:
                    ssh_fd = os.open(".ssh", os.O_RDONLY | directory_flag | nofollow, dir_fd=home_fd)
                except OSError:
                    raise AppError("CONFLICT", "~/.ssh 是符号链接或不是目录，已拒绝写入")
            dir_stat = os.fstat(ssh_fd)
            if not stat.S_ISDIR(dir_stat.st_mode):
                raise AppError("CONFLICT", "~/.ssh 不是目录，已拒绝写入")
            if dir_stat.st_uid not in (uid, 0):
                raise AppError("CONFLICT", "~/.ssh 的属主既不是目标用户也不是 root，已拒绝写入")
            if created:
                os.fchown(ssh_fd, uid, gid)
            os.fchmod(ssh_fd, 0o700)
            try:
                existing = os.stat("authorized_keys", dir_fd=ssh_fd, follow_symlinks=False)
            except OSError as exc:
                if exc.errno != errno.ENOENT:
                    raise
                existing = None
            if existing is not None:
                if not stat.S_ISREG(existing.st_mode):
                    raise AppError("CONFLICT", "authorized_keys 是符号链接或不是普通文件，已拒绝写入")
                if existing.st_uid not in (uid, 0):
                    raise AppError("CONFLICT", "authorized_keys 的属主异常，已拒绝写入")
            for _ in range(5):
                temp_name = ".authorized_keys." + secrets.token_hex(8)
                try:
                    fd = os.open(temp_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | nofollow, 0o600, dir_fd=ssh_fd)
                    break
                except FileExistsError:
                    temp_name = ""
            if fd == -1:
                raise AppError("COMMAND_FAILED", "无法在 ~/.ssh 中创建临时文件")
            os.fchmod(fd, 0o600)
            try:
                os.fchown(fd, uid, gid)
            except OSError:
                pass
            payload = text.encode("utf-8")
            while payload:
                written = os.write(fd, payload)
                if written <= 0:
                    raise OSError(errno.EIO, "写入失败")
                payload = payload[written:]
            os.fsync(fd)
            os.close(fd)
            fd = -1
            os.replace(temp_name, "authorized_keys", src_dir_fd=ssh_fd, dst_dir_fd=ssh_fd)
            temp_name = ""
            try:
                os.fsync(ssh_fd)
            except OSError:
                pass
        except AppError:
            raise
        except OSError as exc:
            raise AppError("COMMAND_FAILED", "写入 authorized_keys 失败：%s" % (exc.strerror or "未知错误"))
        finally:
            if fd != -1:
                try:
                    os.close(fd)
                except OSError:
                    pass
            if temp_name and ssh_fd != -1:
                try:
                    os.unlink(temp_name, dir_fd=ssh_fd)
                except OSError:
                    pass
            if ssh_fd != -1:
                try:
                    os.close(ssh_fd)
                except OSError:
                    pass
            if home_fd != -1:
                try:
                    os.close(home_fd)
                except OSError:
                    pass


    # ---------- plugin private files ----------
    def write_private_file(self, path, text):
        parent = os.path.dirname(path)
        if not os.path.isdir(parent):
            os.makedirs(parent, mode=0o700)
        fd, temp_path = tempfile.mkstemp(prefix=".tmp.", dir=parent)
        try:
            os.fchmod(fd, 0o600)
            payload = text.encode("utf-8")
            while payload:
                written = os.write(fd, payload)
                if written <= 0:
                    raise OSError(errno.EIO, "写入失败")
                payload = payload[written:]
            os.fsync(fd)
            os.close(fd)
            fd = -1
            os.replace(temp_path, path)
            temp_path = None
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
        except OSError as exc:
            raise AppError("COMMAND_FAILED", "写入插件数据失败：%s" % (exc.strerror or "未知错误"))
        finally:
            if fd != -1:
                try:
                    os.close(fd)
                except OSError:
                    pass
            if temp_path and os.path.exists(temp_path):
                try:
                    os.unlink(temp_path)
                except OSError:
                    pass

    def read_private_file(self, path, max_bytes=1024 * 1024):
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise AppError("COMMAND_FAILED", "读取插件数据失败：%s" % (exc.strerror or "未知错误"))
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > max_bytes:
                raise AppError("CONFLICT", "备份文件异常，无法读取")
            chunks = []
            total = 0
            while True:
                chunk = os.read(fd, 65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise AppError("CONFLICT", "备份文件异常，无法读取")
                chunks.append(chunk)
            return b"".join(chunks).decode("utf-8", "replace")
        except OSError as exc:
            raise AppError("COMMAND_FAILED", "读取插件数据失败：%s" % (exc.strerror or "未知错误"))
        finally:
            os.close(fd)

    def list_dir(self, path):
        try:
            return os.listdir(path)
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                return []
            raise AppError("COMMAND_FAILED", "读取目录失败：%s" % (exc.strerror or "未知错误"))

    def exists(self, path):
        return os.path.exists(path)

    def remove_file(self, path):
        try:
            os.remove(path)
        except OSError as exc:
            if exc.errno != errno.ENOENT:
                raise AppError("COMMAND_FAILED", "删除文件失败：%s" % (exc.strerror or "未知错误"))

    # ---------- ssh-keygen cross-check ----------
    def check_public_key_with_tool(self, line):
        if not self.command_exists("ssh-keygen"):
            raise AppError("UNSUPPORTED", "系统缺少 ssh-keygen，无法校验和读取 OpenSSH 公钥")
        self.paths.ensure()
        fd, temp_path = tempfile.mkstemp(prefix="keycheck.", dir=self.paths.tmp_dir)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write((line + "\n").encode("utf-8"))
            result = self.run(["ssh-keygen", "-l", "-f", temp_path], timeout=10)
            if result.rc != 0:
                raise AppError("VALIDATION_ERROR", "公钥格式校验失败，请确认是有效的 OpenSSH 公钥", {"field": "public_key"})
        finally:
            try:
                os.unlink(temp_path)
            except OSError:
                pass

    # ---------- serialization ----------
    @contextmanager
    def mutation_lock(self, lock_path, wait_seconds=5.0):
        import fcntl
        parent = os.path.dirname(lock_path)
        if not os.path.isdir(parent):
            os.makedirs(parent, mode=0o700)
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        deadline = time.time() + wait_seconds
        acquired = False
        try:
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    acquired = True
                    break
                except (IOError, OSError) as exc:
                    if exc.errno not in (errno.EACCES, errno.EAGAIN):
                        raise
                    if time.time() >= deadline:
                        raise AppError("BUSY", "另一个账号或公钥操作正在进行，请稍后重试")
                    time.sleep(0.1)
            yield
        finally:
            if acquired:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
            os.close(fd)
