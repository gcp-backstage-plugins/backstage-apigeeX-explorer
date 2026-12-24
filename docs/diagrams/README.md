# Diagram sources

The two diagrams of the README, light and dark, in Excalidraw style (Excalifont, sketchy strokes). They show what the
code on `master` does; planned work is never drawn as existing.

| File | Role |
|---|---|
| `gen.py` | Layout as code: the source. Edit this one, never the generated files |
| `functional*.excalidraw`, `architecture*.excalidraw` | Scenes written by `gen.py` (fixed seeds: a second run gives the same files); they open on excalidraw.com |
| `functional*.svg`, `architecture*.svg` | Excalidraw exports of the scenes, written by `render.py`, font embedded, then stamped |
| `render.py` | Exports the scenes through headless Chrome, with a PNG preview of each |

## Which code each diagram follows

| Diagram | Update it when these change |
|---|---|
| `functional` | `plugins/apigee-explorer-backend/src/plugin.ts` and `src/apigee/`, `plugins/apigee-explorer-common/src/contracts/`, `src/model/` and `src/engine/` |
| `architecture` | the packages of `plugins/` and their dependencies, `schemas/`, `fixtures/`, `templates/`, `scripts/`, `.github/workflows/` |

Update a diagram, and the tables under it in the README, in the same PR as the change. When a lot wires a part into the
plugin, move its box from "not called by the plugin yet" to "runs today".

## Regenerate

`render.py` needs a tools folder that is not committed. Build it once, outside the repository (Node.js and npm):

```sh
tools=$HOME/.cache/excalidraw-tools && mkdir -p "$tools" && cd "$tools"
npm init -y >/dev/null
npm install --no-fund --no-audit --save-exact \
  @excalidraw/excalidraw@0.18.0 react@18.3.1 react-dom@18.3.1 esbuild@0.25.12
printf '%s\n' 'export { exportToSvg } from "@excalidraw/excalidraw";' >entry.js
npx esbuild entry.js --bundle --minify --format=iife --global-name=ExcalidrawLib \
  --define:process.env.NODE_ENV='"production"' --define:import.meta.env='{}' \
  --define:import.meta.url='"http://localhost/"' --loader:.css=empty \
  --outfile=excalidraw.bundle.js
mkdir -p fonts && cp -R node_modules/@excalidraw/excalidraw/dist/prod/fonts/Excalifont fonts/
```

Then, from the root of the repository (`CHROME` is the path of Chrome or Chromium; default: the macOS location):

```sh
python3 docs/diagrams/gen.py docs/diagrams
EXCALIDRAW_TOOLS=$HOME/.cache/excalidraw-tools python3 docs/diagrams/render.py docs/diagrams \
  functional functional-dark architecture architecture-dark
for name in functional functional-dark architecture architecture-dark; do
  python3 .harness/scripts/diagrams-render.py --stamp "$name"
done
python3 .harness/scripts/diagrams-render.py --check
rm docs/diagrams/*.png   # previews: look at the four of them, do not commit them
```

There is no `.json` source here on purpose: the harness renderer reads such a file as the source of a diagram. Without
it, the scene is the source, and the stamp written by `--stamp` lets the CI check that each SVG was exported from its
current scene.
