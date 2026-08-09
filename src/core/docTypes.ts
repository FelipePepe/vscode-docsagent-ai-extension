/**
 * The catalogue of documents DocsAgent knows how to produce.
 *
 * Everything that enumerates documents — the settings enum, the tree view, the
 * quick pick, the incremental metadata — reads from this one list, so adding a
 * document type means editing here rather than hunting for every place that
 * spells them out.
 */

/** DocTypeId is the stable identifier used in settings and metadata. */
export type DocTypeId =
  | 'readme'
  | 'architecture'
  | 'c4'
  | 'adr'
  | 'changelog'
  | 'technical'
  | 'functional'
  | 'database';

/** DocType describes one document as the user sees it. */
export interface DocType {
  id: DocTypeId;
  /** Label shown in the tree view and the quick pick. */
  label: string;
  /** One line explaining what the document covers. */
  description: string;
  /** Path of the generated file, relative to the configured output directory. */
  relPath: string;
}

const docTypes: readonly DocType[] = [
  {
    id: 'readme',
    label: 'README',
    description: 'What the project is, how to run it, and where to start reading',
    relPath: 'README.md',
  },
  {
    id: 'architecture',
    label: 'Architecture',
    description: 'Module layout, dependencies, and the reasoning behind them',
    relPath: 'architecture.md',
  },
  {
    id: 'c4',
    label: 'C4 Diagrams',
    description: 'Context and container diagrams, as Mermaid',
    relPath: 'c4.md',
  },
  {
    id: 'adr',
    label: 'Decision Records',
    description: 'Architecture decisions recovered from commit history',
    relPath: 'adr.md',
  },
  {
    id: 'changelog',
    label: 'Changelog',
    description: 'Release history grouped by tag',
    relPath: 'changelog.md',
  },
  {
    id: 'technical',
    label: 'Technical Guide',
    description: 'Stack, build, configuration, and environment',
    relPath: 'technical.md',
  },
  {
    id: 'functional',
    label: 'Functional Guide',
    description: 'Features and workflows from a user’s point of view',
    relPath: 'functional.md',
  },
  {
    id: 'database',
    label: 'Database Schema',
    description: 'Tables, columns, foreign keys, and stored packages',
    relPath: 'database.md',
  },
];

/** allDocTypes returns every document type, in presentation order. */
export function allDocTypes(): readonly DocType[] {
  return docTypes;
}

/** findDocType returns the document with the given id, or undefined. */
export function findDocType(id: string): DocType | undefined {
  return docTypes.find((d) => d.id === id);
}

/**
 * resolveDocTypes maps configured ids to document types, dropping any id the
 * catalogue does not know.
 *
 * Settings persist across upgrades, so a workspace can carry an id from a
 * version that defined it and this one does not. Skipping the unknown entry
 * keeps a stale setting from failing the whole run.
 */
export function resolveDocTypes(ids: readonly string[]): DocType[] {
  const out: DocType[] = [];
  for (const id of ids) {
    const found = findDocType(id);
    if (found) {
      out.push(found);
    }
  }
  return out;
}
