# Single Doc Format

Use this format when the topic is small, easy to understand, or only needs a
quick introduction.

Good fit:

- Concept
- Small tool
- Simple SDK or SDK feature
- Narrow API
- Protocol overview
- Lightweight workflow or process
- Business or domain topic
- Research summary
- Product or feature overview
- Learning note

The goal is to help the reader quickly understand what the topic is, why it
matters, how to picture it, how it works or is applied at a high level, and
where to learn more.

## File Naming

Use kebab-case:

```text
topic-name.md
google-mediapipe.md
websocket.md
quarterly-planning.md
public-speaking-feedback.md
```

## Template

```markdown
# [Topic Name]

## 1. What It Is
Define the topic in plain language. Keep this short and concrete.

## 2. Why It Matters
Explain the problem it solves, the value it provides, or why people care about
it.

## 3. Where It Fits
Place it in the broader context. Mention related domains, systems, teams,
standards, workflows, tools, or concepts.

## 4. Core Idea
Give the simplest mental model. This should help the reader remember what the
topic fundamentally means or does.

## 5. High-Level Structure / Architecture
Show the main parts, components, actors, phases, or categories and how they
relate. Keep this at mental-model level, not implementation-detail level.
Add a simple diagram or public/official screenshot when a visual mental model
would help more than prose.

## 6. Basic Workflow / Process
Describe the normal input -> processing -> output flow, lifecycle, process, or
usage sequence.

## 7. Key Concepts
Define the terms a reader must know before using, applying, or discussing the
topic.

## 8. Basic Usage / Example
Show minimal setup, commands, API usage, configuration, a practical example, or
a small walkthrough when relevant.
For tools, products, UIs, visual outputs, or step-by-step workflows, include
screenshots or expected-output snapshots when they make practice easier.

## 9. Common Use Cases
List practical scenarios where the topic is commonly useful.

## 10. Strengths and Limitations
Explain what it is good at, where it is weak, and important tradeoffs.

## 11. Related Topics / Alternatives
Briefly compare similar tools, methods, concepts, standards, APIs, frameworks,
or approaches.

## 12. References
Prefer official documentation, primary sources, source repositories, papers,
specifications, policies, standards, books, and high-quality learning resources.
```

## Depth Rules

- Include `High-Level Structure / Architecture` and `Basic Workflow / Process`
  even in a single doc.
- Keep structure, architecture, workflow, and process sections concise.
- Structure should answer: "What parts exist, and how should I picture them?"
- Workflow should answer: "What usually happens first, next, and last?"
- Do not turn a single doc into an internal design document or full handbook.
- If the topic is a pure concept, replace `Basic Usage / Example` with
  `Example`.
- If there is no meaningful architecture, explain the conceptual structure,
  process structure, or category structure instead of forcing fake components.

## High-Level Structure / Architecture Guidance

Use this section to show the topic's main building blocks.

For a tool, SDK, framework, or platform, consider:

- Inputs
- Main runtime or processing layer
- Core modules/components
- Extension points
- External dependencies
- Outputs

For a process, workflow, business topic, or domain guide, consider:

- Actors or roles
- Phases or stages
- Inputs and outputs
- Decision points
- Policies, rules, or constraints
- Related systems, teams, or documents

For a concept, standard, or protocol, consider:

- Actors
- Messages or data structures
- Rules or constraints
- State transitions
- Boundaries with adjacent concepts

Keep this section short. If it needs diagrams, use one simple Mermaid diagram
or a compact bullet list. Use a table when categories or responsibilities are
clearer than a diagram.

## Basic Workflow / Process Guidance

Use workflow to show the normal sequence of use, execution, or application.

Common workflow shapes:

- Input -> process -> output
- Install -> configure -> run -> inspect result
- Request -> validate -> process -> respond
- Author -> build -> deploy -> observe
- Capture -> transform -> infer -> postprocess -> consume
- Trigger -> decision -> action -> result
- Plan -> execute -> review -> improve

Use numbered steps when order matters. Use bullets when the flow is more
conceptual than sequential.

## Optional Sections

Add these only when they improve clarity:

```markdown
## Example
## Interface Snapshots / Expected Output
## Common Misunderstandings
## When To Use / When Not To Use
## Glossary
## Open Questions
```

## Quality Checklist

Before finishing, verify:

- The first section explains the topic without relying on unexplained jargon.
- The problem, value, or purpose is clear.
- The structure or architecture is high level and readable.
- The workflow gives the reader a practical mental sequence.
- Key concepts are defined before advanced usage.
- Usage examples are minimal and copyable when relevant.
- Screenshots, diagrams, or expected-output snapshots are included when they
  make the topic easier to understand or practice.
- Image assets are local, readable, cited when sourced from the internet, and
  free of sensitive data.
- Limitations are honest and not buried.
- References include official, primary, or authoritative sources when
  available.
