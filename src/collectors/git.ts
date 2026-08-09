import { run } from '../util/exec';

/** FileChange is one path touched by a commit. */
export interface FileChange {
  /** Status letter as git reports it: A added, M modified, D deleted, R renamed. */
  status: string;
  path: string;
}

/** Commit is one entry of the history. */
export interface Commit {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: Date;
  /** Subject is the first line of the message. */
  subject: string;
  /** Body is everything after the subject, trimmed. */
  body: string;
  files: FileChange[];
}

/** Tag is one release marker. */
export interface Tag {
  name: string;
  date: Date;
  hash: string;
}

/** GitContext is everything the documents draw from the repository history. */
export interface GitContext {
  /** Absolute path of the repository root. */
  root: string;
  /** Current branch, or empty on a detached HEAD. */
  branch: string;
  head: string;
  commits: Commit[];
  tags: Tag[];
  /** Contributors ordered by commit count, descending. */
  contributors: { name: string; commits: number }[];
  firstCommitDate: Date | undefined;
  lastCommitDate: Date | undefined;
}

/** Field and record separators unlikely to appear in a commit message. */
const FS = '';
const RS = '';

/** CollectOptions bounds how much history is read. */
export interface CollectOptions {
  /** Newest commits to read. Defaults to 1000. */
  maxCommits?: number;
}

/**
 * isRepository reports whether the path sits inside a Git work tree.
 */
export async function isRepository(cwd: string): Promise<boolean> {
  const result = await run('git', ['rev-parse', '--is-inside-work-tree'], { cwd });
  return result.ok && result.stdout.trim() === 'true';
}

/** repoRoot returns the absolute path of the repository root. */
export async function repoRoot(cwd: string): Promise<string | undefined> {
  const result = await run('git', ['rev-parse', '--show-toplevel'], { cwd });
  return result.ok ? result.stdout.trim() : undefined;
}

/**
 * collectGit reads the history a documentation run needs.
 *
 * Everything is one `git log` invocation rather than a command per commit:
 * asking git once for a thousand commits takes milliseconds, while a thousand
 * process spawns takes minutes on the repositories this is meant for.
 */
export async function collectGit(
  cwd: string,
  options: CollectOptions = {},
): Promise<GitContext | undefined> {
  const root = await repoRoot(cwd);
  if (!root) {
    return undefined;
  }

  const [branch, head, commits, tags] = await Promise.all([
    currentBranch(root),
    headHash(root),
    readCommits(root, options.maxCommits ?? 1000),
    readTags(root),
  ]);

  return {
    root,
    branch,
    head,
    commits,
    tags,
    contributors: tallyContributors(commits),
    firstCommitDate: commits.at(-1)?.date,
    lastCommitDate: commits[0]?.date,
  };
}

async function currentBranch(cwd: string): Promise<string> {
  const result = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
  // A detached HEAD is a normal state, not a failure: the command exits
  // non-zero and there simply is no branch name to report.
  return result.ok ? result.stdout.trim() : '';
}

async function headHash(cwd: string): Promise<string> {
  const result = await run('git', ['rev-parse', '--short', 'HEAD'], { cwd });
  return result.ok ? result.stdout.trim() : '';
}

async function readCommits(cwd: string, maxCommits: number): Promise<Commit[]> {
  // The record separator leads rather than trails. Git prints the formatted
  // fields, then the --name-status block, so a trailing separator would close
  // each record before its own file list and attach those paths to the next
  // commit instead.
  const format = RS + ['%H', '%h', '%an', '%ae', '%aI', '%s', '%b'].join(FS);

  const result = await run(
    'git',
    [
      'log',
      `--max-count=${maxCommits}`,
      `--format=${format}`,
      // Name-status gives the touched paths in the same pass. --no-renames
      // keeps every entry two fields wide; rename entries carry three and
      // would misalign the parse for a detail no document uses.
      '--name-status',
      '--no-renames',
      // Merge commits have no diff of their own against a single parent, so
      // they would contribute an empty file list and inflate the counts.
      '--no-merges',
    ],
    { cwd },
  );

  if (!result.ok) {
    // A repository with no commits yet is valid and has no history to read.
    return [];
  }

  const commits: Commit[] = [];
  for (const record of result.stdout.split(RS)) {
    const parsed = parseCommitRecord(record);
    if (parsed) {
      commits.push(parsed);
    }
  }
  return commits;
}

/**
 * parseCommitRecord turns one separator-delimited record into a commit.
 *
 * The record holds the seven formatted fields, then the name-status lines that
 * follow the body. Returns undefined for the blank record that trails the
 * final separator.
 */
function parseCommitRecord(record: string): Commit | undefined {
  const trimmed = record.replace(/^\n+/, '');
  if (trimmed.trim() === '') {
    return undefined;
  }

  const fields = trimmed.split(FS);
  if (fields.length < 7) {
    return undefined;
  }

  const [hash, shortHash, author, email, dateRaw, subject] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];

  // The body and the name-status block share the last field: git writes the
  // body, a blank line, then one path per line.
  const tail = fields.slice(6).join(FS);
  const { body, files } = splitBodyAndFiles(tail);

  const date = new Date(dateRaw);
  return {
    hash,
    shortHash,
    author,
    email,
    date: Number.isNaN(date.getTime()) ? new Date(0) : date,
    subject,
    body,
    files,
  };
}

/**
 * splitBodyAndFiles separates the commit body from the name-status lines.
 *
 * A status line is a letter, a tab, and a path. Commit bodies do not normally
 * contain tabs at the start of a line, which is what makes the two separable
 * without a second git call.
 */
function splitBodyAndFiles(tail: string): { body: string; files: FileChange[] } {
  const bodyLines: string[] = [];
  const files: FileChange[] = [];

  for (const line of tail.split('\n')) {
    const match = /^([A-Z])\t(.+)$/.exec(line);
    if (match) {
      files.push({ status: match[1] as string, path: match[2] as string });
      continue;
    }
    // Once file lines have started, anything else is trailing noise rather
    // than more body.
    if (files.length === 0) {
      bodyLines.push(line);
    }
  }

  return { body: bodyLines.join('\n').trim(), files };
}

async function readTags(cwd: string): Promise<Tag[]> {
  const result = await run(
    'git',
    [
      'for-each-ref',
      '--sort=-creatordate',
      `--format=%(refname:short)${FS}%(creatordate:iso-strict)${FS}%(objectname:short)`,
      'refs/tags',
    ],
    { cwd },
  );

  if (!result.ok) {
    return [];
  }

  const tags: Tag[] = [];
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === '') {
      continue;
    }
    const [name, dateRaw, hash] = line.split(FS);
    if (!name || !dateRaw || !hash) {
      continue;
    }
    const date = new Date(dateRaw);
    tags.push({ name, date: Number.isNaN(date.getTime()) ? new Date(0) : date, hash });
  }
  return tags;
}

function tallyContributors(commits: readonly Commit[]): { name: string; commits: number }[] {
  const counts = new Map<string, number>();
  for (const commit of commits) {
    counts.set(commit.author, (counts.get(commit.author) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, commits: count }))
    .sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

/**
 * groupByTag splits commits into the releases they belong to.
 *
 * Commits newer than the most recent tag land in an "Unreleased" group, which
 * is what a changelog needs at the top.
 */
export function groupByTag(
  commits: readonly Commit[],
  tags: readonly Tag[],
): { tag: string; date: Date | undefined; commits: Commit[] }[] {
  const sortedTags = [...tags].sort((a, b) => b.date.getTime() - a.date.getTime());
  const groups: { tag: string; date: Date | undefined; commits: Commit[] }[] = [];

  let remaining = [...commits].sort((a, b) => b.date.getTime() - a.date.getTime());

  const unreleased = remaining.filter((c) => sortedTags[0] === undefined || c.date > sortedTags[0].date);
  if (unreleased.length > 0) {
    groups.push({ tag: 'Unreleased', date: undefined, commits: unreleased });
    remaining = remaining.filter((c) => !unreleased.includes(c));
  }

  for (const [index, tag] of sortedTags.entries()) {
    const previous = sortedTags[index + 1];
    const inRange = remaining.filter(
      (c) => c.date <= tag.date && (previous === undefined || c.date > previous.date),
    );
    if (inRange.length > 0) {
      groups.push({ tag: tag.name, date: tag.date, commits: inRange });
    }
  }

  return groups;
}
