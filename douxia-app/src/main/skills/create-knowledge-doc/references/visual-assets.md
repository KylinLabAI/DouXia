# Visual Assets Guidance

Use visual assets when they reduce cognitive load, make a workflow easier to
practice, or show an interface/result that prose cannot describe efficiently.

Do not add images as decoration. Each image should answer a reader question,
such as "what does this look like?", "where do I click?", "how do the parts
connect?", or "what output should I expect?"

## When To Add Images

Good candidates:

- Tool introductions with a console UI, desktop UI, web UI, dashboard, or IDE
  integration.
- Product or app notes where the interface is part of the mental model.
- Step-by-step setup guides where screenshots prevent misconfiguration.
- Architecture or workflow explanations with multiple actors, messages, phases,
  or state transitions.
- CLI tools where sample output helps readers recognize success or failure.
- Visual domains such as media, graphics, diagrams, maps, design systems, or
  charts.

Usually skip images when:

- A short code block or table is clearer.
- The image would be purely decorative.
- The source is unclear, copyrighted, or likely to disappear.
- The UI changes too frequently and would make the doc stale.

## Source Preference

Use this order:

1. Official documentation screenshots or product images.
2. Official source repository assets.
3. Standards, vendor, or project diagrams with clear usage terms.
4. Screenshots you create locally by running the tool or example.
5. Simple diagrams you create yourself, usually Mermaid for Markdown.
6. Generated illustrative images when no accurate public or local image exists.

Avoid random blog screenshots unless the license is clear and the source is
worth citing.

## Storage Convention

For a single Markdown document:

```text
topic-name.md
assets/
  topic-name-ui.png
  topic-name-workflow.png
```

For a folder-based guide:

```text
TopicName/
  README.md
  01-overview-and-context.md
  assets/
    overview-ui.png
    workflow-diagram.png
```

Use kebab-case asset filenames. Prefer descriptive names over generic names:

```text
mitmproxy-terminal-ui.png
mitmweb-flow-detail.png
android-studio-sdk-manager.png
request-lifecycle-diagram.svg
```

## Markdown Pattern

Use normal Markdown image links with useful alt text:

```markdown
![mitmweb flow detail screen](./assets/mitmweb-flow-detail.png)
```

Add a short sentence before or after the image to explain what the reader
should notice:

```markdown
The left panel lists captured flows; the right panel shows request, response,
and detail tabs.

![mitmweb flow detail screen](./assets/mitmweb-flow-detail.png)
```

When the image comes from the internet, cite it near the image or in the
references:

```markdown
Source: official mitmproxy documentation screenshot.
```

## Public Internet Images

When using public internet images:

- Prefer official or project-owned images.
- Download the image into the local `assets/` folder when allowed, so the note
  remains usable offline.
- Keep the original source URL in the `References` section.
- Do not use images that appear to be copied from paywalled content, books,
  courses, private docs, or unclear social media reposts.
- If the source license is unclear, use a text link instead of embedding the
  image, or create your own diagram.

## Generated or Self-Created Images

Use generated or self-created visuals when:

- There is no official screenshot.
- The real UI is noisy but the concept is simple.
- You need a conceptual diagram rather than a literal screenshot.
- You need to avoid exposing private data from local screenshots.

Label the visual honestly:

```markdown
The diagram below is an illustrative flow, not a screenshot from the product.
```

For technical diagrams, prefer Mermaid because it stays editable in Markdown.
Use SVG or PNG only when the visual cannot be represented clearly with Mermaid.

## Screenshot Hygiene

Before adding screenshots:

- Remove or blur tokens, emails, customer names, internal URLs, private IPs,
  credentials, cookies, and personal data.
- Prefer synthetic demo data.
- Crop to the relevant area.
- Keep images readable at normal Markdown preview width.
- Avoid huge files; compress PNG/JPEG assets when practical.

## Useful Visual Sections

Add a section such as `Interface Snapshots`, `Screenshots`, `What It Looks
Like`, or `Expected Output` when visual context is central to the topic.

For setup or usage docs, place screenshots near the relevant step instead of
collecting all images at the top.

For folder-based guides, use:

- `01-overview-and-context.md` for high-level screenshots.
- `03-structure-and-workflow.md` for architecture/workflow diagrams.
- `04-basic-usage-or-practice.md` for step-by-step screenshots.
- `10-debugging-and-troubleshooting.md` for error screens or diagnostic output.

## Final Checklist

Before finishing:

- Every image has meaningful alt text.
- Every public image has a source reference.
- Local asset paths work from the Markdown file that references them.
- The image adds practical clarity, not visual noise.
- Sensitive information is not exposed.
- Generated or illustrative visuals are labeled as such.
