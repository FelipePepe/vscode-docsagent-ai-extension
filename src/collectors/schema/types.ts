import type { Dialect, PackageRef } from '../packages';

/** ColumnRef points at one column of one table. */
export interface ColumnRef {
  table: string;
  column: string;
}

/** Column is one field of a table. */
export interface Column {
  name: string;
  /** Declared type, as written in the source. */
  type: string;
  primary: boolean;
  unique: boolean;
  nullable: boolean;
  default?: string;
  /** Set when the column points at another table. */
  references?: ColumnRef;
  /** Comment or docstring attached to the column, when the source has one. */
  comment?: string;
}

/** ForeignKey is a relationship between two tables. */
export interface ForeignKey {
  /** Columns on this table, in order. */
  columns: string[];
  /** Table the key points at. */
  referencesTable: string;
  /** Columns on the referenced table, in order. */
  referencesColumns: string[];
  /** Constraint name, when the source names it. */
  name?: string;
}

/** SourceRef locates a definition in the repository. */
export interface SourceRef {
  /** Path relative to the repository root. */
  file: string;
  /** One-based line number of the definition. */
  line: number;
}

/** UsageKind is what a piece of code does with a table. */
export type UsageKind = 'read' | 'write' | 'delete' | 'define' | 'reference';

/** Usage is one place in the code that touches a table. */
export interface Usage {
  file: string;
  line: number;
  kind: UsageKind;
  /** The matched statement, trimmed to one readable line. */
  excerpt: string;
}

/** Table is one relation. */
export interface Table {
  name: string;
  /** Schema or namespace qualifier, when the source gives one. */
  schema?: string;
  columns: Column[];
  foreignKeys: ForeignKey[];
  source: SourceRef;
  /** Where the definition was recovered from. */
  origin: SchemaOrigin;
  comment?: string;
  /**
   * Places in the code that read from or write to this table.
   *
   * This is the answer to "which parts of the application use this table",
   * which a foreign-key list cannot give: most code touches a table without
   * any relationship being involved.
   */
  usages: Usage[];
}

/** SchemaOrigin is the kind of source a table was recovered from. */
export type SchemaOrigin = 'sql' | 'prisma' | 'typeorm' | 'drizzle' | 'django' | 'gorm';

/** Parameter is one argument of a stored procedure. */
export interface Parameter {
  name: string;
  type: string;
  /** Direction as declared: IN, OUT, or IN OUT. */
  mode: 'IN' | 'OUT' | 'IN OUT';
}

/** Routine is one procedure or function inside a package. */
export interface Routine {
  name: string;
  kind: 'PROCEDURE' | 'FUNCTION';
  parameters: Parameter[];
  /** Return type, for functions. */
  returns?: string;
}

/** PlSqlPackage is one Oracle stored package. */
export interface PlSqlPackage {
  name: string;
  routines: Routine[];
  source: SourceRef;
  /** True when a PACKAGE BODY was found, not only the specification. */
  hasBody: boolean;
}

/** Schema is everything recovered about the repository's persistence layer. */
export interface Schema {
  dialect: Dialect;
  tables: Table[];
  plsqlPackages: PlSqlPackage[];
  packages: PackageRef[];
  /** Files that contributed a definition, relative to the repository root. */
  sources: string[];
}

/** emptySchema is the result for a repository with no persistence layer. */
export function emptySchema(dialect: Dialect = 'unknown'): Schema {
  return { dialect, tables: [], plsqlPackages: [], packages: [], sources: [] };
}

/**
 * findReferencingTables returns the tables holding a foreign key into the
 * named table.
 *
 * This is the "which applications use table X" question, answered from the
 * schema rather than from a text search: a name match would also hit comments,
 * unrelated identifiers, and any string that happens to spell the same word.
 */
export function findReferencingTables(schema: Schema, tableName: string): Table[] {
  const target = tableName.toLowerCase();
  return schema.tables.filter((table) =>
    table.foreignKeys.some((fk) => fk.referencesTable.toLowerCase() === target) ||
    table.columns.some((c) => c.references?.table.toLowerCase() === target),
  );
}

/** findTable returns the table with the given name, matched case-insensitively. */
export function findTable(schema: Schema, tableName: string): Table | undefined {
  const target = tableName.toLowerCase();
  return schema.tables.find((t) => t.name.toLowerCase() === target);
}
