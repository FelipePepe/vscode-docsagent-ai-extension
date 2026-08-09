# DocsAgent

A VS Code extension that writes your project's documentation from the
repository itself — the code, the Git history, and the database schema — using
the language model you already have in the editor.

## What it produces

| Document | Contents |
| --- | --- |
| README | What the project is, how to run it, how it is laid out |
| Architecture | Modules, dependencies, boundaries, and the reasoning behind them |
| C4 Diagrams | Context and container diagrams as Mermaid |
| Decision Records | ADRs recovered from commits that look like real decisions |
| Changelog | Releases grouped by tag, written as user-facing changes |
| Technical Guide | Stack, build, configuration, environment, tests |
| Functional Guide | Features and workflows from the outside |
| Database Schema | Tables, columns, foreign keys, stored packages, ER diagram |

## How it works

Nothing is guessed from the file names. Four collectors gather evidence
first:

- **Git** — commits with the files each one touched, tags, contributors.
- **Workspace** — the file tree, languages, entry points, manifests.
- **Code** — exported functions, classes and types with their doc comments;
  HTTP routes; CLI commands; environment variables and their defaults; build
  scripts; test files; and which modules import which.
- **Schema** — tables, columns, foreign keys and stored routines.

That evidence is assembled into a brief per document and handed to the model
VS Code provides. No API key, no external service: it uses your existing
Copilot entitlement, and asks your permission the first time.

## Document templates

Every document has a declared skeleton in `src/core/templates.ts`: its title,
its purpose, who it is written for, and an ordered list of sections. Each
section states what it must cover and which forms the content should take — a
table, fenced commands, a Mermaid diagram, a subsection per item.

One definition serves both paths. The prompt turns the skeleton into an
outline the model must follow; the fallback renderer turns the same skeleton
into headings it fills with collected facts. A reader meets the same
structure either way.

Sections declare the evidence they depend on, and a section whose evidence is
absent is dropped rather than left empty — a repository with no database gets
no schema chapter, and the model is told not to add one back. An empty
heading reads as an omission by the writer; an absent one is a fact about the
repository.

## Database schema support

The schema is read from source, so it works without a database connection or
credentials.

| Source | Files |
| --- | --- |
| SQL DDL | `*.sql` — `CREATE TABLE`, `ALTER TABLE`, constraints |
| Oracle PL/SQL | `*.sql`, `*.pks`, `*.pkb`, `*.pls` — stored packages |
| Prisma | `schema.prisma` |
| TypeORM | `*.entity.ts` |
| Drizzle | `pgTable` / `mysqlTable` / `sqliteTable` |
| Django | `models.py` |
| GORM | Go structs with `gorm:` tags |

Relations declared by model class are resolved back to the table they refer
to, so a Prisma `Product` and a SQL `products` end up as one entity rather
than two.

This is also what answers *"which tables use table X?"* — the database
document lists, for each table, the tables holding a foreign key into it.

## Commands

| Command | What it does |
| --- | --- |
| `DocsAgent: Generate All Documentation` | Generates every configured document |
| `DocsAgent: Generate Single Document…` | Picks one and regenerates it unconditionally |
| `DocsAgent: Refresh Changed Sections` | Regenerates only what the evidence changed for |
| `DocsAgent: Check Docs Consistency` | Reports hand edits and paths that no longer exist |
| `DocsAgent: Open Preview` | Opens the Markdown preview |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `docsagent.outputDir` | `docs` | Where documents are written |
| `docsagent.docTypes` | all | Which documents to generate |
| `docsagent.model` | *(empty)* | Preferred model family; empty picks the first available |
| `docsagent.incremental` | `true` | Skip documents whose evidence has not changed |
| `docsagent.oracle.packagesDir` | *(empty)* | Extra directory holding PL/SQL package files |

## Incremental generation

Each document records a hash of the evidence it was built from, in
`docs/.docsagent-meta.json`. A document whose evidence has not changed is
skipped, so a second run costs nothing and burns no model quota.

A document you have edited by hand is detected and left alone; *Generate
Single Document* overwrites it when you mean to.

## Without a language model

If no model is available — none configured, consent declined, quota
exhausted — documents are still written from the collected facts alone:
schema tables, ER diagrams, release history, layout. They say plainly at the
bottom that no model was involved.

## Development

```bash
pnpm install
pnpm run compile     # typecheck and bundle
pnpm test            # 231 unit and integration tests
pnpm run watch       # rebuild on change, then press F5
```

Use pnpm, never npm. `pnpm-workspace.yaml` holds a one-week `minimumReleaseAge`,
so a version published in the last seven days will not install — that is the
setting working, not a broken install.

Press **F5** to open an Extension Development Host with the extension loaded.

To try the collectors against a repository without launching the editor:

```bash
pnpm dlx vite-node -c scripts/vite.smoke.config.ts scripts/smoke.ts -- /path/to/repo
pnpm dlx vite-node -c scripts/vite.smoke.config.ts scripts/render.ts -- /path/to/repo database
```

## Limits

- Schemas built at runtime — by a loop, a factory, a helper — are not seen.
  Only declarations are read.
- A live database connection is out of scope: it would mean shipping native
  drivers per platform inside the `.vsix`.
- The model's output is not verified against the evidence. *Check Docs
  Consistency* catches paths that no longer exist, not claims that were never
  true.
