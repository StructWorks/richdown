# Contributing to Richdown

## Development

Install dependencies and build the bundled webview assets:

```bash
npm install
npm run build:all
```

Run the extension locally:

1. Open this folder in VS Code.
2. Press `F5` to start the Extension Development Host.
3. Open a Markdown file in the new VS Code window.

Run the tests:

```bash
npm test                          # run once
npm run test:watch                # re-run on change
npm run test:coverage             # coverage report for src/
npm test -- test/diffRows.test.js # a single suite
```

The suites live in [test/](test/) and run on [Vitest](https://vitest.dev). They import the
real modules from `src/`, so they exercise the code that ships in `media/`. Pure logic runs
in the default Node environment; DOM-facing modules opt into jsdom with a
`// @vitest-environment jsdom` docblock at the top of the file.

- [test/helpers/testKit.js](test/helpers/testKit.js) holds the CodeMirror `Text` and
  selection stand-ins used by the domain tests.
- [test/helpers/previewHarness.js](test/helpers/previewHarness.js) builds a real
  `EditorView` with the full preview extension set, so table, Mermaid, Gherkin,
  front matter and details previews are tested through the decorations the editor
  actually produces.
- [test/webviewBootstrap.test.js](test/webviewBootstrap.test.js) boots
  `src/richEditor.js` and `src/richDiff.js` against a stand-in VS Code host.

`npm run test:coverage` enforces coverage thresholds from
[vitest.config.js](vitest.config.js). The largest deliberate gap is the PDF export's
Chrome DevTools plumbing in [src/export/markdownExport.js](src/export/markdownExport.js),
which needs a real browser; its launch and failure handling are covered with a stand-in
executable in [test/pdfExport.test.js](test/pdfExport.test.js).

Static analysis:

```bash
npm run lint       # ESLint over extension.js, src/ and test/
npm run lint:fix   # apply the fixable findings
```

Rules live in [eslint.config.mjs](eslint.config.mjs), which applies node globals to the
extension host files and browser globals to the webview files. Generated bundles under
`media/` are never linted.

## Pull request quality gate

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every pull request and on
pushes to `main`:

| Job | Command | What it protects |
| --- | --- | --- |
| Lint | `npm run lint` | ESLint findings across the extension host, webview and tests |
| Test | `npm run test:coverage` | Vitest suites plus the coverage thresholds |
| Bundles | `npm run verify:bundles` | The committed `media/*.js` still match `src/` |
| Package VSIX | `npm run package:vsix` | The extension still packages, with the VSIX kept as an artifact |

Run the same gate locally before opening a pull request:

```bash
npm run lint && npm run test:coverage && npm run verify:bundles
```

`media/*.js` is committed and is what VS Code loads, so
[scripts/verify-bundles.mjs](scripts/verify-bundles.mjs) rebuilds each bundle in memory
and compares it with the committed file. If it fails, run `npm run build:all` and commit
the result.

## Packaging a VSIX

```bash
npm run package:vsix
```

To try the package in Cursor or another VS Code-compatible editor, run
`Extensions: Install from VSIX...` from its command palette and select the generated
`richdown-<version>.vsix`.

## Releasing

1. Update the version in `package.json`, `package-lock.json`, and
   `orca/orca-plugin.json` (`npm run verify:orca` checks that the last one matches), and
   add the release to `CHANGELOG.md`.
2. Merge the change into `main`. The `Deploy Extension` workflow publishes the VSIX to the
   Visual Studio Marketplace and Open VSX.
3. Tag the merge commit to publish the Orca plugin:

   ```bash
   git tag -a v<version> -m v<version> <merge commit> && git push origin v<version>
   ```

### VS Code Marketplace and Open VSX

The `Deploy Extension` workflow packages one VSIX and publishes it to both registries. It
runs when changes are merged into `main`, and it can also be run by hand from
**Actions → Deploy Extension**, choosing the Marketplace, Open VSX, or both.

It needs these repository secrets:

- `VSCE_PAT`: Visual Studio Marketplace personal access token.
- `OVSX_PAT`: Open VSX personal access token.

To publish to Open VSX from a maintainer's machine instead:

```bash
npx ovsx create-namespace mytooyodev -p <open-vsx-token>   # once
npm run publish:openvsx -- -p <open-vsx-token>
```

### Orca plugin

Orca installs a plugin as every file of its repository, so the plugin is not this
repository but a folder built from it: `orca/` (manifest, editor page, README) and the
bundles of `src/orcaEditor.js`, `src/mermaidLoader.js`, `src/katexLoader.js` and `src/orcaWorker.js`, plus a copy
of the source they are built from so the bundles can be rebuilt and compared. It is
published as [StructWorks/richdown-orca](https://github.com/StructWorks/richdown-orca).

```bash
npm run build:orca                        # builds the plugin into build/orca-plugin
npm run build:orca -- --no-minify         # the same, easier to debug
orca plugin validate build/orca-plugin
orca plugin dev watch build/orca-plugin   # loads it into Orca; rebuild to reload
```

Pushing a `v<version>` tag runs the `Publish Orca Plugin` workflow, which builds the
plugin, commits it to StructWorks/richdown-orca and gives it the same tag. Orca's plugin
directory lists it at <https://orca.dev/plugins/structworks/richdown-orca>.

The workflow pushes with the `ORCA_PLUGIN_TOKEN` repository secret, a fine-grained personal
access token for StructWorks/richdown-orca only with **Contents: Read and write** (or
`ORCA_PLUGIN_DEPLOY_KEY`, a deploy key with write access, if the organization allows
deploy keys). To publish an existing tag again, run the workflow by hand with that tag.
Without a secret, publish from a clean checkout of the tagged commit with your own Git
credentials:

```bash
npm run publish:orca              # builds, commits and tags v<version> in StructWorks/richdown-orca
npm run publish:orca -- --dry-run # the same, without pushing
```
