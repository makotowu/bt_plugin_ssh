# -*- coding: utf-8 -*-
"""Small rotating error log. Never pass secrets, keys or raw password input."""
import os
import time


class PluginLog(object):
    def __init__(self, paths, max_bytes=1024 * 1024, keep=3):
        self.paths = paths
        self.max_bytes = max_bytes
        self.keep = keep

    def write(self, message):
        try:
            self.paths.ensure()
            line = "%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), str(message).replace("\r", " ").replace("\n", " "))
            if os.path.isfile(self.paths.log_path) and os.path.getsize(self.paths.log_path) >= self.max_bytes:
                self._rotate()
            fd = os.open(self.paths.log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, line.encode("utf-8", "replace"))
            finally:
                os.close(fd)
            try:
                os.chmod(self.paths.log_path, 0o600)
            except OSError:
                pass
        except Exception:
            pass

    def _rotate(self):
        for index in range(self.keep - 1, 0, -1):
            src = "%s.%d" % (self.paths.log_path, index)
            dst = "%s.%d" % (self.paths.log_path, index + 1)
            if os.path.exists(src):
                os.replace(src, dst)
        if os.path.exists(self.paths.log_path):
            os.replace(self.paths.log_path, self.paths.log_path + ".1")

