# Richdown

**Treat Markdown as a real document — right inside VS Code.**

[![Visual Studio Marketplace](https://img.shields.io/visual-studio-marketplace/v/mytooyodev.richdown?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=mytooyodev.richdown)
[![Open VSX](https://img.shields.io/open-vsx/v/mytooyodev/richdown?label=Open%20VSX)](https://open-vsx.org/extension/mytooyodev/richdown)
[![License](https://img.shields.io/github/license/StructWorks/richdown)](LICENSE)

Richdown opens the `.md` files already in your project as rendered documents, with no vault or import step. Headings, tables, diagrams, and images are rendered as you type, and the line under the caret shows its Markdown, so you always edit the real source.

- **Review what AI agents write.** Specs and docs written by Claude Code, Codex, or Copilot update live, and Git changes show up as a rendered diff instead of raw Markdown.
- **Fix tables and Mermaid diagrams by hand.** Edit cells and shapes directly; the file stays plain Markdown.
- **Mark up on iPad, let the AI fix it.** Write red-pen notes with Apple Pencil in Richdown for iPad, and hand them to Claude Code through the MCP server [`@structworks.dev/richdown-mcp`](https://www.npmjs.com/package/@structworks.dev/richdown-mcp).

Richdown also runs on Mac, iPhone and iPad, and the Web. See [richdown.app](https://richdown.app/) for every edition.

![The Richdown editor: a front matter card with tag chips, a heading, a tip callout, a task list, a rich table with color swatches, and a highlighted code block, with Git change markers beside the line numbers.](resources/screenshots/rich-editor.png)

## Install

- **VS Code**: search for **Richdown** in the Extensions view, or install it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=mytooyodev.richdown).
- **Cursor, Windsurf, VSCodium**, and other editors that use Open VSX: install it from [Open VSX](https://open-vsx.org/extension/mytooyodev/richdown).
- **Orca**: `orca plugin install StructWorks/richdown-orca` ([details](#orca)).
- **Mac, iPhone / iPad, and the Web**: get the apps from the official site, [richdown.app](https://richdown.app/).

Markdown files open in Richdown from then on. Use the editor title button or `Richdown: Toggle Markdown Open Mode` to switch back to the text editor at any time.

## Highlights

### 🤖 Made for working with AI agents

- When Claude Code, Codex, or any other tool writes the file, the open editor updates on its own.
- Links from Claude Code and Codex open in Richdown at the right line, with the match highlighted.
- GitHub Copilot's pending edits show a banner with **Keep**, **Undo**, and **Review Changes**.
- Lines an AI agent wrote that nobody has reviewed yet get a purple mark in the margin: lines from commits with a trailer such as `Co-Authored-By: Claude`, and Copilot's uncommitted chat edits. Hover for the agent and commit; click to mark the line, its section, or the document as reviewed. Reviews are saved in `.richdown/reviews/` so the team shares them, and a line an agent changes again is marked again.
- **iPad red pen → AI fix**: mark up a spec with Apple Pencil in Richdown for iPad, then let Claude Code read your notes through the [`@structworks.dev/richdown-mcp`](https://www.npmjs.com/package/@structworks.dev/richdown-mcp) MCP server and fix the Markdown. The changes come back here for review as a rendered diff.
- Lint rules for `CLAUDE.md`, `AGENTS.md`, `SKILL.md`, and other agent instruction files catch broken `@imports` and links, invalid `SKILL.md` front matter, and repeated instructions. The status bar shows an approximate token count for every Markdown file.

### 🔍 Review changes as rendered Markdown

![Richdown Diff in a light theme: an onboarding guide compared with HEAD, with changed list items, table rows, and callouts rendered side by side.](resources/screenshots/rich-diff.png)

- **Richdown Diff** compares your working copy with `HEAD`, side by side and fully rendered.
- The **Markdown Commits** view in Source Control lists recent commits that changed Markdown. Review a single commit, or everything an agent committed up to `HEAD` in one go.
- Added, changed, and deleted lines are marked beside the line numbers.

### ✍️ A live preview you can type into

- Headings, emphasis, links, images, quotes, task checkboxes, and code blocks are rendered inline. Click a line to see its Markdown.
- YAML front matter is shown as a tidy card with tag chips.
- Inline code color values such as `#ff0066` get a color swatch, in tables too.
- Math written the way GitHub writes it (`$...$`, `$$...$$`, and ` ```math ` blocks) is drawn with KaTeX. Prices such as "$5 and $10" stay text, and KaTeX is only loaded for documents with math.
- Footnotes (`[^1]`, `^[inline]`) show as numbers you can hover, and click to jump to the note and back. Reference links (`[text][ref]`) open their defined URL.
- Turn on **Show whitespace** to see full-width spaces, tabs, and trailing spaces, including the two spaces that make a Markdown line break.

### 🧜 Mermaid diagrams you can edit by hand

![Richdown's Mermaid editor: source on the left, an editable diagram with a toolbar on the right.](resources/screenshots/mermaid-editor.png)

- Diagrams render inline with fit, zoom, pan, and a full-size view, in a color palette that is easy to read.
- Open the **Mermaid editor** to work on the source and the drawing side by side. Click a shape to jump to its line, double-click to rename it, and Shift-drag to connect two shapes.
- Add nodes and subgraphs, change shapes, colors, and direction, or delete elements from the toolbar. This works for flowcharts, sequence, state, class, and ER diagrams. Pie, gantt, journey, timeline, sankey, and quadrant charts get a table editor.
- Click an inline diagram to edit its source with a live drawing below it. Errors point at the failing line.

### 📊 Rich tables, BDD boards, and callouts

![A Gherkin feature rendered as a board of scenarios, followed by a warning callout and a folded FAQ callout.](resources/screenshots/gherkin-callouts.png)

- **Rich tables**: edit cells directly, add or delete rows and columns, and move around with the keyboard. The Markdown stays a plain table.
- **Gherkin**: `gherkin` and `feature` code blocks become switchable BDD boards of scenarios and steps.
- **Callouts**: GitHub alerts and Obsidian callouts with their icons and colors; Obsidian callouts fold with `+` / `-`.

### 🪨 Obsidian-compatible, no vault required

Richdown works on any folder of Markdown. If your notes also live in Obsidian, its syntax keeps working:

- `[[wikilinks]]` open the note found by name, with completion as you type `[[`.
- `![[note]]`, `![[note#Heading]]`, and `![[note#^block]]` embed a note, a section, or a block, and `[[note#^block]]` jumps to the block.
- `==highlights==`, `%%comments%%` (hidden in exports), and `#tags` with completion; clicking a tag searches the workspace for it.
- Paste or drop an image to save it in the folder you choose and link it, as `![](assets/…)` or `![[…]]`.

### 🧹 Format, lint, and share

- Format on demand (`Shift+Alt+F`) or on save: headings, list markers, aligned tables, and blank lines.
- Lint problems appear as squiggles, in the Problems panel, and on an overview ruler. Includes optional Japanese writing rules.
- Export to HTML or PDF with the same look as the editor.
- Several built-in light and dark themes, or follow your VS Code theme.

## Keyboard tips

| Where | Keys | What happens |
| --- | --- | --- |
| Anywhere | `Cmd+F` / `Ctrl+F` | Find and replace, with match case, whole word, and regex |
| Anywhere | `F8` / `Shift+F8` | Next / previous lint problem |
| New table | Type `\| Name \| Age \|`, then `Enter` | Adds the delimiter row and a first row |
| Table source | `Tab` / `Shift+Tab` | Next / previous cell (`Tab` on the last cell adds a row) |
| Rich table | Arrow keys | Move between cells, and in and out of the table |
| Rich table | `Enter` / `Escape` | Next row (adds one at the end) / leave the table |
| Rich table | `Shift+F10` → **Edit as Markdown** | Show the table's source |

## Commands

| Command | What it does |
| --- | --- |
| `Richdown: Toggle Markdown Open Mode` | Open Markdown with Richdown or with the standard text editor |
| `Richdown: Open Rich Diff` | Rendered diff of the current file against `HEAD` |
| `Richdown: Open Git Diff` | VS Code's own diff of the current file |
| `Richdown: Open Markdown Commit Diff` | Pick a commit (or a commit through `HEAD`) and review its Markdown files |
| `Richdown: Export HTML` / `Export PDF` | Export the current file; PDF uses an installed Chromium-based browser |
| `Richdown: Format Document` | Format with the rules in `.richdownrc.json` |
| `Richdown: Create Formatter and Lint Configuration` | Create a `.richdownrc.json` that lists every rule |
| `Richdown: Mark AI-Written Lines as Reviewed` | Mark every AI-written line of the current file as reviewed |
| `Richdown: Toggle Annotations` | Show or hide red-pen notes and comments from Richdown on the web and the iPad (also the eye button in the editor title bar) |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `richdown.openMarkdownAsRichEditor` | `true` | Open Markdown files with Richdown (Source Control diffs stay in VS Code's diff viewer) |
| `richdown.jumpToOpenedPosition` | `false` | Also jump to the position for Search results and Copilot Chat links. These open in the text editor first, so the switch is visible |
| `richdown.richTheme` | `default` | Editor theme; `default` follows VS Code |
| `richdown.previewWidth` | `default` | Content width |
| `richdown.richTablePreview` | `true` | Show tables as rich tables |
| `richdown.mermaidPreview` | `true` | Render Mermaid diagrams |
| `richdown.mermaidColorized` | `true` | Use Richdown's color palette for Mermaid |
| `richdown.mermaidPreviewSize` | `readable` | Height of Mermaid previews |
| `richdown.gherkinPreview` | `true` | Render Gherkin blocks as BDD boards |
| `richdown.mathPreview` | `true` | Render math with KaTeX |
| `richdown.showWhitespace` | `false` | Show full-width spaces, tabs, and trailing spaces |
| `richdown.attachments.location` | `subfolder` | Where pasted and dropped images are saved: `documentFolder`, `subfolder`, or `workspaceFolder` |
| `richdown.attachments.subfolder` | `assets` | Folder under the document's folder, for `subfolder` |
| `richdown.attachments.workspaceFolder` | `attachments` | Folder of the workspace, for `workspaceFolder` |
| `richdown.attachments.linkFormat` | `markdown` | Link saved images as `![](path)` (`markdown`) or `![[name]]` (`wikilink`) |
| `richdown.aiReview.enabled` | `true` | Mark AI-written lines nobody has reviewed yet |
| `richdown.aiReview.trailers` | `[]` | More agent names to recognize in `Co-Authored-By` commit trailers |
| `richdown.annotations.enabled` | `true` | Show red-pen notes and typed comments from `.richdown/annotations/` over the Rich Editor |
| `richdown.lint.enabled` | `true` | Check Markdown and report problems |
| `richdown.formatOnSave` | `false` | Format when saving (not on auto save after a delay) |

The theme, width, and previews can also be changed from the settings button inside the editor.

## Formatter and lint rules

Rules are turned on or off in a `.richdownrc.json` file. Richdown uses the nearest one found by walking up from the Markdown file to its workspace folder; without one, every rule uses its default. VS Code completes and validates rule names in the file, and `Richdown: Create Formatter and Lint Configuration` creates one that lists every rule.

```jsonc
{
  "format": {
    "rules": {
      "table-format": false,              // turn a rule off
      "list-marker": { "style": "*" }     // turn a rule on with options
    }
  },
  "lint": {
    "rules": {
      "no-hard-tabs": false,              // turn a rule off
      "heading-increment": "error",       // set a severity: error, warning, info, hint
      "line-length": { "severity": "info", "max": 100 }
    }
  }
}
```

- A rule's value is `true`/`false`, an options object (`{ "enabled": false }` also turns it off), or, for lint rules, a severity.
- `"default": false` (or `true`) next to `"rules"` turns every rule that is not listed off (or on).
- `"format": false` or `"lint": false` turns the formatter or the linter off for every file under that configuration.
- Silence lint rules with `<!-- richdown-lint-disable-next-line rule-name -->`, or for a range with `<!-- richdown-lint-disable rule-name -->` … `<!-- richdown-lint-enable rule-name -->`. Without rule names, the comment applies to every rule.

The formatter never changes fenced code, front matter, HTML blocks, or block quotes, and leaves a construct alone when rewriting it would change how it renders.

The `ai-*` rules only run on agent instruction files: `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `AGENT.md`, `GEMINI.md`, `SKILL.md`, `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.claude/agents/*.md`, `.claude/commands/**/*.md`, `.cursor/rules/**/*.{md,mdc}`, and `.windsurf/rules/*.md`. Replace the list with `"lint": { "aiInstructions": { "files": [...] } }` (names, or paths with `*`, `**/`, `?`, and `{a,b}`), or turn the rules off for every file with `"files": false`.

Japanese writing rules (`ja-*`) check prose only: code, URLs, link destinations, HTML tags, and front matter are skipped. They are off in the formatter by default. A rule that both lints and formats has the same name in both sections, and a lint suppression comment for it also keeps the formatter off those lines.

<details>
<summary><strong>Formatter rules</strong></summary>

| Rule | Default | What it does |
| --- | --- | --- |
| `heading-style` | on | Converts single-line setext headings (`===` / `---` underlines) to `#` headings. |
| `atx-heading` | on | One space after the `#` marks, no indentation or closing `#` marks; adds the missing space to a stand-alone `##Heading` line. |
| `list-marker` | on (`"-"`) | Uses one bullet marker: `"-"`, `"*"`, `"+"`, or `"consistent"` (the document's first one). |
| `ordered-list-numbering` | on (`"ordered"`) | Numbers ordered lists 1, 2, 3 from the first item's number; lists that repeat one number are kept. `"one"` numbers every item 1. |
| `thematic-break` | on | Writes horizontal rules as `---`. |
| `table-format` | on | Aligns table columns and pads short rows. East Asian wide characters count as two columns. |
| `blank-lines-around-headings` | on | Blank line before and after headings. |
| `blank-lines-around-fences` | on | Blank line before and after fenced code blocks. |
| `blank-lines-around-lists` | on | Blank line before and after lists. |
| `blank-lines-around-tables` | on | Blank line before and after tables. |
| `trailing-whitespace` | on | Removes trailing whitespace, keeping two-space hard line breaks. |
| `consecutive-blank-lines` | on | Collapses repeated blank lines and removes leading ones. |
| `final-newline` | on | Ends the file with exactly one newline. |
| `ja-no-zenkaku-alnum` | off | Converts full-width alphanumerics to half width (`ＡＢＣ１２３` → `ABC123`). |
| `ja-space-between-half-and-full-width` | off (`"never"`) | Removes (`"never"`) or adds (`"always"`) the space between Japanese text and half-width alphanumerics. |
| `ja-punctuation` | off (`"、。"`) | Converts punctuation to `"、。"` or `"，．"`; marks between digits (`３．５`) are kept. |
| `ja-no-halfwidth-kana` | off | Converts half-width katakana to full width (`ｶﾀｶﾅ` → `カタカナ`). |
| `ja-symbol-width` | off (`"fullwidth"`) | Writes `!` `?` after Japanese text and parentheses around Japanese text in full width (`！？（）`), or every `！？（）` in half width (`"halfwidth"`). |

</details>

<details>
<summary><strong>Lint rules</strong></summary>

| Rule | Default | What it reports |
| --- | --- | --- |
| `heading-increment` | warning | Heading levels that skip a level. |
| `single-h1` | warning | More than one top-level `#` heading. |
| `no-duplicate-heading` | warning | Sibling headings with the same text. |
| `no-empty-heading` | warning | Headings without text. |
| `heading-space` | warning | Missing or extra spaces after the `#` marks. |
| `blanks-around-headings` | warning | Headings without surrounding blank lines. |
| `blanks-around-fences` | warning | Fenced code blocks without surrounding blank lines. |
| `blanks-around-lists` | warning | Lists without surrounding blank lines. |
| `blanks-around-tables` | warning | Tables without surrounding blank lines. |
| `fenced-code-language` | warning | Fenced code blocks without a language. |
| `unclosed-code-fence` | error | Code fences that are never closed. |
| `list-marker-style` | warning | Bullet markers that differ from the first one, or from `"style"`. |
| `ordered-list-numbering` | warning | Ordered list numbers out of sequence. |
| `table-column-count` | warning | Table rows with a different cell count than the header. |
| `no-empty-links` | warning | Links without a destination. |
| `no-undefined-footnotes` | warning | Footnote references (`[^1]`) without a definition. |
| `no-unused-footnotes` | info | Footnote definitions nothing refers to. |
| `no-reversed-links` | warning | `(text)[url]` instead of `[text](url)`. |
| `no-missing-image-alt` | info | Images without alternate text. |
| `no-broken-anchors` | warning | `#anchor` links that match no heading in the document. |
| `no-trailing-spaces` | warning | Trailing whitespace other than a two-space hard break. |
| `no-hard-tabs` | warning | Tab characters outside code blocks. |
| `no-multiple-blanks` | warning | More than one consecutive blank line. |
| `final-newline` | warning | A missing final newline, or trailing blank lines. |
| `no-bare-urls` | off | URLs not written as links or `<url>`. |
| `line-length` | off (`"max": 120`) | Lines longer than `max` columns outside code and tables. |
| `ja-no-zenkaku-alnum` | info | Full-width alphanumerics. |
| `ja-space-between-half-and-full-width` | off (`"space": "never"`) | A space (or, with `"always"`, no space) between Japanese text and half-width alphanumerics. |
| `ja-punctuation` | off (`"style": "、。"`) | Punctuation from the other pair (`，．` or `、。`). |
| `ja-no-mixed-style` | off (`"style": "consistent"`) | Sentences in the minority style when です・ます and である are mixed, or every sentence not in `"desumasu"` / `"dearu"`. Only paragraph text is read; headings, list items, tables, block quotes, and text in brackets (`「」（）` and the like) are skipped. |
| `ja-no-halfwidth-kana` | warning | Half-width katakana. |
| `ja-no-zenkaku-space` | off | Full-width spaces (U+3000). |
| `ja-symbol-width` | off (`"style": "fullwidth"`) | Half-width `!?()` in Japanese text, or full-width `！？（）` with `"halfwidth"`. |
| `ai-broken-reference` | warning | In agent instruction files: `@path` imports, relative links, and file paths in code spans that point to missing files (only inside the document's folder, the workspace, and for `@~/` the home folder). |
| `ai-skill-frontmatter` | error | In `SKILL.md`: missing or invalid `name` (lowercase letters, digits, hyphens; up to 64 characters) or `description` (up to 1024 characters). |
| `ai-duplicate-instruction` | warning | In agent instruction files: the same or a nearly identical instruction more than once. |
| `ai-token-budget` | off (`"maxTokens": 5000`) | In agent instruction files: an approximate token count above the budget. |
| `ai-heading-structure` | info (`"maxDepth": 4`, `"maxLinesWithoutHeading": 40`) | In agent instruction files: long text without headings, or headings nested too deep. |

</details>

## Orca

Richdown is also an [Orca](https://orca.dev) plugin: the same rich editor opens `.md` and `.markdown` files in Orca's editor tabs. Install it from Orca's plugin directory, or with the CLI:

```bash
orca plugin install StructWorks/richdown-orca
```

Orca opens Markdown in its own Source view first; choose **Richdown** in the view toggle beside Source. Settings are under the plugin in Orca's Settings, and the editor's settings menu changes the same values.

When an agent writes the file while you are typing, Richdown combines both changes line by line. If you both changed the same lines, both versions are kept between `<<<<<<<` and `>>>>>>>` markers so you can choose.

<details>
<summary><strong>Why Orca asks for permissions, and what differs from VS Code</strong></summary>

An Orca editor receives the file's text but not its path, and it has no file system or network access. Richdown therefore ships a small background worker, which is why Orca asks to let the plugin run code and read your workspaces when you install it. The worker finds the open file by matching its text against the Markdown files in the workspace and reads the images the document shows: paths relative to the document, `file:` URLs, paths from the workspace root (`/images/a.png`), `![[embeds]]`, and remote images. Image files are read only from inside your local workspaces (never through hidden folders) and only for image file types. Remote images are downloaded only from public addresses (never from your machine or private network, including after a redirect), up to 32 MB; turn them off with the plugin's **Remote images** setting. If the file had unsaved changes when it was opened, or it is not inside a workspace, a relative image is found by the end of its path in the focused workspace.

Some features work differently from VS Code:

- Web links, links within the document (`#heading`, `#L12`), and wikilinks to other notes work; other links to files are drawn as plain links.
- Note embeds, tag completion, and pasted images go through the worker too: it reads embedded notes and the workspace's tags, and saves pasted images, only inside the open file's workspace. Embedded notes are read again when you return to the editor.
- Lint and formatting use Richdown's default rules, because `.richdownrc.json` cannot be read. Format with `Shift+Alt+F`.
- AI review marks come from the worker, which runs Git in the open file's repository; agent writes merged into the open file count as agent lines until committed. Marks are refreshed every 20 seconds and when you return to the editor.
- Git change markers, Richdown Diff, the Markdown commit diff, and HTML/PDF export are available in VS Code only.

</details>

## Contributing

Bug reports and pull requests are welcome in [GitHub Issues](https://github.com/StructWorks/richdown/issues). See [CONTRIBUTING.md](CONTRIBUTING.md) for building, testing, and releasing.

## Release notes

See [CHANGELOG.md](CHANGELOG.md).
