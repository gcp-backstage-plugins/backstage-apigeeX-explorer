#!/usr/bin/env bash
# Fails unless what is about to be published was exported from the present commit of the branch: an older run, or a
# job run again after the branch moved, publishes nothing. Called at the moment of the publication.
#
#   SOURCE_BRANCH     the branch that publishes
#   SOURCE_COMMIT     the commit the export was made from
#   PUBLISHED_PATHS   optional: the files a publication by commit writes; commits that touch only them may follow
#
# Run in a clone whose `origin` can be read.
set -euo pipefail
: "${SOURCE_BRANCH:?set SOURCE_BRANCH, the branch that publishes}"
: "${SOURCE_COMMIT:?set SOURCE_COMMIT, the commit this export was made from}"
listing="$(git ls-remote origin "refs/heads/$SOURCE_BRANCH")"
head="${listing%%[[:space:]]*}"
[ -n "$head" ] || { echo "Not published: branch $SOURCE_BRANCH cannot be read on origin." >&2; exit 1; }
[ "$head" != "$SOURCE_COMMIT" ] || exit 0
if [ -n "${PUBLISHED_PATHS:-}" ]; then
  git fetch --quiet origin "refs/heads/$SOURCE_BRANCH"
  changed="$(git diff --name-only "$SOURCE_COMMIT" "$head")"
  other=""
  while IFS= read -r name; do
    case " $PUBLISHED_PATHS " in
      *" $name "*) ;;
      *) other="$name" ;;
    esac
  done <<<"$changed"
  [ -n "$other" ] || exit 0
fi
echo "Not published: $SOURCE_BRANCH has moved since this export. Run a new pipeline from its present commit." >&2
exit 1
