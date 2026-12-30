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
    """{issuer: ({attribute: value}, condition)} of each provider command of the page."""
    found = {}
    for block in re.findall(r"^```sh\n(.*?)^```", text, re.M | re.S):
        block = "".join(line for line in block.splitlines(True) if not line.lstrip().startswith("#"))
        for command in re.split(r"^(?=gcloud )", block, flags=re.M):
            issuer = re.search(r'--issuer-uri="([^"]+)"', command)
            if not issuer:
                continue
            mapping = re.search(r'--attribute-mapping="([^"]+)"', command)
            condition = re.search(r'--attribute-condition="([^"]+)"', command)
            names = dict(pair.split("=", 1) for pair in mapping.group(1).split(",")) if mapping else {}
            found[issuer.group(1)] = (names, condition.group(1) if condition else "")
    return found


def terms(condition):
    return [term.strip() for term in condition.split("&&")]


# Every clause and every mapping, as written: one more, one less or one changed is a change to read.
EXPECTED = {
    GITHUB: (
        {
            "google.subject": "assertion.sub",
            "attribute.repository_owner_id": "assertion.repository_owner_id",
            "attribute.repository_id": "assertion.repository_id",
            "attribute.ref": "assertion.ref",
            "attribute.workflow_ref": "assertion.workflow_ref",
            "attribute.environment": "assertion.environment",
        },
        [
            "assertion.repository_owner_id=='<owner-id>'",
            "assertion.repository_id=='<repository-id>'",
            "assertion.ref=='refs/heads/main'",
            f"assertion.environment=='{ENVIRONMENT}'",
            "assertion.workflow_ref in ["
            "'<owner>/<repository>/.github/workflows/sync-spaces.yml@refs/heads/main', "
            "'<owner>/<repository>/.github/workflows/export-iac-state.yml@refs/heads/main']",
        ],
    ),
    GITLAB: (
        {
            "google.subject": "assertion.sub",
            "attribute.project_id": "assertion.project_id",
            "attribute.namespace_id": "assertion.namespace_id",
            "attribute.ref_type": "assertion.ref_type",
            "attribute.ref_protected": "assertion.ref_protected",
            "attribute.ref": "assertion.ref",
            "attribute.environment": "assertion.environment",
            "attribute.pipeline_source": "assertion.pipeline_source",
        },
        [
            "assertion.namespace_id=='<group-id>'",
            "assertion.project_id=='<project-id-number>'",
            "assertion.ref_type=='branch'",
            "assertion.ref_protected=='true'",
            "assertion.ref=='<default-branch>'",
            f"assertion.environment=='{ENVIRONMENT}'",
            "assertion.pipeline_source in ['push','schedule','web']",
        ],
    ),
}

COMMAND = 'gcloud x create-oidc p --issuer-uri="https://i.example.com" \\\n'


class ReaderCase(unittest.TestCase):
    def test_a_line_that_starts_with_a_hash_is_not_read(self):
        page = (
            "```sh\n"
            '# gcloud x create-oidc old --issuer-uri="https://old.example.com" --attribute-condition="a"\n'
            + COMMAND
            + '  # --attribute-condition="commented" \\\n'
            '  --attribute-condition="assertion.a==\'1\'"\n'
            "```\n"
        )
        self.assertEqual(providers(page), {"https://i.example.com": ({}, "assertion.a=='1'")})


class IamConditionsCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.providers = providers(PAGE.read_text(encoding="utf-8"))

    def test_both_providers_are_written(self):
        self.assertEqual(set(self.providers), {GITHUB, GITLAB})

    def test_every_clause_and_mapping_of_each_provider(self):
        for issuer, (mapping, clauses) in EXPECTED.items():
            with self.subTest(issuer=issuer):
                mapped, condition = self.providers[issuer]
                self.assertEqual(mapped, mapping)
                self.assertEqual(terms(condition), clauses)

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
