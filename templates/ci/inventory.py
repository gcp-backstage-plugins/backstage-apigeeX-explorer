#!/usr/bin/env python3
"""Checks an inventory file before it is published, and whether it may replace the published one.

  inventory.py check <spaces|desired-state> <file> --schema <schema.json> [--organization <name>]
  inventory.py newer <spaces|desired-state> <new file> <published file>
  inventory.py stamp <spaces.json> --at <seconds since 1970 of its export>

Exit codes: 0 valid (check) or to be published (newer); 1 refused; 2 usage error; 3 nothing changed (newer).

The schema is the repository's schemas/<kind>.schema.json. The rules JSON Schema cannot express (schemas/README.md) are
checked here too, and refusals that protect the last good export: a file that lists nothing or is over the plugin's
limit, a desired state older than the published one or of another organization, Spaces of an earlier export.
"""
import argparse
import datetime
import json
import os
import sys

KINDS = ("spaces", "desired-state")
# The clock of the plugin accepts this much (HOW_TO_INTEGRATE.md, phase 1.2).
AHEAD = datetime.timedelta(minutes=5)
# The plugin refuses a larger document (MAX_DOCUMENT_BYTES of its contracts).
MAX_BYTES = 10 * 1024 * 1024
# Where the time of the export travels in spaces.json: `extensions` is free, and the plugin never reads it.
STAMP = "apigeeExplorerCi"


class Refused(Exception):
    pass


def load(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        raise Refused(f"{path} does not exist: the export step wrote nothing")
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise Refused(f"{path} is not JSON: {error}")


def repeated(values):
    seen = set()
    for value in values:
        if value in seen:
            return value
        seen.add(value)
    return None


def once(values, what):
    twice = repeated(values)
    if twice is not None:
        raise Refused(f"{what} listed twice: {twice}")


def date_of(document):
    text = document.get("generatedAt", "")
    try:
        # `Z` is accepted by fromisoformat from Python 3.11 only.
        when = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        raise Refused(f"generatedAt is not a date: {text!r}")
    if when.tzinfo is None:
        raise Refused(f"generatedAt has no time zone: {text!r}")
    return when


def semantic(kind, document):
    if kind == "spaces":
        once([space["id"].lower() for space in document["spaces"]], "Space id (case does not count)")
        return
    environments = document["environments"]
    once([e["name"] for e in environments], "environment")
    once([p["name"] for p in document.get("apiProducts", [])], "API product")
    once([m["name"] for m in document.get("keyValueMaps", [])], "organization key value map")
    for environment in environments:
        where = f"in environment {environment['name']},"
        for field, what in (("proxies", "proxy"), ("sharedFlows", "shared flow"), ("targetServers", "target server")):
            once([item["name"] for item in environment.get(field, [])], f"{where} {what}")
        once([hook["point"] for hook in environment.get("flowHooks", [])], f"{where} flow hook point")
        once([m["name"] for m in environment.get("keyValueMaps", [])], f"{where} key value map")
        for proxy in environment.get("proxies", []):
            once([m["name"] for m in proxy.get("keyValueMaps", [])], f"{where} key value map of {proxy['name']}")


def in_the_future(seconds):
    now = datetime.datetime.now(datetime.timezone.utc)
    return seconds > (now + AHEAD).timestamp()


def check(kind, path, schema_path, organization=None):
    # Imported here: `newer` runs where only the standard library is (the publishing image).
    from jsonschema import Draft202012Validator

    if kind == "desired-state" and not (organization or "").strip():
        raise Refused("APIGEE_ORGANIZATION is not set: whose export this is cannot be checked")
    if os.path.exists(path) and os.path.getsize(path) > MAX_BYTES:
        raise Refused(f"{path} is over 10 MB: the plugin refuses it")
    document = load(path)
    errors = sorted(Draft202012Validator(load(schema_path)).iter_errors(document), key=lambda e: list(e.path))
    if errors:
        lines = [f"  /{'/'.join(str(p) for p in e.absolute_path)}: {e.message[:200]}" for e in errors[:20]]
        raise Refused(f"{path} does not match the schema ({len(errors)} errors):\n" + "\n".join(lines))
    semantic(kind, document)
    if kind == "spaces":
        if not document["spaces"]:
            raise Refused("no Space is listed: an empty export never replaces the published one")
        at = exported_at(document)
        if at is not None and in_the_future(at):
            raise Refused("the export time is in the future: check the clock of the export job")
        return document
    if not document["environments"]:
        raise Refused("no environment is listed: an empty export never replaces the published one")
    if date_of(document) > datetime.datetime.now(datetime.timezone.utc) + AHEAD:
        raise Refused("generatedAt is in the future: check the clock of the export job")
    name = document["organization"]
    if name != organization:
        raise Refused(f"the export is of organization {name!r}, this job publishes {organization!r}")
    return document


def exported_at(document):
    try:
        return int(document["extensions"][STAMP]["exportedAt"])
    except (KeyError, TypeError, ValueError):
        return None


def unstamped(document):
    extensions = {k: v for k, v in document.get("extensions", {}).items() if k != STAMP}
    rest = {k: v for k, v in document.items() if k != "extensions"}
    return {**rest, **({"extensions": extensions} if extensions else {})}


def stamp(path, at):
    if not at.isdigit():
        raise Refused(f"--at is not a number of seconds: {at!r}")
    document = load(path)
    if not isinstance(document, dict) or not isinstance(document.get("extensions", {}), dict):
        raise Refused(f"{path} is not a spaces document")
    document.setdefault("extensions", {})[STAMP] = {"exportedAt": int(at)}
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(document, handle, indent=2)


def newer(kind, new_path, published_path):
    """True when the new file is to be published; False when what is published says the same, as recently."""
    with open(new_path, "rb") as new, open(published_path, "rb") as published:
        if new.read() == published.read():
            return False
    try:
        current = load(published_path)
        if kind == "spaces":
            current_at, same = exported_at(current), unstamped(current)
        else:
            current_date, current_name = date_of(current), current["organization"]
    except (Refused, KeyError, TypeError, AttributeError):
        # What is published cannot be read: a valid export repairs it.
        return True
    document = load(new_path)
    if kind == "spaces":
        at = exported_at(document)
        # A published time in the future would hold everything back: it is not one.
        if current_at is not None and in_the_future(current_at):
            current_at = None
        if unstamped(document) == same:
            # Without a change a later export is still published, for its time: an earlier one retried then loses.
            return at is not None and (current_at is None or at > current_at)
        if current_at is not None and (at is None or at < current_at):
            raise Refused("the published file is from a more recent export: not replaced by an older one")
        return True
    if document["organization"] != current_name:
        raise Refused(f"the published file is of organization {current_name!r}: not replaced by another one")
    if date_of(document) < current_date:
        raise Refused("the published file is more recent: not replaced by an older one")
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    checking = commands.add_parser("check")
    checking.add_argument("kind", choices=KINDS)
    checking.add_argument("file")
    checking.add_argument("--schema", required=True)
    checking.add_argument("--organization")
    comparing = commands.add_parser("newer")
    comparing.add_argument("kind", choices=KINDS)
    comparing.add_argument("file")
    comparing.add_argument("published")
    stamping = commands.add_parser("stamp")
    stamping.add_argument("file")
    stamping.add_argument("--at", required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "stamp":
            stamp(args.file, args.at)
            return 0
        if args.command == "check":
            check(args.kind, args.file, args.schema, args.organization)
            print(f"{args.file}: valid")
            return 0
        if not newer(args.kind, args.file, args.published):
            print("Nothing changed: nothing is published.")
            return 3
        return 0
    except Refused as refusal:
        print(f"Refused: {refusal}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
