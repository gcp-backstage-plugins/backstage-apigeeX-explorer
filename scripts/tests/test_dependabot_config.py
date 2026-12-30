"""Checks of .github/dependabot.yml against issue #9 and ADR 0006 (needs PyYAML, skipped without it).

Backstage packages move only with `yarn backstage-cli versions:bump`; every other npm update is grouped (minor and
patch); majors stay individual. Option names are those of the Dependabot options reference:
https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference
"""
import pathlib
import unittest

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None

CONFIG = pathlib.Path(__file__).resolve().parents[2] / ".github" / "dependabot.yml"


@unittest.skipUnless(yaml, "PyYAML not installed")
class DependabotCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = yaml.safe_load(CONFIG.read_text(encoding="utf-8"))
        cls.updates = {u["package-ecosystem"]: u for u in cls.config["updates"]}

    def test_version_2(self):
        self.assertEqual(self.config["version"], 2)

    def test_npm_and_actions_are_covered_at_the_root(self):
        for eco in ("npm", "github-actions"):
            self.assertEqual(self.updates[eco]["directory"], "/")
            self.assertEqual(self.updates[eco]["schedule"]["interval"], "weekly")

    def test_backstage_scopes_are_ignored(self):
        names = [i["dependency-name"] for i in self.updates["npm"]["ignore"]]
        self.assertIn("@backstage/*", names)
        self.assertIn("@backstage-community/*", names)
        for rule in self.updates["npm"]["ignore"]:
            # No `versions` or `update-types`: the scope is ignored whatever the update.
            self.assertEqual(set(rule), {"dependency-name"})

    def test_npm_minor_patch_are_grouped_for_every_package(self):
        group = self.updates["npm"]["groups"]["npm-minor-patch"]
        self.assertEqual(sorted(group["update-types"]), ["minor", "patch"])
        # A group of only `update-types` is not shown by the options reference: state the pattern.
        self.assertEqual(group["patterns"], ["*"])
        # Version updates only: security updates stay out of the group.
        self.assertNotEqual(group.get("applies-to"), "security-updates")

    def test_majors_are_not_grouped(self):
        group = self.updates["npm"]["groups"]["npm-minor-patch"]
        self.assertNotIn("major", group["update-types"])

    def test_actions_are_grouped(self):
        self.assertEqual(self.updates["github-actions"]["groups"]["actions"]["patterns"], ["*"])

    def test_cooldown_is_written_out(self):
        # docs/DECISIONS.md `deps.age-gate`: no delay before the first live version at the first adopter. Absent, the key
        # would mean 3 days; set it back with the gate of .yarnrc.yml.
        for eco in ("npm", "github-actions"):
            self.assertEqual(self.updates[eco]["cooldown"]["default-days"], 0)


if __name__ == "__main__":
    unittest.main()
