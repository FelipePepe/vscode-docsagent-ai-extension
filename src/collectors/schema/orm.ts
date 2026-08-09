import type { Column, Table } from './types';

/**
 * Parsers for schemas declared in application code.
 *
 * Each reads the declaration syntax of one framework. They deliberately do not
 * evaluate the code: a schema built by a loop or a helper function will be
 * missed, and that is the accepted limit of reading source as text.
 */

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

/** matchBraces returns the text inside the braces starting at openIndex. */
function matchBraces(text: string, openIndex: number): { body: string; end: number } | undefined {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { body: text.slice(openIndex + 1, i), end: i };
      }
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ Prisma */

/**
 * parsePrisma reads `model` blocks from a schema.prisma file.
 *
 * Relation fields carry the target model as their type, but the column that
 * actually exists in the database is the scalar named in `@relation(fields:)`.
 * Reporting the scalar is what makes the output match the real table.
 */
export function parsePrisma(source: string, file: string): Table[] {
  const tables: Table[] = [];
  const modelRe = /^\s*model\s+([A-Za-z_]\w*)\s*\{/gm;

  let match: RegExpExecArray | null;
  while ((match = modelRe.exec(source)) !== null) {
    const openIndex = source.indexOf('{', match.index);
    const balanced = matchBraces(source, openIndex);
    if (!balanced) {
      continue;
    }

    const modelName = match[1] as string;
    const table: Table = {
      name: modelName,
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(source, match.index) },
      origin: 'prisma',
    };

    // Relation scalars are collected first so the field loop can tell a real
    // column from the virtual relation field that points at it.
    const relationScalars = new Set<string>();
    for (const line of balanced.body.split('\n')) {
      const fields = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(line);
      if (fields) {
        for (const name of (fields[1] as string).split(',')) {
          relationScalars.add(name.trim());
        }
      }
    }

    for (const rawLine of balanced.body.split('\n')) {
      const line = rawLine.trim();
      if (line === '' || line.startsWith('//')) {
        continue;
      }

      // Block attributes configure the model, not a column.
      if (line.startsWith('@@')) {
        const mapped = /@@map\("([^"]+)"\)/.exec(line);
        if (mapped) {
          table.name = mapped[1] as string;
        }
        continue;
      }

      const field = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?(\?)?\s*(.*)$/.exec(line);
      if (!field) {
        continue;
      }

      const [, fieldName, fieldType, isList, isOptional, attributes] = field as unknown as [
        string,
        string,
        string,
        string | undefined,
        string | undefined,
        string,
      ];

      const relation = /@relation\(([^)]*)\)/.exec(attributes);

      // A field whose type is another model is the relation itself. It has no
      // column of its own unless it is also a declared scalar.
      const isRelationField = relation !== null && /fields:\s*\[/.test(relation[1] as string);
      if (isRelationField) {
        const fieldsMatch = /fields:\s*\[([^\]]+)\]/.exec(relation[1] as string);
        const referencesMatch = /references:\s*\[([^\]]+)\]/.exec(relation[1] as string);
        if (fieldsMatch) {
          const columns = (fieldsMatch[1] as string).split(',').map((c) => c.trim());
          const referencesColumns = referencesMatch
            ? (referencesMatch[1] as string).split(',').map((c) => c.trim())
            : ['id'];
          table.foreignKeys.push({ columns, referencesTable: fieldType, referencesColumns });
        }
        continue;
      }

      // A list of another model is the inverse side of a relation: it lives in
      // the other table, not this one.
      if (isList && /^[A-Z]/.test(fieldType) && !isScalarType(fieldType)) {
        continue;
      }

      const mapped = /@map\("([^"]+)"\)/.exec(attributes);
      const column: Column = {
        name: mapped ? (mapped[1] as string) : fieldName,
        type: fieldType + (isList ?? ''),
        primary: attributes.includes('@id'),
        unique: attributes.includes('@unique') || attributes.includes('@id'),
        nullable: isOptional === '?',
      };

      // The value may itself be a call, as in @default(now()), so the match
      // has to allow one level of nesting rather than stop at the first ")".
      const defaultMatch = /@default\(((?:[^()]|\([^()]*\))*)\)/.exec(attributes);
      if (defaultMatch) {
        column.default = (defaultMatch[1] as string).trim();
      }

      table.columns.push(column);
    }

    // Foreign keys were recorded against model names; the column they belong
    // to needs the reference too.
    for (const fk of table.foreignKeys) {
      for (const [index, columnName] of fk.columns.entries()) {
        const column = table.columns.find((c) => c.name === columnName);
        if (column && !column.references) {
          column.references = {
            table: fk.referencesTable,
            column: fk.referencesColumns[index] ?? 'id',
          };
        }
      }
    }

    void relationScalars;
    tables.push(table);
    modelRe.lastIndex = balanced.end;
  }

  return tables;
}

const PRISMA_SCALARS = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
]);

function isScalarType(type: string): boolean {
  return PRISMA_SCALARS.has(type);
}

/* ----------------------------------------------------------------- TypeORM */

/**
 * parseTypeOrm reads @Entity classes from a TypeScript source.
 *
 * Decorators are matched against the property that follows them, which is the
 * order TypeScript requires, so a decorator without a property is skipped
 * rather than attached to something unrelated.
 */
export function parseTypeOrm(source: string, file: string): Table[] {
  const tables: Table[] = [];
  const entityRe = /@Entity\(\s*(?:['"]([^'"]+)['"])?[^)]*\)\s*(?:export\s+)?(?:abstract\s+)?class\s+(\w+)/g;

  let match: RegExpExecArray | null;
  while ((match = entityRe.exec(source)) !== null) {
    const explicitName = match[1];
    const className = match[2] as string;

    const openIndex = source.indexOf('{', match.index + match[0].length);
    if (openIndex === -1) {
      continue;
    }
    const balanced = matchBraces(source, openIndex);
    if (!balanced) {
      continue;
    }

    const table: Table = {
      name: explicitName ?? className,
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(source, match.index) },
      origin: 'typeorm',
    };

    parseTypeOrmMembers(balanced.body, table);
    tables.push(table);
    entityRe.lastIndex = balanced.end;
  }

  return tables;
}

function parseTypeOrmMembers(body: string, table: Table): void {
  // Each member is the run of decorators immediately preceding a property.
  const memberRe = /((?:@\w+\([\s\S]*?\)\s*)+)(\w+)(\?)?\s*(?:!)?\s*:\s*([^;=\n]+)/g;

  let match: RegExpExecArray | null;
  while ((match = memberRe.exec(body)) !== null) {
    const [, decorators, propertyName, optional, tsType] = match as unknown as [
      string,
      string,
      string,
      string | undefined,
      string,
    ];

    const isPrimary = /@PrimaryGeneratedColumn|@PrimaryColumn|@ObjectIdColumn/.test(decorators);
    const isColumn = /@Column\(/.test(decorators) || isPrimary;
    const relation = /@(ManyToOne|OneToOne|OneToMany|ManyToMany)\(/.exec(decorators);

    if (relation) {
      const kind = relation[1] as string;
      // Only the owning side carries a column; OneToMany and ManyToMany live
      // in the other table or a join table.
      if (kind === 'ManyToOne' || kind === 'OneToOne') {
        const target = /=>\s*(\w+)/.exec(decorators)?.[1];
        const joinColumn = /@JoinColumn\(\s*\{[^}]*name:\s*['"]([^'"]+)['"]/.exec(decorators)?.[1];
        const columnName = joinColumn ?? `${propertyName}Id`;

        if (target) {
          table.foreignKeys.push({
            columns: [columnName],
            referencesTable: target,
            referencesColumns: ['id'],
          });
        }
      }
      continue;
    }

    if (!isColumn) {
      continue;
    }

    const options = /@Column\(\s*(?:['"](\w+)['"]\s*,?\s*)?(\{[\s\S]*?\})?\s*\)/.exec(decorators);
    const optionsBody = options?.[2] ?? '';

    const explicitName = /name:\s*['"]([^'"]+)['"]/.exec(optionsBody)?.[1];
    const explicitType =
      options?.[1] ?? /type:\s*['"]([^'"]+)['"]/.exec(optionsBody)?.[1] ?? tsType.trim();

    const column: Column = {
      name: explicitName ?? propertyName,
      type: explicitType,
      primary: isPrimary,
      unique: /unique:\s*true/.test(optionsBody) || isPrimary,
      nullable: /nullable:\s*true/.test(optionsBody) || optional === '?',
    };

    const defaultMatch = /default:\s*([^,}]+)/.exec(optionsBody);
    if (defaultMatch) {
      column.default = (defaultMatch[1] as string).trim();
    }

    table.columns.push(column);
  }
}

/* ----------------------------------------------------------------- Drizzle */

/** parseDrizzle reads pgTable/mysqlTable/sqliteTable declarations. */
export function parseDrizzle(source: string, file: string): Table[] {
  const tables: Table[] = [];
  const tableRe = /(?:export\s+)?const\s+(\w+)\s*=\s*(pgTable|mysqlTable|sqliteTable)\(\s*['"]([^'"]+)['"]\s*,\s*\{/g;

  let match: RegExpExecArray | null;
  while ((match = tableRe.exec(source)) !== null) {
    const tableName = match[3] as string;
    const openIndex = source.indexOf('{', match.index + match[0].length - 1);
    const balanced = matchBraces(source, openIndex);
    if (!balanced) {
      continue;
    }

    const table: Table = {
      name: tableName,
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(source, match.index) },
      origin: 'drizzle',
    };

    // Each entry is `property: builder('column_name')…` with chained
    // modifiers. A modifier argument can itself contain parentheses — the
    // arrow function of `.references(() => users.id)` is the common case — so
    // the chain pattern allows one level of nesting.
    const CALL_ARGS = String.raw`(?:[^()]|\([^()]*\))*`;
    const columnRe = new RegExp(
      String.raw`(\w+)\s*:\s*(\w+)\(\s*(?:['"]([^'"]+)['"])?([^)]*)\)((?:\s*\.\s*\w+\(${CALL_ARGS}\))*)`,
      'g',
    );
    let columnMatch: RegExpExecArray | null;
    while ((columnMatch = columnRe.exec(balanced.body)) !== null) {
      const [, propertyName, builder, explicitName, , chain] = columnMatch as unknown as [
        string,
        string,
        string,
        string | undefined,
        string,
        string,
      ];

      const modifiers = chain ?? '';
      const column: Column = {
        name: explicitName ?? propertyName,
        type: builder,
        primary: /\.primaryKey\(/.test(modifiers),
        unique: /\.unique\(/.test(modifiers) || /\.primaryKey\(/.test(modifiers),
        nullable: !/\.notNull\(/.test(modifiers) && !/\.primaryKey\(/.test(modifiers),
      };

      const defaultMatch = /\.default(?:Now)?\(([^)]*)\)/.exec(modifiers);
      if (defaultMatch) {
        column.default = (defaultMatch[1] as string).trim() || 'now()';
      }

      // `.references(() => other.column)` names the target through the
      // exported constant, whose declared table name is what we want.
      const references = /\.references\(\s*\(\)\s*=>\s*(\w+)\.(\w+)/.exec(modifiers);
      if (references) {
        const targetConst = references[1] as string;
        const targetColumn = references[2] as string;
        const targetTable = resolveDrizzleConst(source, targetConst) ?? targetConst;
        column.references = { table: targetTable, column: targetColumn };
        table.foreignKeys.push({
          columns: [column.name],
          referencesTable: targetTable,
          referencesColumns: [targetColumn],
        });
      }

      table.columns.push(column);
    }

    tables.push(table);
    tableRe.lastIndex = balanced.end;
  }

  return tables;
}

/** resolveDrizzleConst maps an exported constant back to its table name. */
function resolveDrizzleConst(source: string, constName: string): string | undefined {
  const re = new RegExp(
    String.raw`const\s+${constName}\s*=\s*(?:pgTable|mysqlTable|sqliteTable)\(\s*['"]([^'"]+)['"]`,
  );
  return re.exec(source)?.[1];
}

/* ------------------------------------------------------------------ Django */

/** parseDjango reads models.py class declarations. */
export function parseDjango(source: string, file: string): Table[] {
  const tables: Table[] = [];
  const classRe = /^class\s+(\w+)\s*\(\s*(?:models\.)?Model\s*\)\s*:/gm;

  let match: RegExpExecArray | null;
  while ((match = classRe.exec(source)) !== null) {
    const className = match[1] as string;
    const body = pythonClassBody(source, match.index + match[0].length);

    const table: Table = {
      name: className,
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(source, match.index) },
      origin: 'django',
    };

    // db_table inside class Meta overrides the derived name.
    const dbTable = /db_table\s*=\s*['"]([^'"]+)['"]/.exec(body)?.[1];
    if (dbTable) {
      table.name = dbTable;
    }

    const fieldRe = /^\s{4}(\w+)\s*=\s*models\.(\w+)\(([\s\S]*?)\)\s*$/gm;
    let fieldMatch: RegExpExecArray | null;
    while ((fieldMatch = fieldRe.exec(body)) !== null) {
      const [, fieldName, fieldType, args] = fieldMatch as unknown as [
        string,
        string,
        string,
        string,
      ];

      const column: Column = {
        name: fieldName,
        type: fieldType,
        primary: /primary_key\s*=\s*True/.test(args),
        unique: /unique\s*=\s*True/.test(args) || /primary_key\s*=\s*True/.test(args),
        nullable: /null\s*=\s*True/.test(args),
      };

      const defaultMatch = /default\s*=\s*([^,)]+)/.exec(args);
      if (defaultMatch) {
        column.default = (defaultMatch[1] as string).trim();
      }

      if (fieldType === 'ForeignKey' || fieldType === 'OneToOneField') {
        const target = /^\s*['"]?(\w+)['"]?/.exec(args)?.[1];
        if (target && target !== 'self') {
          // Django appends _id to the stored column of a relation.
          column.name = `${fieldName}_id`;
          column.references = { table: target, column: 'id' };
          table.foreignKeys.push({
            columns: [column.name],
            referencesTable: target,
            referencesColumns: ['id'],
          });
        }
      }

      // A many-to-many lives in its own join table, not as a column here.
      if (fieldType === 'ManyToManyField') {
        continue;
      }

      table.columns.push(column);
    }

    tables.push(table);
  }

  return tables;
}

/**
 * pythonClassBody returns the indented block following a class statement.
 *
 * Python has no closing brace, so the body is everything until a line returns
 * to column zero with actual content.
 */
function pythonClassBody(source: string, start: number): string {
  const lines = source.slice(start).split('\n');
  const body: string[] = [];

  for (const line of lines) {
    if (line.trim() === '') {
      body.push(line);
      continue;
    }
    if (!/^\s/.test(line)) {
      break;
    }
    body.push(line);
  }

  return body.join('\n');
}

/* -------------------------------------------------------------------- GORM */

/** parseGorm reads Go structs carrying gorm tags. */
export function parseGorm(source: string, file: string): Table[] {
  const tables: Table[] = [];
  const structRe = /type\s+(\w+)\s+struct\s*\{/g;

  let match: RegExpExecArray | null;
  while ((match = structRe.exec(source)) !== null) {
    const openIndex = source.indexOf('{', match.index);
    const balanced = matchBraces(source, openIndex);
    if (!balanced) {
      continue;
    }

    // Only structs with at least one gorm tag are schema declarations; every
    // other struct in the file is ordinary application code.
    if (!/`[^`]*gorm:/.test(balanced.body)) {
      structRe.lastIndex = balanced.end;
      continue;
    }

    const structName = match[1] as string;
    const table: Table = {
      name: toSnakeCasePlural(structName),
      columns: [],
      foreignKeys: [],
      usages: [],
      source: { file, line: lineOf(source, match.index) },
      origin: 'gorm',
    };

    const fieldRe = /^\s*(\w+)\s+([\w.*\[\]]+)\s*`([^`]*)`/gm;
    let fieldMatch: RegExpExecArray | null;
    while ((fieldMatch = fieldRe.exec(balanced.body)) !== null) {
      const [, fieldName, goType, tag] = fieldMatch as unknown as [
        string,
        string,
        string,
        string,
      ];

      const gormTag = /gorm:"([^"]*)"/.exec(tag)?.[1] ?? '';
      if (gormTag.includes('-')) {
        continue;
      }

      const explicitName = /column:(\w+)/.exec(gormTag)?.[1];
      const explicitType = /type:([^;]+)/.exec(gormTag)?.[1];

      const column: Column = {
        name: explicitName ?? toSnakeCase(fieldName),
        type: (explicitType ?? goType).trim(),
        primary: /primaryKey/i.test(gormTag),
        unique: /\bunique\b/i.test(gormTag) || /primaryKey/i.test(gormTag),
        nullable: !/not null/i.test(gormTag) && !/primaryKey/i.test(gormTag),
      };

      const defaultMatch = /default:([^;]+)/.exec(gormTag);
      if (defaultMatch) {
        column.default = (defaultMatch[1] as string).trim();
      }

      // A column ending in ID whose struct has a matching association field is
      // the foreign key of that association.
      const foreignKeyTarget = /foreignKey:(\w+)/.exec(gormTag)?.[1];
      if (foreignKeyTarget) {
        table.foreignKeys.push({
          columns: [column.name],
          referencesTable: toSnakeCasePlural(foreignKeyTarget),
          referencesColumns: ['id'],
        });
      }

      table.columns.push(column);
    }

    tables.push(table);
    structRe.lastIndex = balanced.end;
  }

  return tables;
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/** toSnakeCasePlural mirrors GORM's default table naming. */
function toSnakeCasePlural(name: string): string {
  const snake = toSnakeCase(name);
  if (snake.endsWith('s')) {
    return snake + 'es';
  }
  if (snake.endsWith('y') && !/[aeiou]y$/.test(snake)) {
    return snake.slice(0, -1) + 'ies';
  }
  return snake + 's';
}
