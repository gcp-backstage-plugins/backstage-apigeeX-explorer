#!/usr/bin/env bash
# THE ADAPTER STEP, TO FILL IN. Export from your infrastructure code the desired state to "$OUTPUT", in the format of
# schemas/desired-state.schema.json (HOW_TO_INTEGRATE.md, phase 1.2). Declare only what your code really manages, set
# "generatedAt" to the time of this run and "organization.name" to the Apigee organization.
# The step reads your state: give it read access only, through your CI's federation, never a key.
set -euo pipefail
: "${OUTPUT:?the path to write}"
echo "The adapter step is not filled in: edit ${BASH_SOURCE[0]} (see the README next to the CI template)." >&2
exit 1
