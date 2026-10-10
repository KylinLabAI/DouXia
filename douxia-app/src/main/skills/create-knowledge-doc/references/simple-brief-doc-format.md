# Simple Brief Doc Format

Use this format when the topic only needs a quick overview with pointers to
external resources. The document acts as a bookmark with context — enough to
remind the reader what the topic is, why it matters, and where to learn more.

Good fit:

- Quick bookmarking of a tool, library, article, or concept
- Summarizing content from one or more web links
- Creating a lightweight reference card for a topic the reader encountered
- Recording "what I found" notes during research
- Topics the reader may revisit later for deeper study
- Capturing a conference talk, blog post, or tutorial as a note

Not a good fit:

- The reader needs to understand internal structure or architecture
- The topic requires usage examples, setup steps, or workflow details
- Multiple distinct subtopics need separate treatment

## File Naming

Use kebab-case, same as other doc formats:

```text
topic-name.md
redis-overview.md
htmx-intro.md
webrtc-brief.md
```

## Template

```markdown
# [Topic Name]

## What It Is

Define the topic in 2–4 sentences. Cover what it is and what problem it
solves. Keep it concrete and jargon-free.

## Why It Matters

1–3 sentences on the value, relevance, or reason this is worth knowing.

## Key Highlights

Bullet list of the most important points. Aim for 3–7 bullets that capture
the essence. These can be features, capabilities, takeaways, or notable
facts.

- Highlight 1
- Highlight 2
- Highlight 3

## Related Topics

Optional. List 1–3 related concepts, tools, or alternatives with one-line
descriptions. Omit if there is nothing useful to cross-reference.

## References

List the primary sources. Always include the original URL when the doc was
created from a web link. Prefer official docs, repos, or authoritative
articles.

- [Title or description](URL)
- [Official documentation](URL)
```

## Depth Rules

- Keep the total length under 300 words (excluding references).
- Do not include architecture diagrams, workflow steps, or usage examples.
- Do not include sections like "Basic Usage", "High-Level Structure", or
  "Common Use Cases" — those belong in the full single-doc format.
- If you find yourself needing more depth, switch to the single-doc format.
- The `Key Highlights` section is the core value — spend most effort here.
- `Related Topics` is optional; omit it rather than padding with weak links.

## Quality Checklist

Before finishing, verify:

- The opening definition is understandable without prior knowledge.
- Key highlights are concrete, not vague marketing phrases.
- At least one reference URL is included.
- The document is short enough to scan in under 60 seconds.
- No sections from the full single-doc or folder-based format leaked in.
