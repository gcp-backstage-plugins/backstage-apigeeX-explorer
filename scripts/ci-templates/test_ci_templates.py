"""The CI templates (issue #68): their scripts run here, on synthetic data, against a fake bucket and a local git remote."""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

import jsonschema  # noqa: F401  (needed by the validator: fail loudly, never skip)
from ruamel.yaml import YAML

ROOT = pathlib.Path(__file__).resolve().parents[2]
CI = ROOT / "templates" / "ci"
EXAMPLES = ROOT / "schemas" / "examples"
INVENTORY = CI / "inventory.py"
FAKE_GCLOUD = pathlib.Path(__file__).with_name("fake_gcloud.py")


def schema(kind):
    return ROOT / "schemas" / f"{kind}.schema.json"


def run(args, **kwargs):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, **kwargs)


def check(kind, path, *extra):
    return run([sys.executable, INVENTORY, "check", kind, path, "--schema", schema(kind), *extra])


def kind_of(path):
    return "spaces" if path.name.startswith("spaces.") else "desired-state"


def desired(generated="2026-01-02T00:00:00Z", organization="my-org", environments=("dev",)):
    return {
        "schemaVersion": "1.1",
        "generatedAt": generated,
        "generator": "test",
        "organization": organization,
        "environments": [{"name": e} for e in environments],
    }


def spaces(*ids):
    return {"schemaVersion": "1.1", "spaces": [{"id": i, "title": i, "owner": "group:default/x"} for i in ids]}


class Temporary(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def write(self, name, document):
        path = self.tmp / name
        path.write_text(document if isinstance(document, str) else json.dumps(document))
        return path


class Verdicts(Temporary):
    def test_accepts_every_valid_example_of_the_contract(self):
        files = sorted((EXAMPLES / "valid").glob("*.json"))
        self.assertGreater(len(files), 3)
        for path in files:
            with self.subTest(path.name):
                done = check(kind_of(path), path)
                self.assertEqual(done.returncode, 0, done.stderr)

    def test_refuses_every_invalid_example_of_the_contract(self):
        files = sorted((EXAMPLES / "invalid").glob("*/*.json"))
        self.assertGreater(len(files), 40)
        for path in files:
            with self.subTest(path.name):
                done = check(kind_of(path), path)
                self.assertEqual(done.returncode, 1, done.stdout)
                self.assertIn("Refused:", done.stderr)

    def test_refuses_what_would_wipe_or_mislead(self):
        for name, kind, document, extra, why in [
            ("no space", "spaces", spaces(), [], "no Space"),
            ("no environment", "desired-state", desired(environments=()), [], "no environment"),
            ("future", "desired-state", desired("2999-01-01T00:00:00Z"), [], "future"),
            ("another organisation", "desired-state", desired(), ["--organization", "theirs"], "publishes"),
            ("not JSON", "spaces", "{", [], "not JSON"),
        ]:
            with self.subTest(name):
                done = check(kind, self.write("f.json", document), *extra)
                self.assertEqual(done.returncode, 1, done.stdout)
                self.assertIn(why, done.stderr)
        missing = check("spaces", self.tmp / "absent.json")
        self.assertIn("wrote nothing", missing.stderr)


class Bucket(Temporary):
    """publish-bucket.sh against a fake gcloud that keeps generations, as Cloud Storage does."""

    def setUp(self):
        super().setUp()
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        shutil.copy(FAKE_GCLOUD, bin_dir / "gcloud")
        os.chmod(bin_dir / "gcloud", 0o755)
        self.store = self.tmp / "store"
        self.store.mkdir()
        self.env = {**os.environ, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "FAKE_GCS": str(self.store)}

    def publish(self, kind, document, **env):
        path = self.write("new.json", document)
        return run(["bash", CI / "publish-bucket.sh", kind, path, "gs://<bucket>/o.json"], env={**self.env, **env})

    def published(self):
        path = self.store / "object"
        return json.loads(path.read_text()) if path.exists() else None

    def generation(self):
        path = self.store / "generation"
        return int(path.read_text()) if path.exists() else 0

    def test_publishes_once_and_not_again_when_nothing_changed(self):
        self.assertEqual(self.publish("spaces", spaces("a")).returncode, 0)
        again = self.publish("spaces", spaces("a"))
        self.assertEqual((again.returncode, self.generation()), (0, 1), again.stderr)
        self.assertIn("Nothing changed", again.stdout)
        self.assertEqual(self.publish("spaces", spaces("a", "b")).returncode, 0)
        self.assertEqual(self.generation(), 2)

    def test_never_replaces_a_newer_or_foreign_desired_state(self):
        self.publish("desired-state", desired("2026-01-02T00:00:00Z"))
        for document in (desired("2026-01-01T00:00:00Z"), desired("2026-01-03T00:00:00Z", "theirs")):
            done = self.publish("desired-state", document)
            self.assertEqual(done.returncode, 1, done.stdout)
        self.assertEqual((self.generation(), self.published()["generatedAt"]), (1, "2026-01-02T00:00:00Z"))
        self.assertEqual(self.publish("desired-state", desired("2026-01-03T00:00:00Z")).returncode, 0)

    def test_replaces_a_published_file_that_cannot_be_read(self):
        (self.store / "object").write_text("{")
        (self.store / "generation").write_text("4")
        self.assertEqual(self.publish("desired-state", desired()).returncode, 0)
        self.assertEqual(self.generation(), 5)

    def test_keeps_the_last_one_when_the_object_cannot_be_looked_at(self):
        self.publish("spaces", spaces("a"))
        done = self.publish("spaces", spaces("b"), FAKE_GCS_DESCRIBE_FAILS="1")
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(self.published(), spaces("a"))
        self.assertIn("permission", done.stderr)

    def test_keeps_the_change_made_between_the_read_and_the_upload(self):
        self.publish("spaces", spaces("a"))
        done = self.publish("spaces", spaces("b"), FAKE_GCS_RACE=json.dumps(spaces("other")))
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(self.published(), spaces("other"))


class Git(Temporary):
    def setUp(self):
        super().setUp()
        self.env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}
        self.remote = self.tmp / "remote.git"
        self.git("init", "--quiet", "--bare", "-b", "main", self.remote)
        self.clone = self.tmp / "clone"
        self.git("clone", "--quiet", self.remote, self.clone)
        self.git("-C", self.clone, "-c", "user.name=t", "-c", "user.email=t@example.com",
                 "commit", "--quiet", "--allow-empty", "-m", "start")
        self.git("-C", self.clone, "push", "--quiet", "origin", "HEAD:main")

    def git(self, *args):
        done = run(["git", *args], env=self.env)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout

    def publish(self, document, path="inventory/spaces.json"):
        file = self.write("new.json", document)
        return run(["bash", CI / "publish-git.sh", "spaces", file, path, "main"], cwd=self.clone, env=self.env)

    def test_commits_once_to_the_path_only(self):
        self.assertEqual(self.publish(spaces("a")).returncode, 0)
        self.assertEqual(self.publish(spaces("a")).returncode, 0)
        log = self.git("-C", self.remote, "log", "--format=%s", "main")
        self.assertEqual(log.count("Publish inventory/spaces.json"), 1)
        files = self.git("-C", self.remote, "ls-tree", "-r", "--name-only", "main")
        self.assertEqual(files.split(), ["inventory/spaces.json"])

    def test_fails_without_a_force_when_the_push_is_refused(self):
        hook = self.remote / "hooks" / "pre-receive"
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        done = self.publish(spaces("a"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("could not be pushed", done.stderr)
        self.assertNotIn("Publish", self.git("-C", self.remote, "log", "--format=%s", "main"))

    def test_refuses_a_path_outside_the_repository(self):
        self.assertEqual(self.publish(spaces("a"), "../spaces.json").returncode, 2)


def gitlab(*names):
    """The jobs of the included files, merged as `include` and `extends` merge them: mappings deeply, the rest replaced."""

    def merge(a, b):
        if isinstance(a, dict) and isinstance(b, dict):
            return {key: merge(a.get(key), b[key]) if key in b else a[key] for key in {**a, **b}}
        return b

    whole = {}
    for name in names:
        whole = merge(whole, YAML(typ="safe").load((ROOT / "templates" / "gitlab-ci" / name).read_text()))

    def extended(job):
        parent = job.get("extends")
        return merge(extended(whole[parent]), {k: v for k, v in job.items() if k != "extends"}) if parent else job

    return whole, {name: extended(job) for name, job in whole.items() if isinstance(job, dict) and "script" in job}


class Schemas(unittest.TestCase):
    def test_passes_the_schema_gitlab_publishes(self):
        # check-jsonschema carries the schema of GitLab (app/assets/javascripts/editor/schema/ci.json).
        files = sorted((ROOT / "templates" / "gitlab-ci").glob("*.yml"))
        self.assertEqual(len(files), 3)
        done = run([sys.executable, "-m", "check_jsonschema", "--builtin-schema", "vendor.gitlab-ci", *files])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


class GitLab(Temporary):
    """Every script line of the jobs, run in order, as a runner would."""

    def setUp(self):
        super().setUp()
        self.work = self.tmp / "project"
        kit = self.work / "apigee-explorer"
        shutil.copytree(CI, kit / "ci")
        shutil.copytree(ROOT / "schemas", kit / "schemas")
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        shutil.copy(FAKE_GCLOUD, bin_dir / "gcloud")
        os.chmod(bin_dir / "gcloud", 0o755)
        (self.tmp / "store").mkdir()
        (self.tmp / "builds").mkdir()
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{pathlib.Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}",
            "FAKE_GCS": str(self.tmp / "store"),
            "CI_BUILDS_DIR": str(self.tmp / "builds"),
            "GCP_ID_TOKEN": "an-id-token",
            "APIGEE_ORGANIZATION": "my-org",
            "INVENTORY_BUCKET": "b",
            "INVENTORY_WIF_PROVIDER": "projects/<number>/locations/global/workloadIdentityPools/p/providers/q",
        }

    def job(self, name, jobs, variables):
        job = jobs[name]
        lines = ["set -e", *job.get("before_script", []), *job["script"]]
        done = run(["bash", "-c", "\n".join(lines)], cwd=self.work, env={**self.env, **variables})
        run(["bash", "-c", "\n".join(job.get("after_script", []) or ["true"])], cwd=self.work, env={**self.env, **variables})
        return done

    def adapter(self, kind, example):
        path = self.work / "apigee-explorer" / "ci" / f"adapter-{kind}.sh"
        path.write_text(f'#!/usr/bin/env bash\ncp "{example}" "$OUTPUT"\n')

    def test_stops_at_an_adapter_step_left_empty(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        for name in ("export spaces", "export desired state"):
            done = self.job(name, jobs, whole["variables"])
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("README", done.stderr)

    def test_exports_checks_and_publishes_to_the_bucket_and_leaves_no_token(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        self.adapter("spaces", EXAMPLES / "valid" / "spaces.full.json")
        for name in ("export spaces", "publish spaces"):
            done = self.job(name, jobs, whole["variables"])
            self.assertEqual(done.returncode, 0, f"{name}: {done.stderr}")
        self.assertIn('"space-a"', (self.tmp / "store" / "object").read_text())
        self.assertEqual(list((self.tmp / "builds").iterdir()), [])

    def test_fails_the_check_of_an_invalid_export(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        bad = EXAMPLES / "invalid" / "semantic" / "spaces.duplicate-space-id.json"
        self.adapter("spaces", bad)
        self.assertEqual(self.job("export spaces", jobs, whole["variables"]).returncode, 0)
        # The check job installs the validator first: here it is already installed.
        jobs["check spaces"].pop("before_script")
        done = self.job("check spaces", jobs, whole["variables"])
        self.assertEqual(done.returncode, 1, done.stdout)
        # A job that needs a failed one does not start: publication needs the check.
        self.assertIn("check spaces", jobs["publish spaces"]["needs"])
        self.assertIn("check desired state", jobs["publish desired state"]["needs"])

    def test_pins_every_image_and_publishes_from_the_protected_default_branch_only(self):
        for publisher in ("publish-bucket.gitlab-ci.yml", "publish-commit.gitlab-ci.yml"):
            _, jobs = gitlab("apigee-explorer.gitlab-ci.yml", publisher)
            self.assertEqual(len(jobs), 6)
            for name, job in jobs.items():
                with self.subTest(f"{publisher} {name}"):
                    self.assertRegex(job["image"], "@sha256:[0-9a-f]{64}$")
                    self.assertEqual(len(job["rules"]), 1)
                    self.assertIn("CI_COMMIT_REF_PROTECTED", job["rules"][0]["if"])
                    self.assertIn("CI_DEFAULT_BRANCH", job["rules"][0]["if"])
                    self.assertEqual("id_tokens" in job, name.startswith("publish") and "bucket" in publisher)


def workflow(name):
    return YAML(typ="safe").load((ROOT / "templates" / "github-actions" / name).read_text())


WORKFLOWS = {"sync-spaces.yml": "spaces", "export-iac-state.yml": "desired-state"}


class GitHubLint(unittest.TestCase):
    def test_pins_actions_and_grants_each_job_only_what_it_needs(self):
        for name in WORKFLOWS:
            flow = workflow(name)
            self.assertEqual(flow["permissions"], {})
            jobs = flow["jobs"]
            self.assertEqual(jobs["export"]["permissions"], {"contents": "read"})
            self.assertEqual(jobs["publish-bucket"]["permissions"], {"contents": "read", "id-token": "write"})
            self.assertEqual(jobs["publish-commit"]["permissions"], {"contents": "write"})
            for job_name, job in jobs.items():
                with self.subTest(f"{name} {job_name}"):
                    self.assertIn("timeout-minutes", job)
                    if job_name != "export":
                        self.assertEqual(job["needs"], "export")
                    for step in job["steps"]:
                        if "uses" in step:
                            self.assertRegex(step["uses"], "@[0-9a-f]{40}$")
                        # Nothing of the event or of a variable is pasted into a script.
                        self.assertNotIn("${{", step.get("run", ""))

    def test_passes_zizmor(self):
        files = sorted((ROOT / "templates" / "github-actions").glob("*.yml"))
        self.assertEqual(len(files), 2)
        zizmor = pathlib.Path(sys.executable).with_name("zizmor")
        done = run([zizmor, "--offline", *files])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


class GitHub(Temporary):
    """Every `run` script of the jobs, on a copy of the kit, with the variables a repository would set."""

    def setUp(self):
        super().setUp()
        self.work = self.tmp / "repository"
        kit = self.work / "apigee-explorer"
        shutil.copytree(CI, kit / "ci")
        shutil.copytree(ROOT / "schemas", kit / "schemas")
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        shutil.copy(FAKE_GCLOUD, bin_dir / "gcloud")
        os.chmod(bin_dir / "gcloud", 0o755)
        (self.tmp / "store").mkdir()
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "FAKE_GCS": str(self.tmp / "store"),
            "RUNNER_TEMP": str(self.tmp),
            "APIGEE_EXPLORER_DIR": "apigee-explorer",
            "TARGET": "inventory/file.json",
            "APIGEE_ORGANIZATION": "my-org",
            "INVENTORY_BUCKET": "<bucket>",
            "INVENTORY_BRANCH": "main",
        }

    def step(self, flow, job, name, **env):
        step = next(s for s in flow["jobs"][job]["steps"] if s.get("name", "").startswith(name))
        # Every variable a step declares is given here: a new one must be added to this test.
        for key in step.get("env", {}):
            self.assertIn(key, {**self.env, **env})
        return run(["bash", "-e", "-c", step["run"]], cwd=self.work, env={**self.env, **env})

    def test_runs_export_check_and_publication(self):
        for name, kind in WORKFLOWS.items():
            with self.subTest(name):
                flow = workflow(name)
                adapter = self.work / "apigee-explorer" / "ci" / f"adapter-{kind}.sh"
                empty = self.step(flow, "export", "Export", OUTPUT=f"{kind}.json")
                self.assertNotEqual(empty.returncode, 0)
                adapter.write_text(f'cp "{EXAMPLES / "valid" / f"{kind}.full.json"}" "$OUTPUT"\n')
                self.assertEqual(self.step(flow, "export", "Export", OUTPUT=f"{kind}.json").returncode, 0)
                # The install line needs the network: the validator of these tests stands for the one it installs.
                script = next(s for s in flow["jobs"]["export"]["steps"] if s.get("name") == "Check")["run"]
                lines = script.replace('python3 -m venv "$RUNNER_TEMP/check"\n', "")
                lines = "\n".join(line for line in lines.splitlines() if "pip\" install" not in line)
                lines = lines.replace('"$RUNNER_TEMP/check/bin/python"', sys.executable)
                checked = run(["bash", "-e", "-c", lines], cwd=self.work, env=self.env)
                self.assertEqual(checked.returncode, 0, checked.stderr)
                wrong = run(
                    ["bash", "-e", "-c", lines],
                    cwd=self.work,
                    env={**self.env, "APIGEE_ORGANIZATION": "theirs"},
                )
                self.assertEqual(wrong.returncode, 0 if kind == "spaces" else 1)
                shutil.rmtree(self.tmp / "store")
                (self.tmp / "store").mkdir()
                for _ in range(2):
                    done = self.step(flow, "publish-bucket", "Publish")
                    self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual((self.tmp / "store" / "generation").read_text(), "1")


if __name__ == "__main__":
    unittest.main()
