#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build GitHub Release notes from CHANGELOG.md and the release commits."""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request

LOGIN_RE = re.compile(r"^[A-Za-z0-9-]+$")
NOREPLY_RE = re.compile(r"^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$", re.I)


def extract_changelog_section(text, version):
    """Return the Markdown body under the heading for ``version``."""
    version = str(version or "").strip().lstrip("v")
    if not version:
        raise ValueError("version is required")
    heading = re.compile(r"^##\s+\[?v?" + re.escape(version) + r"\]?(?=\s|$|[-–—(])")
    lines = (text or "").splitlines()
    start = None
    for index, line in enumerate(lines):
        if line.startswith("## ") and heading.match(line):
            start = index + 1
            break
    if start is None:
        raise ValueError("CHANGELOG.md does not contain a section for version %s" % version)
    body = []
    for line in lines[start:]:
        if line.startswith("## "):
            break
        body.append(line)
    while body and not body[0].strip():
        body.pop(0)
    while body and not body[-1].strip():
        body.pop()
    # Keep-a-Changelog puts link reference definitions after the last section;
    # they are not release-note content.
    while body and re.match(r"^\[[^\]]+\]:\s+\S+", body[-1].strip()):
        body.pop()
        while body and not body[-1].strip():
            body.pop()
    if not body:
        raise ValueError("CHANGELOG.md section for version %s is empty" % version)
    return "\n".join(body)


def parse_commit_authors(output):
    """Deduplicate author entries from ``git log --format=%H%x1f%an%x1f%ae``."""
    authors = []
    by_email = {}
    for line in (output or "").splitlines():
        parts = line.split("\x1f")
        if len(parts) != 3:
            continue
        sha, name, email = (item.strip() for item in parts)
        if not sha or not name or not email:
            continue
        lowered = (name + " " + email).lower()
        if "[bot]" in lowered or "github-actions" in lowered:
            continue
        key = email.lower()
        entry = by_email.get(key)
        if entry is None:
            entry = {"name": name, "email": email, "commits": []}
            by_email[key] = entry
            authors.append(entry)
        entry["commits"].append(sha)
    return authors


def github_login_from_email(email):
    match = NOREPLY_RE.match(str(email or "").strip())
    if match:
        return match.group(1)
    return ""


def _api_login(repo, sha, token):
    url = "https://api.github.com/repos/%s/commits/%s" % (repo, sha)
    request = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "User-Agent": "ssh-center-release-notes",
        "X-GitHub-Api-Version": "2022-11-28",
    })
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.loads(response.read().decode("utf-8", "replace"))
    except Exception:
        return ""
    author = (payload or {}).get("author") or {}
    login = str(author.get("login") or "") if isinstance(author, dict) else ""
    return login if LOGIN_RE.match(login) else ""


def resolve_contributors(authors, token="", repo="", resolver=None):
    """Return display labels (GitHub @login when known, otherwise author name)."""
    labels = []
    seen = set()
    for author in authors or []:
        login = github_login_from_email(author.get("email"))
        if not login and resolver is not None:
            for sha in author.get("commits", [])[:3]:
                login = resolver(author, sha) or ""
                if login:
                    break
        if not login and token and repo:
            for sha in author.get("commits", [])[:3]:
                login = _api_login(repo, sha, token)
                if login:
                    break
        if login and LOGIN_RE.match(login):
            label = "@" + login
            key = ("login", login.lower())
            sort_key = ("0", login.lower())
        else:
            name = " ".join(str(author.get("name") or "unknown").split()).replace("`", "'")
            label = "`%s`" % (name or "unknown")
            key = ("name", str(author.get("email") or name).lower())
            sort_key = ("1", name.lower())
        if key in seen:
            continue
        seen.add(key)
        labels.append((sort_key, label))
    labels.sort(key=lambda item: item[0])
    return [label for _, label in labels]


def render_release_notes(section, contributors, repo="", tag=""):
    lines = [section.strip(), "", "## 贡献者", ""]
    if contributors:
        lines.append("感谢参与本版本贡献的开发者：")
        lines.append("")
        lines.extend("- " + label for label in contributors)
    else:
        lines.append("- 暂无记录")
    if repo and tag:
        lines.extend([
            "", "---", "",
            "完整变更记录见 [CHANGELOG.md](https://github.com/%s/blob/%s/CHANGELOG.md)。" % (repo, tag),
        ])
    return "\n".join(lines) + "\n"


def _run_git(args, repo_dir):
    return subprocess.run(
        ["git"] + list(args), cwd=repo_dir, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace",
    )


def previous_tag(repo_dir, tag):
    if not tag:
        return ""
    result = _run_git(["describe", "--tags", "--abbrev=0", "--match", "v*", tag + "^"], repo_dir)
    if result.returncode == 0:
        previous = result.stdout.strip()
        if previous and previous != tag:
            return previous
    return ""


def collect_authors(repo_dir, revision_range):
    result = _run_git(["log", "--no-merges", "--format=%H%x1f%an%x1f%ae", revision_range], repo_dir)
    if result.returncode != 0:
        raise RuntimeError("git log failed: %s" % (result.stderr or result.stdout or "unknown error").strip())
    return parse_commit_authors(result.stdout)


def build_notes(version, tag, changelog_path="CHANGELOG.md", repo_dir=".", repo="", token="", resolver=None):
    with open(changelog_path, "r", encoding="utf-8") as handle:
        section = extract_changelog_section(handle.read(), version)
    previous = previous_tag(repo_dir, tag)
    revision_range = ("%s..%s" % (previous, tag)) if previous else (tag or "HEAD")
    authors = collect_authors(repo_dir, revision_range)
    contributors = resolve_contributors(authors, token=token, repo=repo, resolver=resolver)
    return render_release_notes(section, contributors, repo=repo, tag=tag)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Generate GitHub Release notes from CHANGELOG.md and git history")
    parser.add_argument("--version", required=True)
    parser.add_argument("--tag", default="")
    parser.add_argument("--changelog", default="CHANGELOG.md")
    parser.add_argument("--repo-dir", default=".")
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    parser.add_argument("--token", default=os.environ.get("GITHUB_TOKEN", ""))
    parser.add_argument("--output", default="")
    args = parser.parse_args(argv)
    try:
        notes = build_notes(
            args.version, args.tag, changelog_path=args.changelog, repo_dir=args.repo_dir,
            repo=args.repo, token=args.token,
        )
    except Exception as exc:
        print("release notes failed: %s" % exc, file=sys.stderr)
        return 1
    if args.output:
        with open(args.output, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(notes)
    else:
        sys.stdout.write(notes)
    return 0


if __name__ == "__main__":
    sys.exit(main())
