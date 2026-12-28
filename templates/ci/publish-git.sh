#!/usr/bin/env bash
# Publishes an inventory file by a commit to one path of a branch of a git repository. Never forces a push.
#
#   publish-git.sh <spaces|desired-state> <file> <path in the repository> <branch>
#
# Run from a clone of that repository whose `origin` may be pushed to, with python3, git, SOURCE_BRANCH and
# SOURCE_COMMIT (current-commit.sh). Run `inventory.py check`
# before. A push refused because the branch moved is tried again from the new state, three times.
set -euo pipefail
[ $# -eq 4 ] || { echo "usage: $0 <spaces|desired-state> <file> <path in the repository> <branch>" >&2; exit 2; }
kind="$1" path="$3" branch="$4"
file="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
here="$(cd "$(dirname "$0")" && pwd)"
case "$path" in
  /* | -* | ../* | */../* | */..) echo "The path must stay inside the repository: $path" >&2; exit 2 ;;
esac
work="$(mktemp -d)"
tree="$work/tree"
trap 'git worktree remove --force "$tree" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

for attempt in 1 2 3; do
  git fetch --quiet origin "refs/heads/$branch"
  git worktree add --quiet --detach "$tree" FETCH_HEAD
  if [ -e "$tree/$path" ]; then
    status=0
    python3 "$here/inventory.py" newer "$kind" "$file" "$tree/$path" || status=$?
    [ "$status" != 3 ] || exit 0
    [ "$status" = 0 ] || exit "$status"
  fi
  bash "$here/current-commit.sh"
  mkdir -p "$tree/$(dirname "$path")"
  cp "$file" "$tree/$path"
  git -C "$tree" add -- "$path"
  git -C "$tree" -c user.name="${GIT_AUTHOR_NAME:-inventory export}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-inventory-export@example.com}" \
    commit --quiet -m "Publish $path [skip ci]"
  if git -C "$tree" push --quiet origin "HEAD:refs/heads/$branch"; then
    echo "Published $path on $branch."
    exit 0
  fi
  echo "The push was refused (attempt $attempt of 3): reading the branch again." >&2
  git worktree remove --force "$tree"
done
echo "Not published: the branch could not be pushed to." >&2
exit 1
