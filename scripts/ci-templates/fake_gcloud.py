#!/usr/bin/env python3
"""The four gcloud commands of the templates, on a directory: one object and its generation. Test support only."""
import os
import pathlib
import shutil
import sys

args = sys.argv[1:]
if args[:3] == ["iam", "workload-identity-pools", "create-cred-config"]:
    out = next(a.split("=", 1)[1] for a in args if a.startswith("--output-file="))
    pathlib.Path(out).write_text("{}")
    sys.exit(0)
if args[:1] == ["info"]:
    print(os.environ.get("FAKE_PYTHON", sys.executable))
    sys.exit(0)
if args[:2] == ["auth", "login"]:
    sys.exit(0)

store = pathlib.Path(os.environ["FAKE_GCS"])
data, counter = store / "object", store / "generation"
generation = int(counter.read_text()) if counter.exists() else 0

if args[:3] == ["storage", "objects", "describe"]:
    if os.environ.get("FAKE_GCS_DESCRIBE_FAILS"):
        sys.exit("ERROR: the caller does not have permission")
    if not generation:
        sys.exit("ERROR: not found: the object does not exist")
    print(generation)
    sys.exit(0)
if args[:2] == ["storage", "cp"]:
    options = dict(a[2:].split("=", 1) for a in args[2:] if a.startswith("--"))
    source, target = [a for a in args[2:] if not a.startswith("--")]
    if source.startswith("gs://"):
        if int(source.split("#")[1]) != generation:
            sys.exit("ERROR: no such generation")
        shutil.copy(data, target)
        if os.environ.get("FAKE_GCS_RACE"):
            # Somebody else publishes right after this read.
            data.write_text(os.environ["FAKE_GCS_RACE"])
            counter.write_text(str(generation + 1))
        sys.exit(0)
    if int(options["if-generation-match"]) != generation:
        sys.exit("ERROR: HTTPError 412: a precondition did not hold")
    shutil.copy(source, data)
    counter.write_text(str(generation + 1))
    sys.exit(0)
sys.exit(f"fake gcloud: not supported: {args}")
