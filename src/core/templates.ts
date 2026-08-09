import type { DocTypeId } from './docTypes';

/**
 * The skeleton of each document.
 *
 * Structure is declared once, here, and consumed twice: the prompt turns it
 * into an instruction for the model, and the fallback renderer turns it into
 * headings it fills with collected facts. Keeping one definition is what makes
 * a document recognisably the same shape whether or not a model was involved.
 */

/** Block is the kind of content a section is meant to carry. */
export type Block =
  | 'prose'
  | 'table'
  | 'code'
  | 'mermaid-flowchart'
  | 'mermaid-er'
  | 'mermaid-c4-context'
  | 'mermaid-c4-container'
  | 'mermaid-sequence'
  | 'subsection-per-item';

/** Section is one heading of a document and what belongs under it. */
export interface Section {
  /** Heading text, without the leading hashes. */
  heading: string;
  /** Heading depth: 2 for a top-level section, 3 for a nested one. */
  level: 2 | 3;
  /** What the section must cover, addressed to whoever writes it. */
  brief: string;
  /** The forms the content should take. */
  blocks: Block[];
  /**
   * Evidence this section depends on. A section whose evidence is absent is
   * dropped rather than left as an empty heading, which is what makes the
   * same template work for a repository with no database and one with three.
   */
  requires?: Evidence;
}

/** Evidence names a fact the collectors either found or did not. */
export type Evidence =
  | 'git'
  /** Any persistence at all: tables, stored routines, or a database driver. */
  | 'persistence'
  | 'tables'
  | 'routines'
  | 'routes'
  | 'commands'
  | 'envVars'
  | 'scripts'
  | 'symbols'
  | 'tests';

/** DocTemplate is the full skeleton of one document. */
export interface DocTemplate {
  id: DocTypeId;
  /** Level-1 title; `{project}` is replaced with the repository name. */
  title: string;
  /** One line under the title saying what the document is for. */
  purpose: string;
  /** Who the document is written for. */
  audience: string;
  sections: Section[];
}

const templates: Record<DocTypeId, DocTemplate> = {
  readme: {
    id: 'readme',
    title: '{project}',
    purpose: 'What this project is, and how to get it running.',
    audience: 'someone who has just cloned the repository and has an hour',
    sections: [
      {
        heading: 'Summary',
        level: 2,
        brief:
          'What the project does and who it is for, in one paragraph. Name the problem it solves, in concrete terms.',
        blocks: ['prose'],
      },
      {
        heading: 'What it does',
        level: 2,
        brief:
          'The main capabilities, one short subsection each, drawn from the commands, routes and exported API.',
        blocks: ['prose', 'subsection-per-item'],
      },
      {
        heading: 'Getting started',
        level: 2,
        brief:
          'Prerequisites with versions, install steps, and the first command that produces visible output.',
        blocks: ['prose', 'code'],
      },
      {
        heading: 'Usage',
        level: 2,
        brief:
          'The commands or entry points a user invokes, each with what it does and when to reach for it.',
        blocks: ['table', 'code'],
        requires: 'commands',
      },
      {
        heading: 'Configuration',
        level: 2,
        brief: 'The environment variables and settings that matter, with their defaults.',
        blocks: ['table'],
        requires: 'envVars',
      },
      {
        heading: 'How the source is organised',
        level: 2,
        brief: 'The main directories and what lives in each, so a newcomer knows where to look.',
        blocks: ['table'],
      },
      {
        heading: 'Development',
        level: 2,
        brief: 'How to build, test and run locally.',
        blocks: ['code', 'table'],
        requires: 'scripts',
      },
    ],
  },

  architecture: {
    id: 'architecture',
    title: 'Architecture: {project}',
    purpose: 'How the system is put together, and why it is arranged this way.',
    audience: 'an engineer about to make a change that crosses module boundaries',
    sections: [
      {
        heading: 'Overview',
        level: 2,
        brief: 'What kind of system this is and the shape of it, in two or three paragraphs.',
        blocks: ['prose'],
      },
      {
        heading: 'Module map',
        level: 2,
        brief:
          'The significant modules: what each is responsible for and what it depends on, then the dependencies as a diagram.',
        blocks: ['table', 'mermaid-flowchart'],
      },
      {
        heading: 'Modules in detail',
        level: 2,
        brief:
          'A subsection per module that matters, naming its exported entry points and explaining what passes through it. Cite file paths.',
        blocks: ['subsection-per-item', 'prose'],
        requires: 'symbols',
      },
      {
        heading: 'Data flow',
        level: 2,
        brief:
          'One or two important paths traced end to end: what enters, which modules it crosses, what comes out.',
        blocks: ['prose', 'mermaid-sequence'],
      },
      {
        heading: 'Boundaries and layering',
        level: 2,
        brief:
          'Which modules may depend on which, and what the layout implies about intended boundaries.',
        blocks: ['prose'],
      },
      {
        heading: 'Persistence',
        level: 2,
        brief: 'How the system stores state and what the schema is shaped around.',
        blocks: ['prose'],
        requires: 'tables',
      },
      {
        heading: 'Decisions and trade-offs',
        level: 2,
        brief:
          'What the structure implies was chosen, and what it costs. Mark inference as inference.',
        blocks: ['prose'],
      },
    ],
  },

  c4: {
    id: 'c4',
    title: 'C4 model: {project}',
    purpose: 'The system drawn at the context and container levels.',
    audience: 'someone who needs the shape of the system before its detail',
    sections: [
      {
        heading: 'System context',
        level: 2,
        brief:
          'The system, the people who use it, and the external systems it talks to. A paragraph per boundary explaining what crosses it.',
        blocks: ['mermaid-c4-context', 'prose'],
      },
      {
        heading: 'Containers',
        level: 2,
        brief:
          'The separately runnable or deployable parts, then a table of technology, responsibility and how each is reached.',
        blocks: ['mermaid-c4-container', 'table'],
      },
      {
        heading: 'Components',
        level: 2,
        brief:
          'For the most substantial container, its internal modules and the reasoning behind the grouping.',
        blocks: ['mermaid-flowchart', 'prose'],
        requires: 'symbols',
      },
      {
        heading: 'Key interactions',
        level: 2,
        brief: 'The most important flow the evidence supports, as a sequence.',
        blocks: ['mermaid-sequence', 'prose'],
      },
    ],
  },

  adr: {
    id: 'adr',
    title: 'Decision records: {project}',
    purpose: 'The architectural decisions recoverable from this repository’s history.',
    audience: 'someone asking why the system is the way it is',
    sections: [
      {
        heading: 'How these were derived',
        level: 2,
        brief:
          'One paragraph on what these records are based on and what that means for their reliability.',
        blocks: ['prose'],
      },
      {
        heading: 'ADR-NNN: <title>',
        level: 2,
        brief:
          'One record per decision, oldest first. Status and date; Context drawn from the commit body with hashes cited; Decision stated plainly; Consequences in both directions — what it makes easy and what it makes hard; Evidence listing the commits and files.',
        blocks: ['subsection-per-item', 'prose'],
        requires: 'git',
      },
    ],
  },

  changelog: {
    id: 'changelog',
    title: 'Changelog: {project}',
    purpose: 'What changed in each release, from the point of view of someone using it.',
    audience: 'a user deciding whether to upgrade',
    sections: [
      {
        heading: 'About this changelog',
        level: 2,
        brief:
          'One sentence on what the entries are derived from and how releases are grouped. Where the repository has no history at all, say that instead.',
        blocks: ['prose'],
      },
      {
        heading: 'Unreleased',
        level: 2,
        brief:
          'Work since the last tag, grouped under Added, Changed, Fixed, Removed and Security — only the headings with entries.',
        blocks: ['prose'],
        requires: 'git',
      },
      {
        heading: '<version> — <date>',
        level: 2,
        brief:
          'One section per release, newest first. A one-sentence theme where the release is substantial, then grouped entries written as user-facing statements rather than restated commit subjects.',
        blocks: ['subsection-per-item', 'prose'],
        requires: 'git',
      },
    ],
  },

  technical: {
    id: 'technical',
    title: 'Technical guide: {project}',
    purpose: 'Everything needed before changing the code.',
    audience: 'an engineer joining the project',
    sections: [
      {
        heading: 'Stack',
        level: 2,
        brief: 'Languages, runtimes and their versions, from the manifests.',
        blocks: ['table'],
      },
      {
        heading: 'Dependencies',
        level: 2,
        brief:
          'The ones that matter, what each is for, and what replacing it would involve. Skip the trivial ones.',
        blocks: ['table', 'prose'],
      },
      {
        heading: 'Building',
        level: 2,
        brief: 'Every build and packaging command, what it produces, and where it lands.',
        blocks: ['code', 'table'],
        requires: 'scripts',
      },
      {
        heading: 'Configuration',
        level: 2,
        brief:
          'Every environment variable and setting: name, purpose, default, and which files read it. Exhaustive — a missing variable is a broken deployment.',
        blocks: ['table'],
        requires: 'envVars',
      },
      {
        heading: 'Running locally',
        level: 2,
        brief: 'The shortest path from clone to running.',
        blocks: ['code', 'prose'],
      },
      {
        heading: 'Testing',
        level: 2,
        brief: 'How tests are organised, how to run them, and what they cover.',
        blocks: ['prose', 'code'],
        requires: 'tests',
      },
      {
        heading: 'Code map',
        level: 2,
        brief:
          'The significant modules and their exported entry points, with file paths. Enough to find the right file without grep.',
        blocks: ['table'],
        requires: 'symbols',
      },
      {
        heading: 'Persistence',
        level: 2,
        brief: 'Schema, migrations, and how the database is reached.',
        blocks: ['prose', 'table'],
        requires: 'tables',
      },
      {
        heading: 'Extending it',
        level: 2,
        brief: 'Where a new feature of the obvious kinds would go.',
        blocks: ['prose'],
      },
    ],
  },

  functional: {
    id: 'functional',
    title: 'Functional guide: {project}',
    purpose: 'What the software does, described from the outside.',
    audience: 'someone using the software rather than building it',
    sections: [
      {
        heading: 'Purpose',
        level: 2,
        brief: 'What this is for and who uses it.',
        blocks: ['prose'],
      },
      {
        heading: 'Capabilities',
        level: 2,
        brief:
          'A subsection per feature: what it does, when you would use it, and what it produces.',
        blocks: ['subsection-per-item', 'prose'],
      },
      {
        heading: 'Interface reference',
        level: 2,
        brief:
          'Every command, endpoint or public entry point: name, what it does, inputs, outputs. Complete, not a selection.',
        blocks: ['table'],
        requires: 'commands',
      },
      {
        heading: 'Endpoints',
        level: 2,
        brief: 'Every HTTP route: method, path, what it does, and what it returns.',
        blocks: ['table'],
        requires: 'routes',
      },
      {
        heading: 'Workflows',
        level: 2,
        brief:
          'The two or three journeys a user actually takes, step by step, naming the commands or endpoints at each step.',
        blocks: ['prose', 'mermaid-sequence'],
      },
      {
        heading: 'Behaviour and rules',
        level: 2,
        brief: 'Defaults, validation, and what is skipped or refused and why.',
        blocks: ['prose', 'table'],
      },
      {
        heading: 'Failure modes',
        level: 2,
        brief:
          'What happens when something is unavailable, refused or malformed, and what the user sees.',
        blocks: ['table', 'prose'],
      },
    ],
  },

  database: {
    id: 'database',
    title: 'Database: {project}',
    purpose: 'The data model: what is stored, how it relates, and what depends on it.',
    audience: 'anyone about to write a query or change a table',
    sections: [
      {
        heading: 'Overview',
        level: 2,
        brief:
          'Which database, how the schema is declared and where, and what the data model is about. Ground every sentence in a table, column or file that exists.',
        blocks: ['prose'],
        requires: 'persistence',
      },
      {
        heading: 'Entity relationships',
        level: 2,
        brief: 'Every table, its key columns, and every relationship, with crow’s-foot cardinality.',
        blocks: ['mermaid-er'],
        requires: 'tables',
      },
      {
        heading: 'Tables',
        level: 2,
        brief:
          'A subsection per table, in dependency order. What it holds and why; its columns with type, key, nullability, default and reference target; which tables reference it; **which code reads from and writes to it**, with file and line; and where it is declared. The list of call sites is the part a reader needs before changing a column.',
        blocks: ['subsection-per-item', 'table'],
        requires: 'tables',
      },
      {
        heading: 'Relationships',
        level: 2,
        brief: 'The foreign keys: from, to, and what the relationship means in the domain.',
        blocks: ['table'],
        requires: 'tables',
      },
      {
        heading: 'Stored routines',
        level: 2,
        brief:
          'Each routine: signature, parameter modes, and what it appears to do. Note a specification with no body.',
        blocks: ['subsection-per-item', 'table'],
        requires: 'routines',
      },
      {
        heading: 'Access patterns',
        level: 2,
        brief:
          'How the application reaches the data, naming the driver or ORM package that was actually detected. If no driver was detected, omit this section entirely rather than describing what a typical application would do.',
        blocks: ['prose', 'table'],
        requires: 'persistence',
      },
    ],
  },
};

/**
 * Documents that are only worth writing when their subject exists.
 *
 * A database guide for a repository with no database is not a short document,
 * it is a wrong one: asked for sections about a schema, a model will describe
 * the schema such a project would plausibly have. The fix is not to ask.
 */
const REQUIRED_EVIDENCE: Partial<Record<DocTypeId, Evidence>> = {
  database: 'persistence',
};

/**
 * isWorthWriting reports whether a document has a subject at all.
 *
 * Returning false is a result, not a failure: the caller reports the document
 * as skipped with the reason, which tells the reader more than a page of
 * hedged prose about a database that does not exist.
 */
export function isWorthWriting(id: DocTypeId, available: ReadonlySet<Evidence>): boolean {
  const required = REQUIRED_EVIDENCE[id];
  return required === undefined || available.has(required);
}

/** templateFor returns the skeleton of one document. */
export function templateFor(id: DocTypeId): DocTemplate {
  return templates[id];
}

/** allTemplates returns every skeleton. */
export function allTemplates(): DocTemplate[] {
  return Object.values(templates);
}

/**
 * applicableSections drops the sections whose evidence is missing.
 *
 * An empty heading is worse than an absent one: it reads as an omission by the
 * writer rather than as a fact about the repository.
 */
export function applicableSections(
  template: DocTemplate,
  available: ReadonlySet<Evidence>,
): Section[] {
  return template.sections.filter((s) => s.requires === undefined || available.has(s.requires));
}

/** renderOutline turns a template into the outline given to the model. */
export function renderOutline(
  template: DocTemplate,
  projectName: string,
  available: ReadonlySet<Evidence>,
): string {
  const lines = [
    `Title: # ${template.title.replace('{project}', projectName)}`,
    `Purpose: ${template.purpose}`,
    `Written for: ${template.audience}`,
    '',
    'Sections, in this order:',
  ];

  for (const [index, section] of applicableSections(template, available).entries()) {
    const hashes = '#'.repeat(section.level);
    lines.push('', `${index + 1}. \`${hashes} ${section.heading}\``);
    lines.push(`   ${section.brief}`);
    lines.push(`   Include: ${section.blocks.map(describeBlock).join('; ')}.`);
  }

  const dropped = template.sections.length - applicableSections(template, available).length;
  if (dropped > 0) {
    lines.push(
      '',
      `${dropped} further section${dropped === 1 ? ' was' : 's were'} omitted from this outline because the repository has no such evidence. Do not add them back.`,
    );
  }

  return lines.join('\n');
}

function describeBlock(block: Block): string {
  switch (block) {
    case 'prose':
      return 'full prose paragraphs';
    case 'table':
      return 'a Markdown table';
    case 'code':
      return 'fenced code blocks with real commands';
    case 'mermaid-flowchart':
      return 'a Mermaid `flowchart` diagram';
    case 'mermaid-er':
      return 'a Mermaid `erDiagram`';
    case 'mermaid-c4-context':
      return 'a Mermaid `C4Context` diagram';
    case 'mermaid-c4-container':
      return 'a Mermaid `C4Container` diagram';
    case 'mermaid-sequence':
      return 'a Mermaid `sequenceDiagram`';
    case 'subsection-per-item':
      return 'a level-3 subsection per item';
  }
}
