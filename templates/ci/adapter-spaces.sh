#!/usr/bin/env bash
# THE ADAPTER STEP, TO FILL IN. Write your Spaces to "$OUTPUT", in the format of schemas/spaces.schema.json
# (HOW_TO_INTEGRATE.md, phase 2; examples in schemas/examples/valid/). Read only: it needs no write access anywhere.
# For a file you maintain by hand, the whole step is one line:  cp <path-to>/spaces.json "$OUTPUT"
set -euo pipefail
: "${OUTPUT:?the path to write}"
echo "The adapter step is not filled in: edit ${BASH_SOURCE[0]} (see the README next to the CI template)." >&2
exit 1
