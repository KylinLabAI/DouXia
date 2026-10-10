# Folder-Based Guide Format

Use this format when the topic is broad, important, or likely to grow into a
complete learning guide.

Good fit:

- Broad concept or domain
- Framework
- Large SDK
- Platform
- Runtime
- Model family
- Production toolchain
- Complex workflow or process
- Product, feature area, operational process, business practice, research area,
  or knowledge base topic
- Topic with structure, architecture, workflow, examples, practical use,
  operational concerns, references, and troubleshooting

The goal is to support both quick orientation and deeper understanding without
forcing one long Markdown file to carry every detail.

## Folder Naming

Use the established topic name when it is already known in the notes tree. Use
kebab-case when creating a new folder unless the surrounding folder style uses a
different convention.

Examples:

```text
MediaPipe/
openai-agents-sdk/
quarterly-planning/
public-speaking-feedback/
customer-onboarding/
```

## Default File Layout

```text
[TopicName]/
  README.md
  01-overview-and-context.md
  02-core-concepts.md
  03-structure-and-workflow.md
  04-basic-usage-or-practice.md
  05-practical-use-cases.md
  06-resources-and-references.md
  assets/
```

Add optional files only when the topic needs them:

```text
  07-important-components-or-artifacts.md
  08-best-practices.md
  09-limitations-and-tradeoffs.md
  10-debugging-and-troubleshooting.md
  11-comparison-and-alternatives.md
  12-glossary.md
```

## README.md

Use the README as the folder index and reading path.

```markdown
# [Topic Name]

## Purpose
Explain what this folder covers and who it is for.

## Quick Summary
Summarize the topic in 3-6 bullets.

## Reading Path
1. Start with overview and context.
2. Learn the core concepts.
3. Understand the structure and workflow.
4. Try the basic usage or practical first step.
5. Read practical use cases and references when needed.

## Documents
- [Overview and Context](01-overview-and-context.md)
- [Core Concepts](02-core-concepts.md)
- [Structure and Workflow](03-structure-and-workflow.md)
- [Basic Usage or Practice](04-basic-usage-or-practice.md)
- [Practical Use Cases](05-practical-use-cases.md)
- [Resources and References](06-resources-and-references.md)
```

## 01-overview-and-context.md

Cover:

- What it is
- Why it exists
- What problem it solves
- Historical background, origin, or evolution, if useful
- Where it fits in the broader context
- What it is not
- Important milestones, ownership, or ecosystem shifts when relevant
- Interface snapshots or public/official overview images when the topic is a
  tool, product, UI, hardware item, or visual workflow

Keep this file readable for a beginner. Avoid deep internals here.

## 02-core-concepts.md

Cover:

- Main vocabulary
- Key abstractions
- Mental model
- Important assumptions
- Common beginner misunderstandings
- How the concepts relate to each other

Use small examples when definitions alone are too abstract.

## 03-structure-and-workflow.md

Cover:

- Main components, parts, phases, actors, or categories
- Data flow, request flow, media flow, build flow, process flow, or lifecycle
- Runtime architecture, system boundaries, process boundaries, or ownership
- Extension points, decision points, or handoff points
- Sequence diagrams, flow diagrams, tables, or responsibility maps when they
  clarify the topic
- Architecture diagrams, workflow diagrams, or annotated screenshots when they
  help readers picture the moving parts
- What happens internally or procedurally at a high level
- How the structure changes across common environments or situations, if
  relevant

This is the main file for deeper understanding. It can be more detailed than
the single-doc structure section, but it should still explain before it dives
into details.

## 04-basic-usage-or-practice.md

Cover:

- Installation, environment requirements, and configuration for tools or SDKs
- Minimal working example
- Common commands or API calls
- First verification step
- Common setup mistakes
- Screenshots, expected-output snapshots, or command output examples that help
  readers confirm they are doing the practice correctly
- For non-tool topics, a practical first-use walkthrough, starter example, or
  recommended first practice

Skip this file or rename it when the topic is a pure concept and has no setup
or practice step.

## 05-practical-use-cases.md

Cover:

- Real-world scenarios
- Typical patterns or integration patterns
- Operational concerns
- Performance, reliability, privacy, security, cost, governance, or quality
  considerations when relevant
- Best practices that matter in real usage
- Scaling, deployment, observability, maintenance, ownership, review cadence,
  or decision criteria when relevant

This file should connect the topic to practical decisions.

## 06-resources-and-references.md

Cover:

- Official documentation
- Source repositories
- Example projects
- Specs, papers, or design docs
- Related libraries, plugins, model files, toolchains, and platforms
- Learning resources
- Versioning or release channels when important
- Policies, regulations, internal standards, books, courses, or primary domain
  references when relevant

Prefer official, primary, or authoritative references when available.

## Optional Files

### 07-important-components-or-artifacts.md

Use when the topic has many APIs, modules, packages, commands, components,
roles, policies, artifacts, deliverables, or subareas.

### 08-best-practices.md

Use when the topic has important patterns for correctness, maintainability,
performance, reliability, security, cost, quality, governance, or repeatability.

### 09-limitations-and-tradeoffs.md

Use when limitations are important enough to need deeper treatment than one
section in a practical-use file.

### 10-debugging-and-troubleshooting.md

Use when setup, runtime behavior, integration, execution, adoption, review, or
handoff commonly fails in predictable ways.

### 11-comparison-and-alternatives.md

Use when the reader needs help deciding between similar tools, SDKs,
frameworks, standards, platforms, practices, vendors, methods, or approaches.

### 12-glossary.md

Use when the topic has many terms, acronyms, or domain-specific names.

## Document Navigation

Add previous/next navigation links at the bottom of every numbered document
file (not README.md). This lets readers move through the guide sequentially
without returning to the README each time.

> Only folder-based guides get this navigation. A folder that simply collects
> related standalone files (a "collection" folder) should not use it. To generate
> the block for an entire folder at once, run `python3 add_bottom_nav.py <folder>`
> from this `references/` directory (or pass `--check` to report missing blocks
> without writing).

Use this format at the end of each file, separated by a horizontal rule:

```markdown
---

| [← Previous: Overview and Context](01-overview-and-context.md) | [Next: Structure and Workflow →](03-structure-and-workflow.md) |
|:---|---:|
```

Rules:

- The first numbered document has no previous link — use the README instead:
  `[← Back to README](README.md)`
- The last numbered document has no next link — use the README instead:
  `[Back to README →](README.md)`
- Use the document's display title (not the filename) in the link text.
- Always include the `←` / `→` arrows for visual direction.
- Place the navigation block after all content, preceded by `---`.

Example for `02-core-concepts.md` in a 6-file guide:

```markdown
---

| [← Previous: Overview and Context](01-overview-and-context.md) | [Next: Structure and Workflow →](03-structure-and-workflow.md) |
|:---|---:|
```

Example for the first file `01-overview-and-context.md`:

```markdown
---

| [← Back to README](README.md) | [Next: Core Concepts →](02-core-concepts.md) |
|:---|---:|
```

Example for the last file `06-resources-and-references.md`:

```markdown
---

| [← Previous: Practical Use Cases](05-practical-use-cases.md) | [Back to README →](README.md) |
|:---|---:|
```

## Quality Checklist

Before finishing, verify:

- `README.md` has a clear purpose, quick summary, reading path, and document
  index.
- File names are numbered and stable.
- Each file has one clear responsibility.
- Structure, architecture, and workflow are not buried in setup or references.
- Practical steps are separated from conceptual explanation.
- Practical use concerns are specific, not generic.
- Optional files are only added when they reduce clutter or improve navigation.
- Links in `README.md` match actual file names.
- Every numbered document has previous/next navigation links at the bottom.
- `README.md` itself does not contain a bottom-navigate block.
- Navigation links use correct filenames and display titles.
- Images live under `assets/`, have useful alt text, are cited when sourced
  from the internet, and do not expose sensitive information.
