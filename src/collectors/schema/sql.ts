import type { Column, PlSqlPackage, Parameter, Routine, Table } from './types';

/**
 * Parsers for SQL DDL.
 *
 * These read declarations, not arbitrary SQL: `CREATE TABLE`, `ALTER TABLE …
 * ADD CONSTRAINT`, and Oracle's `CREATE PACKAGE`. A full SQL grammar would be
 * a project of its own, and documents only need the shape of the schema.
 */

/** stripComments removes -- line comments and block comments. */
export function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (!inDouble && ch === "'") {
      // Two quotes in a row are an escaped quote inside the literal, not the
      // end of it followed by the start of another.
      if (inSingle && next === "'") {
        out += "''";
        i += 2;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      i += 1;
      continue;
    }

    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      out += ch;
      i += 1;
      continue;
    }

    if (!inSingle && !inDouble && ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        // Newlines are preserved so line numbers reported later stay true.
        if (sql[i] === '\n') {
          out += '\n';
        }
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/** unquoteIdentifier strips the quoting a dialect puts around a name. */
export function unquoteIdentifier(raw: string): string {
  const trimmed = raw.trim();
  const first = trimmed[0];
  const last = trimmed.at(-1);
  if (
    (first === '"' && last === '"') ||
    (first === '`' && last === '`') ||
    (first === '[' && last === ']')
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** splitQualifiedName separates an optional schema prefix from the name. */
export function splitQualifiedName(raw: string): { schema?: string; name: string } {
  // Splitting on the dot only outside quotes keeps `"my.table"` in one piece.
  const parts: string[] = [];
  let current = '';
  let quote: string | undefined;

  for (const ch of raw.trim()) {
    if (quote) {
      if (ch === quote) {
        quote = undefined;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      quote = ch === '[' ? ']' : ch;
      current += ch;
      continue;
    }
    if (ch === '.') {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);

  const name = unquoteIdentifier(parts.pop() ?? '');
  const schema = parts.length > 0 ? unquoteIdentifier(parts.join('.')) : undefined;
  return schema ? { schema, name } : { name };
}

/**
 * splitTopLevel splits a comma-separated list, ignoring commas nested inside
 * parentheses or string literals.
 *
 * `NUMERIC(10, 2)` and `CHECK (x IN ('a', 'b'))` both contain commas that do
 * not separate column definitions.
 */
export function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let quote: string | undefined;

  for (const ch of body) {
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  if (current.trim() !== '') {
    parts.push(current);
  }
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

/** matchBalanced returns the text inside the parentheses starting at openIndex. */
function matchBalanced(text: string, openIndex: number): { body: string; end: number } | undefined {
  let depth = 0;
  let quote: string | undefined;

  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { body: text.slice(openIndex + 1, i), end: i };
      }
    }
  }
  return undefined;
}

/** lineOf returns the one-based line number of an offset. */
function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

const CONSTRAINT_KEYWORDS = /^(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|KEY|INDEX|EXCLUDE)\b/i;

/**
 * One identifier, quoted or bare. Quoted forms come first because they may
 * contain the spaces and dots the bare form uses as boundaries.
 */
const IDENT = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[^\s(.,;]+)`;

/** A possibly schema-qualified name, such as `app."order items"`. */
const QUALIFIED = String.raw`${IDENT}(?:\.${IDENT})*`;

/**
 * parseSqlTables extracts every CREATE TABLE in a file.
 *
 * ALTER TABLE statements are applied afterwards so a schema split across
 * migrations — the common case — ends up as one description rather than a
 * table plus a set of disconnected fragments.
 */
export function parseSqlTables(sql: string, file: string): Table[] {
  const text = stripComments(sql);
  const tables = new Map<string, Table>();

  const createRe = new RegExp(
    String.raw`CREATE\s+(?:GLOBAL\s+TEMPORARY\s+|TEMPORARY\s+|TEMP\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})\s*\(`,
    'gi',
  );

  let match: RegExpExecArray | null;
  while ((match = createRe.exec(text)) !== null) {
    const openIndex = match.index + match[0].length - 1;
    const balanced = matchBalanced(text, openIndex);
    if (!balanced) {
      continue;
    }

    const { schema, name } = splitQualifiedName(match[1] as string);
    const table: Table = {
      name,
      ...(schema ? { schema } : {}),
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(text, match.index) },
      origin: 'sql',
    };

    for (const part of splitTopLevel(balanced.body)) {
      if (CONSTRAINT_KEYWORDS.test(part)) {
        applyTableConstraint(table, part);
        continue;
      }
      const column = parseColumnDefinition(part);
      if (column) {
        table.columns.push(column);
      }
    }

    promoteInlineReferences(table);
    tables.set(table.name.toLowerCase(), table);
    createRe.lastIndex = balanced.end;
  }

  applyAlterStatements(text, tables);
  return [...tables.values()];
}

/** parseColumnDefinition reads one `name TYPE modifiers` clause. */
function parseColumnDefinition(part: string): Column | undefined {
  const match = /^("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s+(.+)$/s.exec(part.trim());
  if (!match) {
    return undefined;
  }

  const name = unquoteIdentifier(match[1] as string);
  const rest = (match[2] as string).trim();

  // The type runs until the first modifier keyword, which keeps parameterised
  // types like NUMERIC(10,2) and TIMESTAMP WITH TIME ZONE intact.
  const typeMatch =
    /^([A-Za-z][\w]*(?:\s+(?:PRECISION|VARYING|ZONE|TIME|LOCAL))*(?:\s*\([^)]*\))?(?:\s+WITH(?:OUT)?\s+TIME\s+ZONE)?(?:\s*\[\s*\])?)/i.exec(
      rest,
    );
  const type = (typeMatch?.[1] ?? rest.split(/\s+/)[0] ?? '').trim();
  const modifiers = rest.slice(type.length);

  const notNull = /\bNOT\s+NULL\b/i.test(modifiers);
  const primary = /\bPRIMARY\s+KEY\b/i.test(modifiers);
  const unique = /\bUNIQUE\b/i.test(modifiers);

  const defaultMatch = /\bDEFAULT\s+('(?:[^']|'')*'|[^\s,]+(?:\([^)]*\))?)/i.exec(modifiers);
  const referencesMatch = new RegExp(
    String.raw`\bREFERENCES\s+(${QUALIFIED})\s*(?:\(\s*([^)]+)\s*\))?`,
    'i',
  ).exec(modifiers);

  const column: Column = {
    name,
    type,
    primary,
    unique: unique || primary,
    // A primary key column is not nullable even when NOT NULL is left implicit.
    nullable: !notNull && !primary,
  };

  if (defaultMatch) {
    column.default = (defaultMatch[1] as string).trim();
  }
  if (referencesMatch) {
    const target = splitQualifiedName(referencesMatch[1] as string);
    const targetColumn = referencesMatch[2]
      ? unquoteIdentifier((referencesMatch[2] as string).split(',')[0] ?? '')
      : 'id';
    column.references = { table: target.name, column: targetColumn };
  }

  return column;
}

/** applyTableConstraint handles a table-level PRIMARY KEY, UNIQUE or FOREIGN KEY. */
function applyTableConstraint(table: Table, part: string): void {
  const named = /^CONSTRAINT\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s+(.*)$/is.exec(
    part.trim(),
  );
  const constraintName = named ? unquoteIdentifier(named[1] as string) : undefined;
  const clause = named ? (named[2] as string) : part;

  const fk = new RegExp(
    String.raw`FOREIGN\s+KEY\s*\(\s*([^)]+)\)\s*REFERENCES\s+(${QUALIFIED})\s*(?:\(\s*([^)]+)\s*\))?`,
    'i',
  ).exec(clause);
  if (fk) {
    const columns = (fk[1] as string).split(',').map((c) => unquoteIdentifier(c));
    const target = splitQualifiedName(fk[2] as string);
    const targetColumns = fk[3]
      ? (fk[3] as string).split(',').map((c) => unquoteIdentifier(c))
      : ['id'];

    table.foreignKeys.push({
      columns,
      referencesTable: target.name,
      referencesColumns: targetColumns,
      ...(constraintName ? { name: constraintName } : {}),
    });

    for (const [index, columnName] of columns.entries()) {
      const column = table.columns.find((c) => c.name.toLowerCase() === columnName.toLowerCase());
      if (column && !column.references) {
        column.references = {
          table: target.name,
          column: targetColumns[index] ?? targetColumns[0] ?? 'id',
        };
      }
    }
    return;
  }

  const pk = /PRIMARY\s+KEY\s*\(\s*([^)]+)\)/i.exec(clause);
  if (pk) {
    for (const raw of (pk[1] as string).split(',')) {
      const columnName = unquoteIdentifier(raw);
      const column = table.columns.find((c) => c.name.toLowerCase() === columnName.toLowerCase());
      if (column) {
        column.primary = true;
        column.unique = true;
        column.nullable = false;
      }
    }
    return;
  }

  const uq = /UNIQUE\s*(?:KEY\s+\S+\s*)?\(\s*([^)]+)\)/i.exec(clause);
  if (uq) {
    const columnNames = (uq[1] as string).split(',').map((c) => unquoteIdentifier(c));
    // A multi-column unique constraint does not make each column unique on its
    // own, so only a single-column constraint marks the column.
    if (columnNames.length === 1) {
      const column = table.columns.find(
        (c) => c.name.toLowerCase() === columnNames[0]!.toLowerCase(),
      );
      if (column) {
        column.unique = true;
      }
    }
  }
}

/** promoteInlineReferences turns column-level REFERENCES into foreign keys. */
function promoteInlineReferences(table: Table): void {
  for (const column of table.columns) {
    const ref = column.references;
    if (!ref) {
      continue;
    }
    const already = table.foreignKeys.some(
      (fk) => fk.columns.length === 1 && fk.columns[0]?.toLowerCase() === column.name.toLowerCase(),
    );
    if (!already) {
      table.foreignKeys.push({
        columns: [column.name],
        referencesTable: ref.table,
        referencesColumns: [ref.column],
      });
    }
  }
}

/** applyAlterStatements folds ALTER TABLE changes into already-parsed tables. */
function applyAlterStatements(text: string, tables: Map<string, Table>): void {
  const alterRe = new RegExp(
    String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})\s+([\s\S]*?);`,
    'gi',
  );

  let match: RegExpExecArray | null;
  while ((match = alterRe.exec(text)) !== null) {
    const { name } = splitQualifiedName(match[1] as string);
    const table = tables.get(name.toLowerCase());
    // A migration can alter a table created in another file entirely; without
    // its definition there is nothing here to attach the change to.
    if (!table) {
      continue;
    }

    const action = match[2] as string;

    const addConstraint = /ADD\s+(?:CONSTRAINT\s+\S+\s+)?((?:FOREIGN|PRIMARY|UNIQUE)[\s\S]*)$/i.exec(
      action,
    );
    if (addConstraint) {
      const constraintName = /ADD\s+CONSTRAINT\s+(\S+)/i.exec(action)?.[1];
      applyTableConstraint(
        table,
        constraintName
          ? `CONSTRAINT ${constraintName} ${addConstraint[1] as string}`
          : (addConstraint[1] as string),
      );
      continue;
    }

    const addColumn = /ADD\s+(?:COLUMN\s+)?(?!CONSTRAINT\b)([\s\S]+)$/i.exec(action);
    if (addColumn) {
      const column = parseColumnDefinition((addColumn[1] as string).trim());
      if (column && !table.columns.some((c) => c.name.toLowerCase() === column.name.toLowerCase())) {
        table.columns.push(column);
      }
    }
  }
}

/**
 * parsePlSqlPackages extracts Oracle stored packages.
 *
 * The specification is what documents need: it is the contract other code
 * calls. A body is noted when present, because a specification without one is
 * a declaration that nothing implements yet.
 */
export function parsePlSqlPackages(sql: string, file: string): PlSqlPackage[] {
  const text = stripComments(sql);
  const packages = new Map<string, PlSqlPackage>();

  const specRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:EDITIONABLE\s+|NONEDITIONABLE\s+)?PACKAGE\s+(?!BODY\b)([^\s]+)\s+(?:IS|AS)\b([\s\S]*?)\bEND\b/gi;

  let match: RegExpExecArray | null;
  while ((match = specRe.exec(text)) !== null) {
    const { name } = splitQualifiedName(match[1] as string);
    packages.set(name.toLowerCase(), {
      name,
      routines: parseRoutines(match[2] as string),
      source: { file, line: lineOf(text, match.index) },
      hasBody: false,
    });
  }

  const bodyRe = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:EDITIONABLE\s+|NONEDITIONABLE\s+)?PACKAGE\s+BODY\s+([^\s]+)\s+(?:IS|AS)\b/gi;
  while ((match = bodyRe.exec(text)) !== null) {
    const { name } = splitQualifiedName(match[1] as string);
    const existing = packages.get(name.toLowerCase());
    if (existing) {
      existing.hasBody = true;
      continue;
    }
    // A body whose specification lives in another file still tells us the
    // package exists and is implemented.
    packages.set(name.toLowerCase(), {
      name,
      routines: [],
      source: { file, line: lineOf(text, match.index) },
      hasBody: true,
    });
  }

  return [...packages.values()];
}

/** parseRoutines reads the PROCEDURE and FUNCTION declarations of a package spec. */
function parseRoutines(spec: string): Routine[] {
  const routines: Routine[] = [];
  const routineRe = /\b(PROCEDURE|FUNCTION)\s+([A-Za-z_][\w$#]*)\s*(\()?/gi;

  let match: RegExpExecArray | null;
  while ((match = routineRe.exec(spec)) !== null) {
    const kind = (match[1] as string).toUpperCase() as 'PROCEDURE' | 'FUNCTION';
    const name = match[2] as string;

    let parameters: Parameter[] = [];
    let cursor = match.index + match[0].length;

    if (match[3]) {
      const balanced = matchBalanced(spec, cursor - 1);
      if (balanced) {
        parameters = splitTopLevel(balanced.body).map(parseParameter);
        cursor = balanced.end + 1;
      }
    }

    const routine: Routine = { name, kind, parameters };

    if (kind === 'FUNCTION') {
      const returnMatch = /^\s*RETURN\s+([A-Za-z_][\w$.%]*(?:\s*\([^)]*\))?)/i.exec(
        spec.slice(cursor),
      );
      if (returnMatch) {
        routine.returns = (returnMatch[1] as string).trim();
      }
    }

    routines.push(routine);
  }

  return routines;
}

/** parseParameter reads `name [IN|OUT|IN OUT] TYPE [:= default]`. */
function parseParameter(raw: string): Parameter {
  const match = /^([A-Za-z_][\w$#]*)\s+(IN\s+OUT|OUT|IN)?\s*([\s\S]+)$/i.exec(raw.trim());
  if (!match) {
    return { name: raw.trim(), type: 'UNKNOWN', mode: 'IN' };
  }

  const modeRaw = (match[2] ?? 'IN').toUpperCase().replace(/\s+/g, ' ');
  const mode: Parameter['mode'] =
    modeRaw === 'OUT' ? 'OUT' : modeRaw === 'IN OUT' ? 'IN OUT' : 'IN';

  // A default value is not part of the type.
  const type = (match[3] as string).split(/:=|\bDEFAULT\b/i)[0]?.trim() ?? 'UNKNOWN';

  return { name: match[1] as string, type, mode };
}

/** looksLikeOracle reports whether the SQL uses Oracle-only syntax. */
export function looksLikeOracle(sql: string): boolean {
  return /\b(VARCHAR2|NUMBER\s*\(|CLOB|NCLOB|SYSDATE|CREATE\s+(?:OR\s+REPLACE\s+)?PACKAGE|CREATE\s+SEQUENCE|\bDUAL\b)/i.test(
    sql,
  );
}
