#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the distributable Baota plugin zip from runtime files only."""
import argparse
import hashlib
import json
import os
import sys
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(HERE)
REPO_DIR = PLUGIN_DIR

TOP_FILES = ["info.json", "install.sh", "icon.png", "index.html", "ssh_center_main.py", "README.md"]
RUNTIME_DIRS = ["sshcenter", "static"]
FORBIDDEN_PARTS = ("__pycache__", ".pyc", ".pyo", ".DS_Store", "data/", "tests/", "tools/", "docs/")


def collect_files(plugin_dir=None):
    plugin_dir = plugin_dir or PLUGIN_DIR
    files = []
    missing = []
    for name in TOP_FILES:
        path = os.path.join(plugin_dir, name)
        if not os.path.isfile(path) or os.path.islink(path):
            missing.append(name)
        else:
            files.append(name)
    for directory in RUNTIME_DIRS:
        base = os.path.join(plugin_dir, directory)
        if not os.path.isdir(base):
            missing.append(directory + "/")
            continue
        for current, dirs, names in os.walk(base):
            dirs[:] = sorted(name for name in dirs if name != "__pycache__")
            for name in sorted(names):
                if name.endswith((".pyc", ".pyo", ".map", ".DS_Store")):
                    continue
                path = os.path.join(current, name)
                if os.path.islink(path):
                    raise RuntimeError("refusing to package symlink: %s" % path)
                relative = os.path.relpath(path, plugin_dir).replace(os.sep, "/")
                files.append(relative)
    if missing:
        raise RuntimeError("missing required runtime files: %s" % ", ".join(missing))
    for relative in files:
        for part in FORBIDDEN_PARTS:
            if part.endswith("/") and relative.startswith(part):
                raise RuntimeError("forbidden path in package: %s" % relative)
            if not part.endswith("/") and part in relative.split("/"):
                raise RuntimeError("forbidden path in package: %s" % relative)
    return sorted(files)


def read_version(plugin_dir=None):
    plugin_dir = plugin_dir or PLUGIN_DIR
    with open(os.path.join(plugin_dir, "info.json"), "r", encoding="utf-8") as handle:
        info = json.load(handle)
    version = str(info.get("versions") or "").strip()
    if not version:
        raise RuntimeError("info.json has no versions field")
    return version


def build(output_dir=None, plugin_dir=None):
    plugin_dir = plugin_dir or PLUGIN_DIR
    output_dir = output_dir or os.path.join(REPO_DIR, "dist")
    version = read_version(plugin_dir)
    files = collect_files(plugin_dir)
    os.makedirs(output_dir, exist_ok=True)
    archive_name = "ssh_center-%s.zip" % version
    archive_path = os.path.join(output_dir, archive_name)
    temp_path = archive_path + ".tmp"
    try:
        with zipfile.ZipFile(temp_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for relative in files:
                source = os.path.join(plugin_dir, *relative.split("/"))
                info = zipfile.ZipInfo(relative, date_time=time.localtime(os.path.getmtime(source))[:6])
                info.compress_type = zipfile.ZIP_DEFLATED
                mode = 0o755 if relative == "install.sh" else 0o644
                info.external_attr = (0o100000 | mode) << 16
                with open(source, "rb") as handle:
                    archive.writestr(info, handle.read())
        os.replace(temp_path, archive_path)
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)
    with open(archive_path, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    checksum_path = archive_path + ".sha256"
    with open(checksum_path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write("%s  %s\n" % (digest, archive_name))
    return {"path": archive_path, "checksum_path": checksum_path, "sha256": digest, "files": files, "version": version}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the ssh_center Baota plugin archive")
    parser.add_argument("--output-dir", default=None, help="directory for the zip (default: <repo>/dist)")
    args = parser.parse_args(argv)
    result = build(args.output_dir)
    print("version: %s" % result["version"])
    print("files:   %d" % len(result["files"]))
    print("archive: %s" % result["path"])
    print("sha256:  %s" % result["sha256"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("build failed: %s" % exc, file=sys.stderr)
        sys.exit(1)
