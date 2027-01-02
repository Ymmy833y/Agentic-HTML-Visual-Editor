# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.3] - 2027-01-02

### Added

- Paste an image that is on the clipboard without HTML or text, such as a screen capture, to save it next to the document as `image.png`, `image-1.png`, and so on, and insert it at the caret. PNG, JPEG, GIF, and WebP are supported, and no existing file is overwritten. Comment fields work the same way, and also take a dropped image file
- Add **Browse...** to the image dialog, which picks an image file and fills in its path relative to the document. An image outside the workspace folder (or the document's folder, for a document outside the workspace) is refused with the reason. In VS Code for the Web, the button is left out for files on the browser's machine

### Changed

- Open the dialog for a diagram inserted from the toolbar as **Insert Mermaid Diagram**, without a **Delete** button, and add the diagram only when **Insert** is pressed
- Show the current zoom level with a diagram's zoom buttons, and disable **Zoom In** at 400% and **Zoom Out** at 50%
- Disable **Clear Formatting** while there is only a caret, where pressing it does nothing
- Keep the caret in the same list item or block after `Tab`, `Shift+Tab`, the list buttons, or a block type change made with the caret at its end, instead of moving it to the start of the next one
- Leave a block out of block type, code block, and list changes when the selection only reaches its start, as after a triple-click on the block above

### Fixed

- Let `Enter`, paste, deletion, block changes, and insertions work at the ends of a line that is not wrapped in a paragraph, and beside an image on such a line, including after a save or an undo
- Keep a line break right after formatted text, such as a bold word, when saving, instead of joining the two lines
- Show the new line on the first `Enter` at the end of annotated text that closes a blockquote or alert written without paragraphs
- Keep a line emptied by deleting its text when the text was formatted, followed a line break, or shared the paragraph with a link anchor, so that the next typing stays on it
- Keep a paragraph or heading that starts with a link anchor one line tall after its text is deleted and the file is reopened
- Keep the next typing in the right place after inserting a diagram before another diagram or a horizontal rule, or after deleting a diagram next to another one
- Insert no diagram, horizontal rule, table, or collapsible section into a collapsible section title that holds headings or paragraphs, as for a text-only title
- Keep the caret in place after a save, undo, dialog, or keyboard toolbar command in a document whose comment entries hold lists or tables, instead of moving it to the start of the document, and keep it out of the comment entries after an outside change
- Keep an image alone on the first or last line of a comment entry on its own line
- Keep text pasted or dropped into a comment field on one line when only its HTML source wraps it
- Change nothing on `Delete` in the empty line of a list item that holds a nested list, instead of removing the line
- Leave the table, list, or code block below unchanged on `Delete` in an empty line inside bold, italic, or inline code, and keep that line on `Enter`

### Security

- Update the development dependencies `ws` (8.23.4), `js-yaml` (4.3.3), `glob` (15.0.21), and `minimatch` (11.0.33) to patched versions

## [1.2.2] - 2026-12-17

### Security

- Update the development dependency `vite` (8.4.4) to a patched version

## [1.2.1] - 2026-12-16

This release updates the Agent Skill. Run `npx skills add Ymmy833y/Agentic-HTML-Visual-Editor` again to install the new version.

### Changed

- Ask whether to save the view's unsaved edits before **Add File to Chat** attaches the file, with **Save and Add** and **Add Without Saving**. The chat reads the file on disk, so these edits used to be left out without notice

### Fixed

- Agent Skill: describe PDF export as it works since 1.1.0, with text that can be selected and searched, and say that saving drops a byte order mark at the start of the file
- Follow a file renamed or moved while it is open in the visual editor, or one in a folder renamed or moved: the tab moves to the new path and keeps the unsaved edits, the dirty state, and the undo history, instead of staying on the old path. If the view cannot follow, the edits stay in it and can be written with **Save As**
- Keep a comment's body and replies when `Backspace`, `Delete`, or a word deletion removes the visible character next to the comment, and keep the line open when nothing visible is left on it
- Keep nested lists intact, in the document and in comment fields, when deleting, typing, pasting, cutting, or composing with an IME over a range that crosses list levels: both ends join on the line of the item where the range starts, and no item is left without a line of its own, showing its marker on the line of a nested item
- Apply `Tab`, `Shift+Tab`, and the list buttons to every selected item across list levels. With the caret in a nested item, the list buttons change only the list of that item, and only the button of that list's kind shows as pressed
- Let `Enter` leave a list from an empty item that holds a nested list: each `Enter` moves the item one level out, instead of splitting off an empty item that the next `Enter` turned back into the same shape
- Paste copied items with their nested items, and paste nested lists into a nested item from its level, keeping the nesting
- Apply Markdown-style triggers such as `## `, `- `, and `> ` in a table cell that holds plain text, as in a paragraph; the typed characters used to stay in the cell
- Convert the code block and horizontal rule triggers, three backticks and `---`, with `Shift+Enter` as well as `Enter`
- Stop text typed after a deletion from taking on the formatting of the deleted text, which the browser added as its own `b`, `font`, or `span` elements
- Return the focus to where it was, such as the document, a comment field, or a dialog field, when you come back to the view from another editor group or the terminal. Keystrokes used to go nowhere until you clicked, and a dialog put the focus on its first field
- Keep the focus in the Explorer when a single click opens an HTML file in the visual editor as the default editor, as for other files; a double click moves the focus to the editor

### Security

- Update DOMPurify, which Mermaid uses to sanitize diagrams, to 3.5.1
- Update the development dependencies `minimatch` (11.0.10) and `glob` (14.0.7) to patched versions

## [1.2.0] - 2026-11-19

This release updates the Agent Skill. Run `npx skills add Ymmy833y/Agentic-HTML-Visual-Editor` again to install the new version.

### Added

- Agent Skill: answer comments without reading the whole document. When an agent only answers comments, the new `references/replying.md` has it read the threads that wait for its answer and the lines around them
- Agent Skill: add `add_reply.py`, which appends a reply by `ai` with the current time to a comment and checks it as `check_comments.py` does. A reply that would add an error, contain a tag the editor forbids, or reach beyond its comment is not written
- Agent Skill: add `--status awaiting-reply` to `list_comments.py`, which lists the unresolved comments whose last entry is not by `ai`, and give each comment the `line` of the file where it starts
- Add **Add File to Chat** to the visual editor's title bar and the Command Palette, which attaches the open document to VS Code's chat. It appears in VS Code 1.96 or later while chat is enabled; the chat reads the file on disk, so unsaved visual edits are not included
- Select changes with check boxes in the sidebar's **Changes** tab, and accept or reject only those with **Accept Selected** or **Reject Selected**; the decision is one step to undo
- Undo and redo the draft in a comment field while the field has focus. Once the draft is back where it started, the keys continue with the document's history

### Changed

- Agent Skill: move how to write the content of an entry from `references/comments.md` to `references/replying.md`, and how to run `list_comments.py` and `check_comments.py` from `SKILL.md` to `references/comments.md`
- Include diagrams at the start or end of the document or a comment field in `Ctrl+A`, so deleting the selection removes them and copying it includes their source
- Leave one empty paragraph after deleting everything in the document or a comment field, and leave no empty block or container behind when a deleted range reaches the end of the last block
- Show a tooltip above its target when there is room, otherwise below it with a gap, and keep it shown while the pointer moves onto it; link hover hints behave the same way
- Copy only the formatting of the entries, not the look of the popup, when copying from the comment popup; pasting the entries no longer brings in the popup's background color

### Fixed

- Agent Skill: treat `center`, `dir`, `listing`, and `search` as block elements in `check_comments.py`, since a browser ends a comment's paragraph at them as well
- Start pasted text, and text typed with formatting, at the beginning of a line emptied by joining empty lines with `Backspace` or by deleting a range, instead of after a leftover empty line
- Put content joined with `Backspace` into a paragraph that ends with a line break, and text typed next, on that paragraph's empty last line
- Start a view opened right after resizing the comment popup or the sidebar with the new width and layout
- Keep the text buffer in step with a save when VS Code misses the change of the file, which could leave it empty or at the previous content

## [1.1.0] - 2026-11-01

### Added

- Select, copy, and search the text of an exported PDF. Body text is set in the bundled BIZ UDPGothic and BIZ UDGothic fonts, subset into the file; backgrounds, borders, images, diagrams, and list markers stay in the page image. Text that the fonts do not cover, or that a style such as transparency, a transform, or a shadow changes, stays in the image and is not searchable
- Write comment bodies and replies with the same formatting as the document: bold, italic, strikethrough, inline code, and links, plus headings, lists, code blocks, tables, and the other blocks, using the toolbar, the floating menu, and the document's keyboard shortcuts
- Add `check_comments.py` to the Agent Skill, which checks the markup of a document's comments, and update the comment references and `list_comments.py` to match

### Changed

- Let the comment popup be resized by dragging its right edge, instead of a fixed width of 30em; the width stays between a minimum and the width of the view, and carries over to other comments and other files, as the sidebar's width does

### Security

- Generate the nonce for the view's content security policy with stronger randomness
- Escape all occurrences in diagram markup, and correct the escaping of parentheses in stylesheet selectors
- Update `qs`, `serialize-javascript` (7.1.3), `minimatch` (11.0.3), and `glob` (14.0.3) to patched versions

## [1.0.1] - 2026-10-23

### Security

- Render Mermaid diagrams with the DOMPurify that the extension's lockfile resolves, now 3.4.17, instead of the older copy prebuilt into Mermaid's minified bundle, so dependency updates reach the view
- Override KaTeX, which Mermaid uses to typeset math in diagrams, to 0.18.2 or later, since Mermaid 11 still asks for the 0.16 series that contains a prototype pollution flaw
- Update the development dependencies `vitest` / `@vitest/coverage-v8` (4.1.12)

### Fixed

- List the versions of the bundled packages that the lockfile resolves in `THIRD_PARTY_NOTICES.md`, instead of those embedded in unused prebuilt copies inside Mermaid; the notices had named DOMPurify 3.4.12 and KaTeX 0.16.47

## [1.0.0] - 2026-10-10

Stable release following the 0.2.0 pre-release. The changes below are relative to 0.2.0.

### Added

- Find and replace text with `Ctrl+H` (`Cmd+Option+F` on macOS), including Replace All; comment bodies and replies are excluded, and replacing annotated text keeps its thread
- Review agent-written additions, deletions, and replacements using `ins`, `del`, and `data-change` marks; accept or reject a change from its popup, or all changes from the sidebar
- Export the open document as an A4 portrait PDF from the toolbar or **Visual Editor: Export as PDF** command; export uses a light theme, omits comment annotations, and keeps supported links clickable. Pages are images, so PDF text cannot be selected or searched; pending change marks must be accepted or rejected before export
- Offer to create a minimal HTML document when opening an empty or whitespace-only file; the file changes only when the user chooses this option
- Zoom Mermaid previews with the diagram controls or `Ctrl`+wheel (`Cmd`+wheel on macOS), with horizontal scrolling for wide diagrams; zoom affects only the preview and is not saved
- Open the comment at the caret with `Alt+Enter`, and indent or outdent code-block lines with `Tab` or `Shift+Tab`; `Tab` in ordinary document text keeps focus in the document

### Changed

- Require VS Code 1.90 or later, up from 1.86
- Resolve save conflicts by choosing the file version, the visual version, or both for each conflicting region before saving; canceling keeps the visual edits pending. A save in a hidden tab shows a notification that can bring its conflicts into view
- Resize the sidebar by dragging its edge and remember its width and open state across files; narrow sidebars show icon-only tabs with tooltips
- Support lists, tables, collapsible sections, horizontal rules, and Mermaid diagrams inside ordinary and alert blockquotes; `Backspace` at the start of the first line lifts that line out of the quote
- Apply formatting toggled at a caret to the next typed text, and let Clear Formatting remove fully selected blocks' styles as well as inline formatting
- Accept `px` and `%` for image width and height; a size without either suffix is treated as pixels
- Confirm multiline dialog input with `Enter` and insert a line break with `Shift+Enter`, including the Mermaid source dialog
- Allow visual undo, redo, and Revert File while the HTML text tab has unsaved changes, using the file on disk and leaving the text tab's edits intact; saving the visual view still requires saving the text tab first

### Fixed

- Move vertically between table cells with the up and down arrow keys at the cell's first or last displayed line, and preserve the table's total width and existing column proportions when inserting a column
- Keep bold, italic, and strikethrough from pasted HTML as semantic elements, remove obsolete formatting wrappers, and avoid inserting those elements into content that cannot contain them
- Refuse files whose non-UTF-8 bytes were decoded as replacement characters instead of saving damaged content; literal replacement characters in valid UTF-8 remain editable. Update non-UTF-8 encoding declarations when saving as UTF-8
- Avoid treating an intermediate file write as an external replacement; improve adjacent-line save merges, failed-save retry, and restoration of unsaved visual edits
- Fit long comment popups within the view, preserve their scroll position, emphasize the open annotation, and disable comment controls when the selection cannot create or open a comment
- Fall back to the workspace folder when a document-relative file link is not found, and resolve links starting with a single `/` from the document's workspace folder
- Keep code blocks readable in both high-contrast themes and keep the document's scroll position when focus returns to the editor
- Show the alert kind, such as Note or Warning, in the block type control while editing an alert's body
- Improve whole-document deletion performance for large documents
- Explain why splitting a visual editor tab leaves an empty group: multiple visual views of one file are unsupported

## [0.2.0] - 2026-10-01

Pre-release. Rebuilt from the ground up for long-term maintenance. Every feature of 0.1.12 carries over.

### Added

- Run in VS Code for the Web (such as vscode.dev) and in virtual workspaces, and work in untrusted workspaces
- Show the editor in Japanese when VS Code's display language is Japanese: the toolbar, menus, dialogs, command names, and notifications all follow it
- Sidebar at the left edge of the view that lists the headings by level and every comment thread in document order, with resolved threads marked; choosing an item moves to that spot, and a toolbar button opens and closes it
- Carry the document's `lang` over to the editing area, so the text is laid out in the language of the file rather than that of the UI
- Agent Skill that teaches AI agents how to write HTML for this editor and work with its review comments, installable with `npx skills add Ymmy833y/Agentic-HTML-Visual-Editor`

### Changed

- Require VS Code 1.86 or later (previously 1.85)
- Do not open a document in the WYSIWYG view when its body contains `script`, `iframe`, `object`, `embed`, `noscript`, `link`, `style`, `base`, or `meta`, or when it does not have exactly one `<body>` start tag followed by one end tag (an empty file included); a dialog explains why and offers to switch to the text editor, and the file is left untouched. Previously such tags were stripped and a document without `<body>` was opened as it was
- Neutralize `on*` event-handler attributes and URLs with a `javascript:`, `vbscript:`, or `data:text/html` scheme only inside the view, and write them back as they were when saving, so sanitizing never removes anything from the file
- Keep every line you did not edit exactly as it is on disk — whitespace, attribute quotes, tag case, and void-element spelling included — even after editing elsewhere in the document, and put a newly inserted block on its own line without indentation
- Keep `<b>` and `<i>` as written instead of rewriting them to `<strong>` and `<em>`; they are still recognized as bold and italic
- Report problems you can act on as notifications and record internal errors in the **Agentic HTML Visual Editor** output channel; a failed save or merge is always reported
- Open files in encodings other than UTF-8 and, when saving from the WYSIWYG view, convert them to UTF-8 with their characters intact
- Reach and operate the toolbar, menus, dialogs, and the comment popup with the keyboard alone (`Alt+F10` moves focus from the document to the toolbar), with a visible focus ring and roles and labels for screen readers

## [0.1.13] - 2026-10-01

### Security

- Update the transitive dependency `dompurify` to 3.4.16, and bump the overridden transitive dependencies `brace-expansion` (2.1.7 / 5.0.12) and `undici` (7.29.1) to patched versions

## [0.1.12] - 2026-09-23

### Added

- Find a comment thread by its `id` from the in-document search (Ctrl+F): a query found in a `<comment>`'s `id` highlights that comment's annotated text, scrolls to it, and opens its popup, interleaved in document order with ordinary text matches. Ids match as a plain substring, so a partial id such as `c-a1b2` works (the whole-word toggle is ignored for ids, match case still applies), and resolved threads are included. Escape closes the search panel first and leaves the revealed popup open for reading
- Step between comments with the arrow keys while the comment popup is open: `↑` / `←` shows the previous comment and `↓` / `→` the next, the same as the popup's ↑ / ↓ buttons, without moving the editor caret underneath. The keys are left alone inside the body/reply text boxes, with a modifier held, during IME composition, and while a confirmation dialog covers the popup

## [0.1.11] - 2026-09-15

### Added

- Copy button beside every code block in the WYSIWYG view: it copies the block's text exactly as written (no HTML markup, no selection needed), confirms with a transient *Copied* state and a status-bar message, and follows the block as the document scrolls or the window resizes. The buttons are drawn in a layer outside the editable content, so they never reach the saved HTML; Mermaid source blocks are excluded because they are edited through their own dialog

### Changed

- Let the WYSIWYG content area span the full width of the editor pane instead of capping it at 960px, so a wide window or a split group is used in full

## [0.1.10] - 2026-09-01

### Added

- Mermaid diagram support for `<pre class="mermaid">` and `<pre><code class="language-mermaid">` source blocks: the WYSIWYG view lazily loads a bundled Mermaid runtime, renders theme-aware previews, and provides toolbar insertion plus accessible source editing and deletion; each operation is undoable, invalid syntax remains editable, and generated SVG is never saved or copied in place of the original source

### Changed

- Rename the editor-switching command IDs from `ahve.openInVisualEditor` / `ahve.openInTextEditor` to `ahve.openInWysiwygEditor` / `ahve.openInHtmlEditor`, matching their visible command titles
- Consolidate clipboard export around **Copy as HTML** and remove the separate `ahve.copyAsConfluenceHtml` command
- Restrict VSIX contents to the runtime bundles, extension and Marketplace assets, manifest, documentation, and license files required by the published extension

### Fixed

- Keep HTML/WYSIWYG switching in the editor group and window where it was invoked, including when the same file is open in multiple groups or the command is used from an auxiliary window; opening the replacement before closing the source also keeps a last-tab group alive, while canceling the close restores the original state

## [0.1.9] - 2026-08-08

### Fixed

- Keep `<details>`, `<pre>`, and `<table>` structures whole when Backspace/Delete crosses their boundary, instead of letting the browser default discard a details body, move text inside the `<pre>` but outside its `<code>` wrapper, or dissolve the block beside a table into bare unwrapped text; the one edit that is meaningful at such an edge — dropping the empty block left behind and moving the caret into the neighbouring structure (a closed details' summary, a table's nearest cell) — is performed explicitly
- Keep inline comment annotations whole for deletions around them at every granularity, including word-wise `Ctrl+Backspace` / `Ctrl+Delete`: the hidden `<comment-body>` / `<comment-reply>` metadata is no longer mistaken for "the next thing to delete", and the deletion is reproduced over visible characters only
- Select body and reply text in the comment popup by dragging across it, so a note can be copied; a plain click still opens it for editing, and the empty-body placeholder still opens the editor on any press
- Split the surrounding list when a horizontal rule or a `<details>` is inserted from inside a list item, instead of nesting it where only `<li>` is valid; an ordered list continues its numbering below the split (honoring `start` and `reversed`), and an item left empty — along with a list shell left with no items — is removed
- Apply inline formatting (`Ctrl+B` / `Ctrl+I` / clear formatting) correctly over selections that span nested structure — comments, inline wrappers, code blocks, tables, and bare root-level text: a comment's hidden body and replies are never formatted, comments are never split or duplicated, applying the same format twice returns the document to the shape it started in, and the selection survives the toggle
- Convert lists from selections that span nested structure: a whole-document (`Ctrl+A`) selection now converts every block it holds, including root-level text not yet wrapped in a block, while leaving tables, `<details>`, code blocks, horizontal rules, and blockquotes it merely spans where they are; a conversion adjacent to an existing list of the same type merges into it, keeping that list's attributes and numbering
- Edit a document that is still empty: typing, Enter, Shift+Enter, IME composition, and paste each materialize a real paragraph rather than writing bare nodes directly under the root, and the toolbar's block-type and list commands now work on a document with no children at all; a composition that commits nothing rolls that paragraph back, so undo/redo has no phantom edit to restore

### Changed

- Compute the toolbar's active states from the segments the selection actually covers, so bold/italic/strikethrough/inline code follow a selection that spans tables, lists, and comments, and coalesce the recomputation onto one animation frame so a long drag no longer repeats the walk for every `selectionchange`

### Security

- Update overridden transitive dependencies: `brace-expansion` (2.1.4 / 5.0.9, covering the DoS advisory), `undici` 7.29.0, and `js-yaml` 4.3.1, plus `postcss` and `nanoid` in the lockfile

## [0.1.8] - 2026-07-23

### Fixed

- Correct the stale README version badge (`README.md` / `README_ja.md`), which still showed `0.1.6`, to match `package.json`

### Added

- CI check (`Badge version` workflow) that fails when the README version badge drifts from the `version` in `package.json`, so the badges can no longer fall out of sync unnoticed

## [0.1.7] - 2026-07-23

### Added

- Exit a code block by pressing Enter on its blank last line (a second Enter on an empty trailing line moves the caret to a new paragraph after the `<pre>`), matching the "Enter on an empty item exits the list" behavior

### Changed

- Follow any link in the WYSIWYG view with Ctrl+click (Cmd+click on macOS), leaving a plain click available for editing the link text; a hover hint explains this, and relative file links still open in a VS Code tab
- Unify the hover tooltips used across the toolbar, floating menu, and table menu/picker: each control now also exposes its tooltip text as an accessible name (`aria-label`) for icon-only and single-letter buttons, and the tooltip is cleared when its container hides or closes so it never lingers

### Fixed

- Support mixed inline content and line breaks inside blockquotes; Enter at the end of a bare blockquote keeps the caret on the new line via a transient placeholder that never reaches the saved HTML
- Shift+click a table cell to highlight the whole rectangular range back to the previously clicked cell and merge that range as a single cell
- Preserve the document wrapper when `<body>` is absent or unterminated: the doctype / `<html>` / `<head>` are kept verbatim instead of being dropped by the sanitizer on the next save, and an unedited save stays byte-equal

### Security

- Override vulnerable transitive dependencies (`brace-expansion`, `js-yaml`)

## [0.1.6] - 2026-07-16

### Added

- GitHub-style alert blockquotes stored as `<blockquote data-alert="...">` (`note`, `tip`, `important`, `warning`, `caution`), created from the block-type menu's Blockquote submenu or by typing `>note ` / `>tip ` / `>important ` / `>warning ` / `>caution ` at the start of a block; the WYSIWYG view supplies the label, icon, and accent colour without adding presentation markup to the saved HTML
- Insert images from the WYSIWYG toolbar using a relative path or HTTP/HTTPS URL, with optional alt text
- Open relative file links (e.g. `./notes.html`) from the WYSIWYG view in a VS Code tab instead of navigating the view away; the target is resolved safely within the document's workspace folder (or its own directory when outside a workspace)

### Changed

- Update the `html-result-output` Agent Skill to match this release

## [0.1.5] - 2026-07-12

### Changed

- Switch the active tab in either direction between the HTML text editor and WYSIWYG view in the same editor group, honoring VSCode's standard Save / Don't Save / Cancel close flow and leaving unrelated or already-open editor views intact
- Sync the WYSIWYG view into the HTML source only on an explicit save action (`Ctrl+S` / `Cmd+S` or the new toolbar save button) instead of pushing every edit immediately; unsaved changes are held in the view
- Apply the save as a three-way diff (git-style) against the document text the view last synced from, so changes made directly to the HTML while editing in the view are preserved; when both sides changed the same lines, both versions are kept (document side first) rather than using conflict markers
- Keep reflecting direct HTML changes into the view immediately while the view has no unsaved changes
- Migrate the WYSIWYG editor from `CustomTextEditorProvider` to a full `CustomEditorProvider` so its tab carries its own native dirty indicator (●), independent of the text editor tab: editing only the HTML source marks only the text tab dirty, editing only the WYSIWYG view marks only the WYSIWYG tab dirty, and editing both marks both
- Route WYSIWYG saves through VSCode's standard save lifecycle, so the editor now participates in Save/Don't Save prompts on close, auto-save (`files.autoSave`), Revert File, and hot-exit restore

### Added

- Toolbar save button with an unsaved-changes indicator dot
- Native dirty indicator (●) on the WYSIWYG tab, and support for Revert File and auto-save on the WYSIWYG editor
- VS Code-native undo/redo for WYSIWYG edits (`Ctrl+Z`, `Ctrl+Y` / `Ctrl+Shift+Z`), preserving the visual edit history across saves and merging undo/redo transitions with direct HTML edits

### Fixed

- Fix a race where saving twice in quick succession rolled back the second change: a stale document echo arriving after a save could remount the view with older content, discarding edits made during the round-trip
- Persist unsaved WYSIWYG changes on the extension side so they survive the webview being disposed — switching the same tab between the WYSIWYG view and the text editor silently discarded them; on reopen they are restored as unsaved content, three-way merged with any changes made directly to the HTML in the meantime. Unsaved content now uses VSCode's native custom-editor backup so hot exit restores it (a backup persisted by a previous version is migrated on first open)
- Compare lines with normalized line endings during the save-time merge (and re-join with the document's dominant EOL), so editing a CRLF document no longer degrades concurrent-edit merges into a whole-body duplicated conflict
- Keep the view content and its unsaved state when the merged save cannot be applied to the document, instead of silently syncing the view to the unsaved document text
- Render images referenced by relative paths (e.g. `./images/foo.png`) in the WYSIWYG view by resolving them against the document's directory; relative resource loading is scoped to the document's folder and its workspace folder (absolute/`file://` paths remain unresolved by design)
- Commit in-progress comment body/reply edits before save, close, outside click, and comment navigation so typed text is not lost; newly created comments now open directly in body-edit mode without scrolling the document
- Keep the comment popup bound to the same comment across save echoes and undo/redo remounts, or close it cleanly when the comment no longer exists
- Insert block-level pasted HTML beside the current paragraph/heading instead of producing invalid nested blocks or empty shells on save
- Trim empty boundary blocks from copied selections when the browser's range includes the edge of a following block that was not visibly selected
- Allow mouse and keyboard selection to extend across multiple paragraphs inside an open `<details>` body

## [0.1.4] - 2026-07-02

### Changed

- Strip comment annotations (`<comment>`, `<comment-body>`, `<comment-reply>`) from copied HTML so only the commented-on text (with its inline markup) is exported; previously this stripping applied only to the Confluence copy format

### Fixed

- Apply block-level commands (headings, paragraph, blockquote, code block, horizontal rule, details) and markdown-style shortcuts inside table cells that hold bare inline content with no block wrapper
- Scroll long comment threads inside the popup instead of letting them overflow the viewport

## [0.1.3] - 2026-06-26

### Added

- `Ctrl+Alt+1`–`6` / `Ctrl+Alt+0` as an alternative to the `Ctrl+Shift` heading/paragraph shortcuts, for platforms that reserve `Ctrl+Shift+<digit>` at the OS/IME level
- Type-at-boundary editing for inline comments: with the caret at a comment's leading or trailing edge, choose whether the next characters land inside or just outside the comment, with the caret colour indicating which side

### Fixed

- Make heading/paragraph keyboard shortcuts fire reliably by matching on `KeyboardEvent.code` instead of the shifted `key`
- Prevent inline comments from being lost, corrupted, or nested while editing their text or an adjacent range
- Keep comments whole across block merges and deletions of adjacent content
- Prevent the viewport from scrolling to the top when focus is restored after closing a dialog (link insertion, table picker)

## [0.1.2] - 2026-06-20

### Changed

- Use Imgur-hosted URL for the screenshot in README.md and README_ja.md to fix Marketplace image display

### Security

- Pin `undici` to 7.28.0 to address two security advisories

## [0.1.1] - 2026-06-19

### Added

- Extension icon (`assets/icon.png`)
- Publisher, repository, homepage, and bugs URL metadata in `package.json`

### Fixed

- Image paths in README.md and README_ja.md

## [0.1.0] - 2026-06-18

### Added

- Core WYSIWYG editor built on `contenteditable` with a custom command layer, without depending on rich-text frameworks
- Toolbar with block-type dropdown (paragraph, h1–h6), bold, italic, underline, strikethrough, inline code, and block code
- Floating format menu that appears on text selection
- Link insertion dialog
- Table structural editing: insert table, add/remove rows and columns, toggle header cells, merge/split cells, and column resize
- Comment system: inline highlight annotation with a popup thread, author/timestamp metadata, and resolved state with counterpart-edit guard
- In-document search widget (Ctrl+F)
- Collapsible `<details>` / `<summary>` block support
- List creation, nesting, and paragraph toggle for `<ul>` and `<ol>`
- Markdown-style block shortcuts: `#`–`######` for headings, `> ` for blockquotes, ` ``` ` for code blocks, `-` / `1.` for lists
- Custom tab icon and title to distinguish the WYSIWYG view from the default text editor
- Custom tooltip styling on toolbar buttons
- Inline formatting inheritance on Enter with browser tag normalization (`<b>` → `<strong>`, etc.)
- Clipboard paste normalization to strip browser-injected noise
- Caret position and empty-block editability preservation across save round-trips
- Sole-child `<img>` preservation during block serialization
- ESLint with typescript-eslint type-aware rules
- CI workflows for lint and tests (GitHub Actions, Node 24)
- Security pins for `serialize-javascript` (7.0.5) and `diff` (8.0.3)
