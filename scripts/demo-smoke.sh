#!/usr/bin/env bash
# The demo of the README ("Try it") starts, answers, stops on Ctrl-C and leaves no database behind. Run from the root
# after `yarn install`. Exit 75 when there is no PostgreSQL to run it on.
set -euo pipefail

if command -v yarn >/dev/null 2>&1; then
  yarn_cmd=(yarn)
else
  release=(.yarn/releases/yarn-*.cjs)
  yarn_cmd=(node "${release[0]}")
fi

databases() {
  node -e '
    const { Client } = require("pg");
    const { serverOf } = require("./scripts/dev.cjs");
    (async () => {
      const client = new Client({ ...serverOf(process.env), connectionTimeoutMillis: 5000 });
      await client.connect();
      const { rows } = await client.query(
        "select datname from pg_database where starts_with(datname, $1) order by 1", ["apigee_explorer_demo_"]);
      console.log(rows.map(row => row.datname).join(" "));
      await client.end();
    })().catch(error => { console.error(`no PostgreSQL to run the demo on (${error.code})`); process.exit(75); });
  '
}

before="$(databases)" || exit 75
# Another demo on these ports would answer in place of this one.
node -e 'require("./scripts/dev.cjs").problems().then(found => { if (found.length) { console.error(found.join("\n")); process.exit(1); } })'
log="$(mktemp)"
# A group of its own, so that the signal of Ctrl-C reaches all of it, as in a terminal.
BROWSER=none setsid "${yarn_cmd[@]}" dev >"$log" 2>&1 &
pid=$!
running() { kill -0 -- "-$pid" 2>/dev/null; }
cleanup() {
  # Ctrl-C first: the demo's own processes are in a group of their own, which only it can stop.
  if running; then
    kill -INT -- "-$pid" 2>/dev/null || true
    for _ in {1..30}; do
      running || break
      sleep 1
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
  rm -f "$log"
}
trap cleanup EXIT

fail() {
  echo "demo: $1" >&2
  tail -n 40 "$log" >&2
  exit 1
}

api=http://127.0.0.1:7007/api/apigee-explorer/v1
deadline=$((SECONDS + 300))
until curl -fsS "$api/status" 2>/dev/null | grep -Eq '"demo": *true' &&
  curl -fsS -o /dev/null http://localhost:3000/apigee-explorer 2>/dev/null; do
  running || fail "it stopped before answering"
  [ "$SECONDS" -lt "$deadline" ] || fail "no answer after 300 s"
  sleep 2
done

running || fail "it stopped by itself"
kill -INT -- "-$pid"
deadline=$((SECONDS + 60))
while running; do
  [ "$SECONDS" -lt "$deadline" ] || fail "still running 60 s after Ctrl-C"
  sleep 1
done
[ "$(databases)" = "$before" ] || fail "it left a database behind: $(databases)"
echo "demo: started, answered, stopped, nothing left"
