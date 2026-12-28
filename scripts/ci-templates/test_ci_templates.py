"""The CI templates (issue #68): their scripts run here, on synthetic data, against a fake bucket and a local git remote."""
import datetime
import json
import os
import pathlib
import shutil
import string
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
    if kind == "desired-state" and not extra:
        extra = ["--organization", "my-org"]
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


def git(*args, cwd=None):
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}
    done = run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=cwd, env=env)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def repository(tmp, work):
    """`work` becomes a clone with one commit on `main`; gives the variables that say what is published from."""
    remote = tmp / "origin.git"
    git("init", "--quiet", "--bare", "-b", "main", remote)
    work.mkdir(exist_ok=True)
    git("init", "--quiet", "-b", "main", cwd=work)
    git("remote", "add", "origin", remote, cwd=work)
    git("commit", "--quiet", "--allow-empty", "-m", "start", cwd=work)
    git("push", "--quiet", "origin", "HEAD:main", cwd=work)
    return {"SOURCE_BRANCH": "main", "SOURCE_COMMIT": git("rev-parse", "HEAD", cwd=work)}


def move_branch(tmp, path="other.txt", text="x"):
    """Somebody else pushes to the branch."""
    other = tmp / f"other-{len(list(tmp.iterdir()))}"
    git("clone", "--quiet", tmp / "origin.git", other)
    (other / path).parent.mkdir(parents=True, exist_ok=True)
    (other / path).write_text(text)
    git("add", "-A", cwd=other)
    git("commit", "--quiet", "-m", "moved", cwd=other)
    git("push", "--quiet", "origin", "HEAD:main", cwd=other)


def stamped(document, at):
    return {**document, "extensions": {"apigeeExplorerCi": {"exportedAt": at}}}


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
        self.work = self.tmp / "work"
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "FAKE_GCS": str(self.store),
            **repository(self.tmp, self.work),
        }

    def publish(self, kind, document, **env):
        path = self.write("new.json", document)
        return run(
            ["bash", CI / "publish-bucket.sh", kind, path, "gs://<bucket>/o.json"],
            env={**self.env, **env},
            cwd=self.work,
        )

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

    def test_publishes_only_from_the_present_commit_of_the_branch(self):
        self.publish("spaces", spaces("a"))
        move_branch(self.tmp)
        done = self.publish("spaces", spaces("b"))
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("main has moved", done.stderr)
        self.assertEqual(self.published(), spaces("a"))

    def test_fails_without_the_branch_and_the_commit(self):
        for name in ("SOURCE_BRANCH", "SOURCE_COMMIT"):
            done = self.publish("spaces", spaces("a"), **{name: ""})
            self.assertNotEqual(done.returncode, 0)
            self.assertIn(name, done.stderr)
        self.assertIsNone(self.published())

    def test_never_replaces_the_spaces_of_a_later_export(self):
        self.publish("spaces", stamped(spaces("a"), 200))
        for older in (stamped(spaces("b"), 100), spaces("b")):
            done = self.publish("spaces", older)
            self.assertEqual(done.returncode, 1, done.stdout)
            self.assertIn("more recent export", done.stderr)
        # Without a change, a later export still says when it was made: an earlier one retried then loses.
        again = self.publish("spaces", stamped(spaces("a"), 300))
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.published(), stamped(spaces("a"), 300))
        self.assertEqual(self.publish("spaces", stamped(spaces("b"), 250)).returncode, 1)
        self.assertIn("Nothing changed", self.publish("spaces", stamped(spaces("a"), 250)).stdout)
        # Of the same export time, a change is published.
        self.assertEqual(self.publish("spaces", stamped(spaces("b"), 300)).returncode, 0)
        self.assertEqual(self.published(), stamped(spaces("b"), 300))

    def test_publishes_where_only_gcloud_brings_python(self):
        only = self.tmp / "only"
        only.mkdir()
        for tool in ("bash", "git", "mktemp", "cat", "dirname"):
            (only / tool).symlink_to(shutil.which(tool))
        # The script tidies its own temporary directory: here it stays under self.tmp, which the test removes.
        (only / "rm").write_text(f"#!{shutil.which('bash')}\nexit 0\n")
        (only / "rm").chmod(0o755)
        fake = only / "gcloud"
        fake.write_text(FAKE_GCLOUD.read_text().replace("#!/usr/bin/env python3", f"#!{sys.executable}"))
        fake.chmod(0o755)
        done = self.publish(
            "spaces", spaces("a"), PATH=str(only), FAKE_PYTHON=sys.executable, TMPDIR=str(self.tmp)
        )
        self.assertEqual(done.returncode, 0, done.stderr)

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
        self.env["SOURCE_BRANCH"] = "main"
        self.env["SOURCE_COMMIT"] = self.git("-C", self.clone, "rev-parse", "HEAD").strip()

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
        self.assertEqual(log.count("Publish inventory/spaces.json [skip ci]"), 1)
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

    def other(self, path, text):
        clone = self.tmp / f"other-{path.replace('/', '-')}"
        self.git("clone", "--quiet", self.remote, clone)
        (clone / path).parent.mkdir(parents=True, exist_ok=True)
        (clone / path).write_text(text)
        self.git("-C", clone, "add", "-A")
        self.git("-C", clone, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "other")
        self.git("-C", clone, "push", "--quiet", "origin", "HEAD:main")

    def test_refuses_an_export_of_a_commit_the_branch_has_left(self):
        self.other("main.tf", "changed")
        done = self.publish(spaces("a"))
        self.assertEqual(done.returncode, 1)
        self.assertIn("main has moved", done.stderr)

    def test_refuses_when_anything_else_than_the_published_files_moved(self):
        self.other("main.tf", "changed")
        self.env["PUBLISHED_PATHS"] = "inventory/spaces.json inventory/state.json"
        self.assertEqual(self.publish(spaces("a")).returncode, 1)

    def test_lets_the_other_publication_of_the_same_commit_through(self):
        self.assertEqual(self.publish(spaces("a")).returncode, 0)
        env = {**self.env, "PUBLISHED_PATHS": "inventory/spaces.json inventory/state.json"}
        file = self.write("state.json", desired())
        done = run(
            ["bash", CI / "publish-git.sh", "desired-state", file, "inventory/state.json", "main"],
            cwd=self.clone,
            env=env,
        )
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_reads_again_and_never_overwrites_what_was_pushed_meanwhile(self):
        # Somebody pushes between the read of the branch and the push that follows.
        hook = self.clone / ".git" / "hooks" / "post-commit"
        other = self.tmp / "racer"
        self.git("clone", "--quiet", self.remote, other)
        hook.write_text(
            "#!/bin/sh\n"
            f'[ -e "{self.tmp}/raced" ] && exit 0\n'
            f'touch "{self.tmp}/raced"\n'
            "unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE\n"
            f'mkdir -p "{other}/inventory"\n'
            f'echo "{{}}" > "{other}/inventory/state.json"\n'
            f'git -C "{other}" add -A\n'
            f'git -C "{other}" -c user.name=t -c user.email=t@example.com commit --quiet -m racer\n'
            f'git -C "{other}" push --quiet --no-verify origin HEAD:main\n'
        )
        hook.chmod(0o755)
        self.env["PUBLISHED_PATHS"] = "inventory/spaces.json inventory/state.json"
        done = self.publish(spaces("a"))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("attempt 1 of 3", done.stderr)
        log = self.git("-C", self.remote, "log", "--format=%s", "main")
        self.assertIn("racer", log)
        self.assertIn("Publish inventory/spaces.json", log)

    def test_keeps_what_is_published_when_the_check_refuses(self):
        self.assertEqual(self.publish(stamped(spaces("a"), 200)).returncode, 0)
        self.env["SOURCE_COMMIT"] = self.git("-C", self.remote, "rev-parse", "main").strip()
        self.assertEqual(self.publish(stamped(spaces("b"), 100)).returncode, 1)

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


class Readme(unittest.TestCase):
    def test_names_only_the_stages_and_jobs_the_files_have(self):
        whole, _ = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        other, _ = gitlab("apigee-explorer.gitlab-ci.yml", "publish-commit.gitlab-ci.yml")
        known = {*whole, *other, *whole["stages"], "apigee-explorer-publish"}
        readme = (ROOT / "templates" / "gitlab-ci" / "README.md").read_text()
        named = set()
        for piece in readme.split("`")[1::2]:
            if "/" in piece or piece.endswith(".yml") or "\n" in piece:
                continue
            bare = piece.lstrip(".")
            if bare in ("export", "check", "publish") or bare.startswith("apigee-explorer"):
                named.add(piece)
        self.assertEqual(sorted(named - known), [])
        for stage in whole["stages"]:
            self.assertIn(f"`{stage}`", readme)
        self.assertIn("replaces", readme.split("stages")[1][:300])


class Limits(Temporary):
    def test_refuses_a_file_over_the_limit_of_the_plugin(self):
        document = spaces("a")
        document["extensions"] = {"big": "x" * (10 * 1024 * 1024)}
        done = check("spaces", self.write("big.json", document))
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("10 MB", done.stderr)

    def test_allows_five_minutes_of_clock_difference_and_no_more(self):
        now = datetime.datetime.now(datetime.timezone.utc)
        for minutes, code in ((4, 0), (7, 1)):
            later = now + datetime.timedelta(minutes=minutes)
            text = later.strftime("%Y-%m-%dT%H:%M:%SZ")
            done = check("desired-state", self.write("d.json", desired(text)))
            self.assertEqual(done.returncode, code, f"{minutes} {done.stderr}")
            done = check("spaces", self.write("s.json", stamped(spaces("a"), int(later.timestamp()))))
            self.assertEqual(done.returncode, code, f"{minutes} {done.stderr}")

    def test_publishes_a_desired_state_of_the_same_time_that_differs(self):
        published = self.write("old.json", desired())
        new = self.write("new.json", desired(environments=("dev", "prod")))
        done = run([sys.executable, INVENTORY, "newer", "desired-state", new, published])
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_is_not_held_by_a_published_time_that_is_in_the_future(self):
        published = self.write("old.json", stamped(spaces("a"), 99_999_999_999))
        new = self.write("new.json", stamped(spaces("b"), 100))
        done = run([sys.executable, INVENTORY, "newer", "spaces", new, published])
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_refuses_a_desired_state_when_no_organisation_is_given(self):
        for extra in (["--organization", ""], ["--organization", " "]):
            done = check("desired-state", self.write("d.json", desired()), *extra)
            self.assertEqual(done.returncode, 1, done.stdout)
            self.assertIn("APIGEE_ORGANIZATION", done.stderr)

    def test_stamps_the_spaces_with_the_time_of_their_export(self):
        path = self.write("s.json", spaces("a"))
        done = run([sys.executable, INVENTORY, "stamp", path, "--at", "123"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads(path.read_text()), stamped(spaces("a"), 123))
        self.assertEqual(check("spaces", path).returncode, 0)
        for wrong in ("", "soon"):
            self.assertEqual(run([sys.executable, INVENTORY, "stamp", path, "--at", wrong]).returncode, 1)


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
        commit = repository(self.tmp, self.work)
        self.env.update(CI_COMMIT_SHA=commit["SOURCE_COMMIT"], CI_DEFAULT_BRANCH="main")

    def job(self, name, jobs, variables):
        job = jobs[name]
        variables = {**variables, **job.get("variables", {})}
        # GitLab expands a variable that names others, predefined or of the pipeline, before the job starts.
        known = {**self.env, **{k: v for k, v in variables.items() if "$" not in str(v)}}
        variables = {k: string.Template(str(v)).safe_substitute(known) for k, v in variables.items()}
        lines = ["set -e", *job.get("before_script", []), *job["script"]]
        done = run(["bash", "-c", "\n".join(lines)], cwd=self.work, env={**self.env, **variables})
        run(["bash", "-c", "\n".join(job.get("after_script", []) or ["true"])], cwd=self.work, env={**self.env, **variables})
        return done

    def adapter(self, kind, example):
        path = self.work / "apigee-explorer" / "ci" / f"adapter-{kind}.sh"
        path.write_text(f'#!/usr/bin/env bash\ncp "{example}" "$OUTPUT"\n')

    def test_stops_at_an_adapter_step_left_empty(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        for name in ("apigee-explorer-export-spaces", "apigee-explorer-export-desired-state"):
            done = self.job(name, jobs, whole["variables"])
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("README", done.stderr)

    def test_exports_checks_and_publishes_to_the_bucket_and_leaves_no_token(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        self.adapter("spaces", EXAMPLES / "valid" / "spaces.full.json")
        jobs["apigee-explorer-check-spaces"].pop("before_script")
        for name in ("apigee-explorer-export-spaces", "apigee-explorer-check-spaces", "apigee-explorer-publish-spaces"):
            done = self.job(name, jobs, whole["variables"])
            self.assertEqual(done.returncode, 0, f"{name}: {done.stderr}")
        published = json.loads((self.tmp / "store" / "object").read_text())
        self.assertEqual(published["spaces"][0]["id"], "space-a")
        self.assertGreater(published["extensions"]["apigeeExplorerCi"]["exportedAt"], 1_000_000)
        self.assertEqual(list((self.tmp / "builds").iterdir()), [])

    def test_fails_the_check_of_an_invalid_export(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        bad = EXAMPLES / "invalid" / "semantic" / "spaces.duplicate-space-id.json"
        self.adapter("spaces", bad)
        self.assertEqual(self.job("apigee-explorer-export-spaces", jobs, whole["variables"]).returncode, 0)
        # The check job installs the validator first: here it is already installed.
        jobs["apigee-explorer-check-spaces"].pop("before_script")
        done = self.job("apigee-explorer-check-spaces", jobs, whole["variables"])
        self.assertEqual(done.returncode, 1, done.stdout)
        # A job that needs a failed one does not start: publication needs the check.
        self.assertEqual(jobs["apigee-explorer-publish-spaces"]["needs"], ["apigee-explorer-check-spaces"])
        self.assertEqual(jobs["apigee-explorer-publish-desired-state"]["needs"], ["apigee-explorer-check-desired-state"])

    def test_checks_the_desired_state_of_the_organisation_set_and_fails_without_one(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        jobs["apigee-explorer-check-desired-state"].pop("before_script")
        self.adapter("desired-state", EXAMPLES / "valid" / "desired-state.full.json")
        self.assertEqual(self.job("apigee-explorer-export-desired-state", jobs, whole["variables"]).returncode, 0)
        self.assertEqual(self.job("apigee-explorer-check-desired-state", jobs, whole["variables"]).returncode, 0)
        for organisation, why in (("theirs", "publishes"), ("", "APIGEE_ORGANIZATION")):
            self.env["APIGEE_ORGANIZATION"] = organisation
            done = self.job("apigee-explorer-check-desired-state", jobs, whole["variables"])
            self.assertEqual(done.returncode, 1, done.stdout)
            self.assertIn(why, done.stderr)

    def test_names_the_missing_variable_instead_of_passing(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        (self.work / "spaces.json").write_text(json.dumps(spaces("a")))
        for name in ("INVENTORY_BUCKET", "INVENTORY_WIF_PROVIDER"):
            done = self.job("apigee-explorer-publish-spaces", jobs, {**whole["variables"], name: ""})
            self.assertNotEqual(done.returncode, 0)
            self.assertIn(name, done.stderr)

    def test_prefixes_everything_it_could_share_with_the_adopter(self):
        for publisher in ("publish-bucket.gitlab-ci.yml", "publish-commit.gitlab-ci.yml"):
            whole, _ = gitlab("apigee-explorer.gitlab-ci.yml", publisher)
            for name in whole:
                if name not in ("stages", "variables"):
                    self.assertTrue(name.lstrip(".").startswith("apigee-explorer"), name)
            for name in whole["variables"]:
                self.assertTrue(name.startswith("APIGEE_EXPLORER_"), name)
            for stage in whole["stages"]:
                self.assertTrue(stage.startswith("apigee-explorer-"), stage)

    def test_fails_on_an_unprotected_default_branch_instead_of_staying_green(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        guard = jobs["apigee-explorer-guard"]
        self.assertIn('!= "true"', guard["rules"][0]["if"])
        done = self.job("apigee-explorer-guard", jobs, whole["variables"])
        self.assertEqual(done.returncode, 1)
        self.assertIn("protect", done.stderr)

    def test_reads_and_publishes_with_two_identities(self):
        _, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-bucket.gitlab-ci.yml")
        for name, job in jobs.items():
            self.assertEqual(job.get("environment") == "apigee-explorer-publish", "publish-" in name, name)

    def test_asks_the_token_for_the_audience_of_the_publisher_and_never_publishes_twice_at_once(self):
        for publisher in ("publish-bucket.gitlab-ci.yml", "publish-commit.gitlab-ci.yml"):
            _, jobs = gitlab("apigee-explorer.gitlab-ci.yml", publisher)
            for kind in ("spaces", "desired-state"):
                job = jobs[f"apigee-explorer-publish-{kind}"]
                self.assertEqual(job["resource_group"], f"apigee-explorer-{kind}")
                if "bucket" in publisher:
                    self.assertEqual(
                        job["id_tokens"]["GCP_ID_TOKEN"]["aud"],
                        "https://iam.googleapis.com/$INVENTORY_WIF_PROVIDER",
                    )

    def test_commits_both_files_of_one_commit_with_the_job_token(self):
        whole, jobs = gitlab("apigee-explorer.gitlab-ci.yml", "publish-commit.gitlab-ci.yml")
        url = "https://gitlab-ci-token:a-job-token@gitlab.example.com/group/project.git"
        self.env.update(
            CI_JOB_TOKEN="a-job-token",
            CI_SERVER_FQDN="gitlab.example.com",
            CI_PROJECT_PATH="group/project",
            GIT_CONFIG_GLOBAL=os.devnull,
            GIT_CONFIG_COUNT="1",
            GIT_CONFIG_KEY_0=f"url.{self.tmp / 'origin.git'}.insteadOf",
            GIT_CONFIG_VALUE_0=url,
        )
        (self.work / "spaces.json").write_text(json.dumps(stamped(spaces("a"), 100)))
        (self.work / "desired-state.json").write_text(json.dumps(desired()))
        for name in ("apigee-explorer-publish-spaces", "apigee-explorer-publish-desired-state"):
            done = self.job(name, jobs, whole["variables"])
            self.assertEqual(done.returncode, 0, f"{name}: {done.stderr}")
        self.assertEqual(git("config", "remote.origin.url", cwd=self.work), url)
        files = git("-C", self.tmp / "origin.git", "ls-tree", "-r", "--name-only", "main")
        self.assertEqual(
            files.split(), ["apigee-explorer/desired-state.json", "apigee-explorer/spaces.json"]
        )

    def test_pins_every_image_and_publishes_from_the_protected_default_branch_only(self):
        for publisher in ("publish-bucket.gitlab-ci.yml", "publish-commit.gitlab-ci.yml"):
            _, jobs = gitlab("apigee-explorer.gitlab-ci.yml", publisher)
            self.assertEqual(len(jobs), 7)
            jobs.pop("apigee-explorer-guard")
            for name, job in jobs.items():
                with self.subTest(f"{publisher} {name}"):
                    self.assertRegex(job["image"], "@sha256:[0-9a-f]{64}$")
                    self.assertEqual(len(job["rules"]), 1)
                    self.assertIn("CI_COMMIT_REF_PROTECTED", job["rules"][0]["if"])
                    self.assertIn("CI_DEFAULT_BRANCH", job["rules"][0]["if"])
                    self.assertEqual("id_tokens" in job, "publish-" in name and "bucket" in publisher)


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
            "INVENTORY_WIF_PROVIDER": "projects/<number>/locations/global/workloadIdentityPools/p/providers/q",
            "INVENTORY_PROJECT_ID": "<project-id>",
            "PUBLISH_BRANCH": "main",
            "REF_PROTECTED": "true",
            **repository(self.tmp, self.work),
        }

    def step(self, flow, job, name, **env):
        step = next(s for s in flow["jobs"][job]["steps"] if s.get("name", "").startswith(name))
        # Every variable a step declares is given here: a new one must be added to this test.
        for key in step.get("env", {}):
            self.assertIn(key, {**self.env, **env})
        return run(["bash", "-e", "-c", step["run"]], cwd=self.work, env={**self.env, **env})

    def test_names_what_is_missing_instead_of_ending_green(self):
        for name, kind in WORKFLOWS.items():
            flow = workflow(name)
            self.assertEqual(self.step(flow, "export", "Settings").returncode, 0)
            cases = [
                ({"INVENTORY_BUCKET": "", "INVENTORY_BRANCH": ""}, "INVENTORY_BUCKET"),
                ({"INVENTORY_WIF_PROVIDER": ""}, "INVENTORY_WIF_PROVIDER"),
                ({"INVENTORY_PROJECT_ID": ""}, "INVENTORY_PROJECT_ID"),
                ({"REF_PROTECTED": "false"}, "protect"),
            ]
            if kind == "desired-state":
                cases.append(({"APIGEE_ORGANIZATION": ""}, "APIGEE_ORGANIZATION"))
            for env, why in cases:
                with self.subTest(f"{name} {env}"):
                    done = self.step(flow, "export", "Settings", **env)
                    self.assertEqual(done.returncode, 1, done.stdout)
                    self.assertIn(why, done.stderr)

    def test_publishes_nothing_once_the_branch_has_moved(self):
        flow = workflow("sync-spaces.yml")
        (self.work / "spaces.json").write_text(json.dumps(spaces("a")))
        move_branch(self.tmp)
        done = self.step(flow, "publish-bucket", "Publish")
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("main has moved", done.stderr)
        self.assertFalse((self.tmp / "store" / "object").exists())

    def test_publishes_with_an_environment_the_export_job_never_has(self):
        for name in WORKFLOWS:
            jobs = workflow(name)["jobs"]
            self.assertNotIn("environment", jobs["export"])
            for job in ("publish-bucket", "publish-commit"):
                self.assertEqual(jobs[job]["environment"], "apigee-explorer-publish")

    def test_takes_the_commit_and_the_protection_from_the_run(self):
        branch = "${{ vars.PUBLISH_BRANCH || 'main' }}"
        for name in WORKFLOWS:
            jobs = workflow(name)["jobs"]
            steps = {(job, s.get("name")): s.get("env", {}) for job in jobs for s in jobs[job]["steps"]}
            self.assertEqual(steps["export", "Settings"]["REF_PROTECTED"], "${{ github.ref_protected }}")
            self.assertEqual(steps["export", "Settings"]["PUBLISH_BRANCH"], branch)
            for job, step in (("publish-bucket", "Publish"), ("publish-commit", "Publish")):
                with self.subTest(f"{name} {job}"):
                    self.assertEqual(steps[job, step]["SOURCE_COMMIT"], "${{ github.sha }}")
                    self.assertEqual(steps[job, step]["SOURCE_BRANCH"], branch)
            paths = steps["publish-commit", "Publish"]["PUBLISHED_PATHS"]
            self.assertIn("vars.SPACES_OBJECT || 'apigee-explorer/spaces.json'", paths)
            self.assertIn("vars.DESIRED_STATE_OBJECT || 'apigee-explorer/desired-state.json'", paths)

    def test_names_both_workflows_in_the_condition_of_the_identity(self):
        page = (ROOT / "docs" / "iam-permissions.md").read_text()
        self.assertIn("assertion.workflow_ref in [", page)
        for name in WORKFLOWS:
            ref = f".github/workflows/{name}@refs/heads/main"
            # Once in the condition, once in its own grant.
            self.assertGreaterEqual(page.count(ref), 2, name)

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
                if kind == "spaces":
                    self.assertIn("stamp spaces.json", script)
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
