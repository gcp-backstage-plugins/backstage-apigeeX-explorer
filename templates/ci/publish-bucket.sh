#!/usr/bin/env bash
# Publishes an inventory file to a Cloud Storage object, and never over a change made meanwhile.
#
#   publish-bucket.sh <spaces|desired-state> <file> gs://<bucket>/<object>
#
# Needs gcloud, authenticated, and python3. Run `inventory.py check` before. The identity needs to read and replace that
# object only (docs/iam-permissions.md, "The CI identity"). --if-generation-match:
# https://docs.cloud.google.com/storage/docs/request-preconditions
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: $0 <spaces|desired-state> <file> gs://<bucket>/<object>" >&2; exit 2; }
kind="$1" file="$2" target="$3"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# A generation of 0 means "only if there is no such object". A read that fails for another reason therefore cannot
# lead to an overwrite: the upload is then refused by the bucket.
generation="$(gcloud storage objects describe "$target" --format='value(generation)' 2>"$work/describe.log")" || generation=0
if [ "$generation" != 0 ]; then
  gcloud storage cp "$target#$generation" "$work/published.json"
  status=0
  python3 "$here/inventory.py" newer "$kind" "$file" "$work/published.json" || status=$?
  [ "$status" != 3 ] || exit 0
  [ "$status" = 0 ] || exit "$status"
fi
if ! gcloud storage cp --if-generation-match="$generation" --content-type=application/json "$file" "$target"; then
  echo "Not published. What the read of the published object said:" >&2
  cat "$work/describe.log" >&2
  exit 1
fi
echo "Published $target."
