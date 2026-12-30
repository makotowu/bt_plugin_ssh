# -*- coding: utf-8 -*-
"""Filesystem locations owned by the plugin."""
import os


class Paths(object):
    def __init__(self, plugin_dir=None, data_dir=None):
        if plugin_dir is None:
            plugin_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        self.plugin_dir = os.path.abspath(plugin_dir)
        self.data_dir = os.path.abspath(
            data_dir or os.environ.get("SSH_CENTER_DATA_DIR") or os.path.join(self.plugin_dir, "data")
        )
        self.static_dir = os.path.join(self.plugin_dir, "static")
        self.db_path = os.path.join(self.data_dir, "ssh_center.db")
        self.lock_path = os.path.join(self.data_dir, "mutation.lock")
        self.log_path = os.path.join(self.data_dir, "plugin.log")
        self.backups_dir = os.path.join(self.data_dir, "backups")
        self.key_backups_dir = os.path.join(self.backups_dir, "keys")
        self.tmp_dir = os.path.join(self.data_dir, "tmp")

    def ensure(self):
        for path in (self.data_dir, self.backups_dir, self.key_backups_dir, self.tmp_dir):
            if not os.path.isdir(path):
                os.makedirs(path, mode=0o700)
        for path in (self.data_dir, self.backups_dir, self.key_backups_dir, self.tmp_dir):
            try:
                os.chmod(path, 0o700)
            except OSError:
                pass

    def user_backup_dir(self, username):
        return os.path.join(self.key_backups_dir, username)

