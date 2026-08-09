import { describe, expect, it } from 'vitest';
import {
  parseDjango,
  parseDrizzle,
  parseGorm,
  parsePrisma,
  parseTypeOrm,
} from '../src/collectors/schema/orm';

describe('parsePrisma', () => {
  const schema = `
    datasource db { provider = "postgresql" }

    model User {
      id        Int      @id @default(autoincrement())
      email     String   @unique
      name      String?
      createdAt DateTime @default(now()) @map("created_at")
      posts     Post[]
    }

    model Post {
      id       Int    @id @default(autoincrement())
      title    String
      authorId Int
      author   User   @relation(fields: [authorId], references: [id])

      @@map("blog_posts")
    }
  `;

  it('reads models and their columns', () => {
    const tables = parsePrisma(schema, 'schema.prisma');
    expect(tables.map((t) => t.name)).toEqual(['User', 'blog_posts']);
    expect(tables[0]!.columns.map((c) => c.name)).toEqual([
      'id',
      'email',
      'name',
      'created_at',
    ]);
  });

  it('honours @@map for the table name and @map for a column', () => {
    const tables = parsePrisma(schema, 'schema.prisma');
    expect(tables[1]!.name).toBe('blog_posts');
    expect(tables[0]!.columns[3]!.name).toBe('created_at');
  });

  it('marks @id as primary and not nullable', () => {
    const [user] = parsePrisma(schema, 'schema.prisma');
    expect(user!.columns[0]!.primary).toBe(true);
    expect(user!.columns[0]!.nullable).toBe(false);
  });

  it('treats a trailing ? as nullable', () => {
    const [user] = parsePrisma(schema, 'schema.prisma');
    expect(user!.columns[2]!.nullable).toBe(true);
  });

  it('reads @unique and @default', () => {
    const [user] = parsePrisma(schema, 'schema.prisma');
    expect(user!.columns[1]!.unique).toBe(true);
    expect(user!.columns[3]!.default).toBe('now()');
  });

  it('omits the inverse side of a relation', () => {
    const [user] = parsePrisma(schema, 'schema.prisma');
    expect(user!.columns.map((c) => c.name)).not.toContain('posts');
  });

  it('records the relation as a foreign key on the owning side', () => {
    const [, post] = parsePrisma(schema, 'schema.prisma');
    expect(post!.foreignKeys).toEqual([
      { columns: ['authorId'], referencesTable: 'User', referencesColumns: ['id'] },
    ]);
    expect(post!.columns.find((c) => c.name === 'authorId')!.references).toEqual({
      table: 'User',
      column: 'id',
    });
  });

  it('does not create a column for the relation field itself', () => {
    const [, post] = parsePrisma(schema, 'schema.prisma');
    expect(post!.columns.map((c) => c.name)).toEqual(['id', 'title', 'authorId']);
  });

  it('records the source line', () => {
    const tables = parsePrisma(schema, 'schema.prisma');
    expect(tables[0]!.source.file).toBe('schema.prisma');
    expect(tables[0]!.source.line).toBeGreaterThan(1);
  });
});

describe('parseTypeOrm', () => {
  const source = `
    @Entity('users')
    export class User {
      @PrimaryGeneratedColumn()
      id: number;

      @Column({ type: 'varchar', length: 255, unique: true })
      email: string;

      @Column({ name: 'full_name', nullable: true })
      fullName: string;

      @Column({ default: 0 })
      loginCount: number;

      @OneToMany(() => Post, (post) => post.author)
      posts: Post[];
    }

    @Entity()
    export class Post {
      @PrimaryGeneratedColumn()
      id: number;

      @ManyToOne(() => User)
      @JoinColumn({ name: 'author_id' })
      author: User;
    }
  `;

  it('reads the explicit table name, falling back to the class name', () => {
    const tables = parseTypeOrm(source, 'entities.ts');
    expect(tables.map((t) => t.name)).toEqual(['users', 'Post']);
  });

  it('marks @PrimaryGeneratedColumn as primary', () => {
    const [user] = parseTypeOrm(source, 'entities.ts');
    expect(user!.columns[0]!.primary).toBe(true);
    expect(user!.columns[0]!.nullable).toBe(false);
  });

  it('reads column options', () => {
    const [user] = parseTypeOrm(source, 'entities.ts');
    const email = user!.columns.find((c) => c.name === 'email')!;
    expect(email.type).toBe('varchar');
    expect(email.unique).toBe(true);
  });

  it('honours an explicit column name and nullable', () => {
    const [user] = parseTypeOrm(source, 'entities.ts');
    const fullName = user!.columns.find((c) => c.name === 'full_name')!;
    expect(fullName).toBeDefined();
    expect(fullName.nullable).toBe(true);
  });

  it('reads a default value', () => {
    const [user] = parseTypeOrm(source, 'entities.ts');
    expect(user!.columns.find((c) => c.name === 'loginCount')!.default).toBe('0');
  });

  it('omits a OneToMany, which has no column of its own', () => {
    const [user] = parseTypeOrm(source, 'entities.ts');
    expect(user!.columns.map((c) => c.name)).not.toContain('posts');
    expect(user!.foreignKeys).toEqual([]);
  });

  it('records a ManyToOne with its join column', () => {
    const [, post] = parseTypeOrm(source, 'entities.ts');
    expect(post!.foreignKeys).toEqual([
      { columns: ['author_id'], referencesTable: 'User', referencesColumns: ['id'] },
    ]);
  });

  it('ignores a class with no @Entity decorator', () => {
    expect(parseTypeOrm('export class Plain { id: number; }', 'x.ts')).toEqual([]);
  });
});

describe('parseDrizzle', () => {
  const source = `
    export const users = pgTable('users', {
      id: serial('id').primaryKey(),
      email: varchar('email', { length: 255 }).notNull().unique(),
      bio: text('bio'),
      createdAt: timestamp('created_at').defaultNow(),
    });

    export const posts = pgTable('posts', {
      id: serial('id').primaryKey(),
      authorId: integer('author_id').references(() => users.id),
    });
  `;

  it('reads table names and columns', () => {
    const tables = parseDrizzle(source, 'schema.ts');
    expect(tables.map((t) => t.name)).toEqual(['users', 'posts']);
    expect(tables[0]!.columns.map((c) => c.name)).toEqual([
      'id',
      'email',
      'bio',
      'created_at',
    ]);
  });

  it('reads primaryKey, notNull and unique from the chain', () => {
    const [users] = parseDrizzle(source, 'schema.ts');
    expect(users!.columns[0]!.primary).toBe(true);
    expect(users!.columns[1]!.nullable).toBe(false);
    expect(users!.columns[1]!.unique).toBe(true);
    expect(users!.columns[2]!.nullable).toBe(true);
  });

  it('reads defaultNow', () => {
    const [users] = parseDrizzle(source, 'schema.ts');
    expect(users!.columns[3]!.default).toBe('now()');
  });

  it('resolves a reference through the exported constant', () => {
    const [, posts] = parseDrizzle(source, 'schema.ts');
    expect(posts!.foreignKeys).toEqual([
      { columns: ['author_id'], referencesTable: 'users', referencesColumns: ['id'] },
    ]);
  });

  it('reads mysqlTable and sqliteTable too', () => {
    const tables = parseDrizzle(
      `export const a = mysqlTable('a', { id: int('id').primaryKey() });
       export const b = sqliteTable('b', { id: integer('id').primaryKey() });`,
      's.ts',
    );
    expect(tables.map((t) => t.name)).toEqual(['a', 'b']);
  });
});

describe('parseDjango', () => {
  const source = `
class Author(models.Model):
    name = models.CharField(max_length=100)
    email = models.EmailField(unique=True)
    bio = models.TextField(null=True)

class Book(models.Model):
    title = models.CharField(max_length=200)
    author = models.ForeignKey(Author, on_delete=models.CASCADE)
    tags = models.ManyToManyField('Tag')
    published = models.BooleanField(default=False)

    class Meta:
        db_table = 'library_books'
`;

  it('reads models and fields', () => {
    const tables = parseDjango(source, 'models.py');
    expect(tables.map((t) => t.name)).toEqual(['Author', 'library_books']);
    expect(tables[0]!.columns.map((c) => c.name)).toEqual(['name', 'email', 'bio']);
  });

  it('honours db_table from Meta', () => {
    const tables = parseDjango(source, 'models.py');
    expect(tables[1]!.name).toBe('library_books');
  });

  it('reads unique and null', () => {
    const [author] = parseDjango(source, 'models.py');
    expect(author!.columns[1]!.unique).toBe(true);
    expect(author!.columns[2]!.nullable).toBe(true);
  });

  it('appends _id to a ForeignKey column and records the relation', () => {
    const [, book] = parseDjango(source, 'models.py');
    expect(book!.columns.map((c) => c.name)).toContain('author_id');
    expect(book!.foreignKeys).toEqual([
      { columns: ['author_id'], referencesTable: 'Author', referencesColumns: ['id'] },
    ]);
  });

  it('omits ManyToManyField, which lives in a join table', () => {
    const [, book] = parseDjango(source, 'models.py');
    expect(book!.columns.map((c) => c.name)).not.toContain('tags');
  });

  it('reads a default value', () => {
    const [, book] = parseDjango(source, 'models.py');
    expect(book!.columns.find((c) => c.name === 'published')!.default).toBe('False');
  });
});

describe('parseGorm', () => {
  const source = `
    type User struct {
      ID        uint   \`gorm:"primaryKey"\`
      Email     string \`gorm:"column:email;type:varchar(255);not null;unique"\`
      FullName  string \`gorm:"column:full_name"\`
      Ignored   string \`gorm:"-"\`
    }

    type Post struct {
      ID       uint \`gorm:"primaryKey"\`
      AuthorID uint \`gorm:"foreignKey:User"\`
    }

    type NotAModel struct {
      Field string
    }
  `;

  it('derives a snake_case plural table name', () => {
    const tables = parseGorm(source, 'models.go');
    expect(tables.map((t) => t.name)).toEqual(['users', 'posts']);
  });

  it('skips structs with no gorm tags', () => {
    const tables = parseGorm(source, 'models.go');
    expect(tables.map((t) => t.name)).not.toContain('not_a_models');
  });

  it('reads primaryKey, not null and unique', () => {
    const [user] = parseGorm(source, 'models.go');
    expect(user!.columns[0]!.primary).toBe(true);
    const email = user!.columns.find((c) => c.name === 'email')!;
    expect(email.nullable).toBe(false);
    expect(email.unique).toBe(true);
    expect(email.type).toBe('varchar(255)');
  });

  it('converts a field name to snake_case when no column is given', () => {
    const [user] = parseGorm(source, 'models.go');
    expect(user!.columns.map((c) => c.name)).toContain('full_name');
  });

  it('honours a gorm:"-" exclusion', () => {
    const [user] = parseGorm(source, 'models.go');
    expect(user!.columns.map((c) => c.name)).not.toContain('ignored');
  });

  it('records a foreignKey tag', () => {
    const [, post] = parseGorm(source, 'models.go');
    expect(post!.foreignKeys).toEqual([
      { columns: ['author_id'], referencesTable: 'users', referencesColumns: ['id'] },
    ]);
  });
});
