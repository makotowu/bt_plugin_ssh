# -*- coding: utf-8 -*-
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_DIR = os.path.dirname(os.path.dirname(HERE))
TOOLS_DIR = os.path.join(PLUGIN_DIR, "tools")
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

import release_notes as RN


CHANGELOG = """# 更新日志

## [Unreleased]
- 未发布内容

## [1.0.0] - 2026-12-30

### 新增
- 首个版本

### 修复
- 修复示例问题

## [0.9.0] - 2026-12-01
- 旧版本

[Unreleased]: https://example.com/compare/v0.9.0...HEAD
[1.0.0]: https://example.com/releases/tag/v1.0.0
"""


class ReleaseNotesTests(unittest.TestCase):
    def test_extract_changelog_section(self):
        section = RN.extract_changelog_section(CHANGELOG, "1.0.0")
        self.assertIn("### 新增", section)
        self.assertIn("- 首个版本", section)
        self.assertIn("- 修复示例问题", section)
        self.assertNotIn("未发布内容", section)
        self.assertNotIn("旧版本", section)
        self.assertNotIn("[1.0.0]:", section)
        older = RN.extract_changelog_section(CHANGELOG, "0.9.0")
        self.assertEqual(older, "- 旧版本")
        with self.assertRaises(ValueError):
            RN.extract_changelog_section(CHANGELOG, "2.0.0")
        with self.assertRaises(ValueError):
            RN.extract_changelog_section("## [1.0.0] - 2026-12-30\n", "1.0.0")

    def test_parse_commit_authors_dedupes_and_skips_bots(self):
        output = "\n".join([
            "a1\x1fAlice\x1falice@example.com",
            "a2\x1fAlice Two\x1falice@example.com",
            "a3\x1fBob\x1fbob@example.com",
            "a4\x1fdependabot[bot]\x1fdependabot[bot]@users.noreply.github.com",
            "a5\x1fGitHub Actions\x1fgithub-actions@github.com",
            "a6\x1fCarol\x1f123+carol@users.noreply.github.com",
        ])
        authors = RN.parse_commit_authors(output)
        self.assertEqual([item["email"] for item in authors], [
            "alice@example.com", "bob@example.com", "123+carol@users.noreply.github.com",
        ])
        self.assertEqual(authors[0]["commits"], ["a1", "a2"])

    def test_render_release_notes_with_contributors(self):
        section = RN.extract_changelog_section(CHANGELOG, "1.0.0")
        authors = RN.parse_commit_authors("\n".join([
            "a1\x1fAlice\x1falice@example.com",
            "a2\x1fBob\x1fbob@example.com",
            "a3\x1fCarol\x1f123+carol@users.noreply.github.com",
        ]))
        contributors = RN.resolve_contributors(
            authors, resolver=lambda author, sha: "alice" if author["name"] == "Alice" else "",
        )
        self.assertEqual(contributors, ["@alice", "@carol", "`Bob`"])
        notes = RN.render_release_notes(section, contributors, repo="makotowu/bt_plugin_ssh", tag="v1.0.0")
        self.assertIn("- 首个版本", notes)
        self.assertIn("## 贡献者", notes)
        self.assertIn("- @alice", notes)
        self.assertIn("- `Bob`", notes)
        self.assertIn("CHANGELOG.md", notes)


if __name__ == "__main__":
    unittest.main()
