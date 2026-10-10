---
name: create-knowledge-doc
description: Create, rewrite, split, or standardize Markdown knowledge documents for concepts, tools, SDKs, frameworks, products, processes, workflows, domains, research topics, business topics, and learning notes. Use this skill whenever the user asks to create a document, intro doc, overview, guide, notes, learning document, explanation, tool introduction, process guide, domain guide, topic folder, brief doc, quick reference, bookmark note, or asks what sections a document should contain. Choose among three formats — a simple brief doc for quick overviews with reference links, a compact single-document format for moderate topics, and a folder-based guide for broad topics — then include structure/workflow at the right depth, and add screenshots, public reference images, generated visuals, or diagrams when they make the topic easier to understand and practice.
---

# Create Knowledge Doc

Create consistent Markdown knowledge documents for concepts, tools, SDKs,
frameworks, products, processes, workflows, domains, research topics, business
topics, and similar learning notes.

The goal is to help readers build a correct mental model first, then understand
why the topic matters, how it is structured, how it works, how to use or apply
it, and where to learn more.

## Core Decision

Choose one of three formats before writing.

### Simple Brief Doc

Use a short Markdown file when the topic only needs a quick overview and
pointers to external resources. The document acts as a bookmark with
context — enough for the reader to remember what the topic is, why it
matters, and where to learn more.

Good fit:

- The topic can be summarized in under 300 words.
- The main value is recording a link, article, talk, or discovery for later.
- The reader needs orientation only, not usage details or architecture.
- The source material is an external web page, blog post, or article.
- The user asks for a "brief doc", "quick note", "bookmark note",
  "quick reference", or "simple intro with link".

### Single Doc

Use one Markdown file when the topic is small, stable, or only needs a quick
introduction.

Good fit:

- The topic can be explained clearly in about 300–2,500 words.
- There are only a few core concepts.
- Usage, application, or setup is simple.
- The reader mostly needs orientation, not deep implementation knowledge.
- The topic is a concept, small tool, SDK feature, API, protocol, process,
  domain note, business topic, research summary, or learning note.

### Folder-Based Guide

Use a folder with multiple Markdown files when the topic is broad, important,
or likely to grow.

Good fit:

- The topic has many concepts, workflows, examples, references, use cases, or
  operational details.
- The reader needs both beginner orientation and deeper understanding.
- The document would naturally exceed about 2,500 words.
- There are 3 or more major subtopics.
- The topic is a framework, platform, large SDK, product area, broad domain,
  operational process, business practice, research area, or recurring knowledge
  base topic.

If uncertain, start with a simple brief doc or a single doc. Promote to the
next format when the document outgrows its current level.

## Reference Files

Read the matching reference **completely — from first line to last line** —
before creating or restructuring documents. Do not truncate or skip the end of
the file; critical sections such as Document Navigation rules and Quality
Checklists are often at the bottom.

| File | When to use |
|---|---|
| `references/simple-brief-doc-format.md` | Use when creating a short overview doc with reference links (under 300 words). |
| `references/single-doc-format.md` | Use when creating or rewriting one compact introduction document. |
| `references/folder-based-guide-format.md` | Use when creating or reorganizing a multi-file topic folder. |
| `references/visual-assets.md` | Use when screenshots, public internet images, generated visuals, diagrams, or local assets would make the document easier to understand. |

If a reference file cannot be found in the workspace, proceed using the format guidance provided in this prompt and inform the user that the reference file is missing.

## Simple Brief Doc Format

Follow `references/simple-brief-doc-format.md`.

## Single Doc Format

Follow `references/single-doc-format.md`.

## Folder-Based Guide Format

Follow `references/folder-based-guide-format.md`.

**Mandatory — bottom-navigation:** every folder-based guide MUST include
`bottom-navigate` at the bottom of each numbered document file (excluding
`README.md`). This is required by the knowledge-base convention. See the
"Bottom Navigation Policy" section below and the Document Navigation rules in
the reference file. A helper script, `references/add_bottom_nav.py <folder>`,
generates the block for an entire folder.

## Bottom Navigation Policy

Bottom-navigation (`bottom-navigate`) is required **only for folder-based
guides** — a folder whose documents form a numbered sequence about one specific
topic (e.g. `01-overview-and-context.md` → `NN-...md`).

- Add the block to the bottom of every numbered `.md` file in the guide.
- `README.md` never receives bottom-navigation; it already provides the reading
  path and document index.
- A **collection folder** — one that merely holds several related but
  independent files without a single reading sequence — does NOT get
  bottom-navigation, even if some files are numbered. Promote a collection into a
  folder-based guide (with a `README.md` reading path) only when the topic truly
  warrants sequential reading.
- Use each target document's display title (its H1 heading), not the filename,
  as the link text, and keep the `←` / `→` arrows.
- Generate the block with `references/add_bottom_nav.py <folder>`, or write it
  by hand following the Document Navigation rules in
  `references/folder-based-guide-format.md`.

## URL-Based Document Creation

When the user provides a URL as the source for a document, fetch the web
page content first and use it as reference material for writing.

### Reading the URL

1. Try `fetch_webpage` first — it is faster and cheaper:
   ```
   fetch_webpage(urls=["<target_url>"], query="main content")
   ```
2. If `fetch_webpage` fails (HTTP 403, empty content, anti-bot block,
   JavaScript-rendered page), fall back to the `read-web-link` skill's
   browser-based approach. Read the `read-web-link` skill instructions
   and follow its workflow to open the page with the VS Code integrated
   browser and extract content from the accessibility snapshot.
3. Extract: page title, main body text, author, date, key metadata.

### Using the Content

- The fetched content is **reference material**, not the document itself.
  Synthesize and restructure it into the chosen format (brief doc, single
  doc, or folder-based guide) — do not copy-paste raw page content.
- Always include the source URL in the References section.
- If the page content is insufficient for the chosen format, tell the user
  and suggest a simpler format or ask for additional sources.
- For multiple URLs on the same topic, read all URLs and merge the content
  into one document. List all source URLs in References.

## Writing Workflow

Follow this process when creating or updating documents:

1. **Search for existing coverage** — before creating a new document,
   search the workspace (using `grep_search`, `semantic_search`, or
   `file_search`) for existing documents that already cover the same
   topic, partially or fully. If existing coverage is found:
   - **Merge** — pull relevant content from the existing docs into the
     new file. Consolidate, don't just append. Resolve conflicts and
     remove redundancy.
   - **Decide on cleanup** — if the old document is now fully
     superseded, recommend deleting it (with user confirmation). If it
     still has value beyond the merged topic, remove only the
     overlapping sections and add a cross-reference to the new file.
   - **Report** — tell the user which existing files were found, what
     was merged, and whether any files should be deleted or trimmed.
2. **Choose the right folder** — examine the workspace folder structure
   (using `list_dir` on the root and relevant subdirectories) to
   understand the existing organizational scheme — numbered prefixes,
   topic groupings, naming conventions, nesting depth. Then:
   - **Match by topic** — find the folder whose scope best fits the new
     document's subject (e.g., a security doc belongs under a security
     folder, not a generic root).
   - **Match by depth** — place the file at the same hierarchy level as
     similar documents. Don't drop a leaf-level file into a category
     root, or nest it deeper than peers.
   - **Match naming conventions** — adopt the same prefix/numbering
     scheme, casing style, and separator (hyphens vs. underscores) used
     by sibling files.
   - **Ask when ambiguous** — if two or more folders are equally valid,
     ask the user rather than guessing.
   - Never dump files into the workspace root or into an unrelated
     folder just because it's convenient.
3. Read the existing note or folder before changing it.
4. Identify whether the target should be a simple brief doc, single doc, or
   folder-based guide.
5. Preserve existing facts and useful local wording.
6. Add missing sections from the selected format.
7. Keep structure, architecture, workflow, and process details at the correct
   depth for the selected format.
8. Add visual assets when they materially improve understanding or practice:
   UI screenshots, architecture diagrams, workflow snapshots, command output
   examples, public reference images, or generated visuals.
9. Read `references/visual-assets.md` before sourcing or creating images.
10. Update README indexes when adding, removing, or renaming files.
11. **Folder-based guides: add bottom-navigation** — for every numbered
    document file (excluding `README.md`), append the `bottom-navigate` block
    (rules in `references/folder-based-guide-format.md`, policy above). Run
    `references/add_bottom_nav.py <folder>` to generate it for the whole folder,
    or write it by hand. Do not add bottom-navigation to collection folders or
    to `README.md`.
12. Put uncertain claims under `Open Questions` or `To Verify` instead of
    presenting them as facts.
13. **Run the Quality Checklist** — if the reference file for the chosen
    format contains a Quality Checklist section, verify every item in that
    checklist against the produced output before declaring done. Fix any
    violations before finishing.

## Style Rules

- Write for readers who may be new to the topic.
- Prefer clear explanations over marketing language.
- Use concrete examples after the mental model, not before it.
- Use diagrams, tables, or examples when relationships or flow are hard to
  understand in prose.
- Use screenshots or images for tools, products, UI workflows, hardware,
  architecture, visual outputs, and step-by-step practice where a reader would
  otherwise need to imagine the interface or result.
- Keep headings stable and predictable across topics.
- Use numbered filenames for multi-doc guides.
- Use kebab-case filenames.
- Store document images locally under an `assets/` folder next to the Markdown
  that references them; avoid hotlinking when the doc should remain portable.
- Prefer official screenshots, product docs, source repositories, or clearly
  licensed/public assets for internet-sourced images. Cite the source near the
  image or in `References`.
- If no suitable public image exists, create a simple diagram, screenshot from
  a local reproduction, or generated illustrative image and label it clearly.
- Prefer official, primary, or authoritative references for active tools,
  products, APIs, standards, regulations, policies, and domain topics.
- For fast-changing topics, verify current names, versions, product status,
  rules, dates, and official recommendations before writing definitive claims.

## Output Expectations

When asked to create or rewrite a document, produce Markdown files in the
requested location. When asked only for a format or template, provide the
template directly in the answer.

After editing files, summarize:

- Which format was used
- Which files changed
- Any important assumptions, missing information, or references still needing
  verification
