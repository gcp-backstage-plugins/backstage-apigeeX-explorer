"""The attribute conditions written in docs/iam-permissions.md keep what binds the identity that publishes (#183).

Standard library only: the two `gcloud ... create-oidc` commands of the page are read as text.
"""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
PAGE = ROOT / "docs" / "iam-permissions.md"
# The environment that only the publish jobs of templates/gitlab-ci and templates/github-actions declare.
ENVIRONMENT = "apigee-explorer-publish"
GITHUB = "https://token.actions.githubusercontent.com/"
GITLAB = "https://gitlab.com"


def providers(text):
    """{issuer: (mapped attributes, condition)} of each provider command of the page."""
    found = {}
    for block in re.findall(r"^```sh\n(.*?)^```", text, re.M | re.S):
        for command in re.split(r"^(?=gcloud )", block, flags=re.M):
            issuer = re.search(r'--issuer-uri="([^"]+)"', command)
            if not issuer:
                continue
            mapping = re.search(r'--attribute-mapping="([^"]+)"', command)
            condition = re.search(r'--attribute-condition="([^"]+)"', command)
            names = {pair.split("=", 1)[0] for pair in mapping.group(1).split(",")} if mapping else set()
            found[issuer.group(1)] = (names, condition.group(1) if condition else "")
    return found


def terms(condition):
    return [term.strip() for term in condition.split("&&")]


class IamConditionsCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.providers = providers(PAGE.read_text(encoding="utf-8"))

    def test_both_providers_are_written(self):
        self.assertEqual(set(self.providers), {GITHUB, GITLAB})

    def test_each_condition_requires_the_publishing_environment(self):
        for issuer in (GITHUB, GITLAB):
            with self.subTest(issuer=issuer):
                mapped, condition = self.providers[issuer]
                self.assertIn(f"assertion.environment=='{ENVIRONMENT}'", terms(condition))
                self.assertIn("attribute.environment", mapped)

    def test_the_gitlab_condition_requires_the_pipeline_source(self):
        mapped, condition = self.providers[GITLAB]
        self.assertIn("assertion.pipeline_source in ['push','schedule','web']", terms(condition))
        self.assertIn("attribute.pipeline_source", mapped)

    def test_no_term_is_an_alternative(self):
        # `||` would make a required term optional.
        for _, condition in self.providers.values():
            self.assertNotIn("||", condition)


if __name__ == "__main__":
    unittest.main()
