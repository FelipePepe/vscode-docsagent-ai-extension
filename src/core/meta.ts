import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DocTypeId } from './docTypes';
import { writeAtomic } from '../util/fsAtomic';
import { sha256 } from '../util/hash';

/** META_FILE is the name of the record kept beside the documents. */
export const META_FILE = '.docsagent-meta.json';

/** SCHEMA_VERSION guards against reading a record this code cannot interpret. */
export const SCHEMA_VERSION = 1;

/** SectionMeta is what was recorded for one document. */
export interface SectionMeta {
  /** Hash of the evidence the document was generated from. */
  inputsHash: string;
  /** Hash of the generated file, as written. */
  outputHash: string;
  generatedAt: string;
}

/** Meta is the record of the last run. */
export interface Meta {
  version: number;
  generatedAt: string;
  /** Short hash of HEAD at generation time, when the folder is a repository. */
  head?: string;
  sections: Partial<Record<DocTypeId, SectionMeta>>;
}

/** emptyMeta is the record for a directory that has never been generated. */
export function emptyMeta(): Meta {
  return { version: SCHEMA_VERSION, generatedAt: new Date(0).toISOString(), sections: {} };
}

/**
 * loadMeta reads the record, returning an empty one when it is missing or
 * unreadable.
 *
 * A corrupt or future-versioned record degrades into a full regeneration,
 * which costs time but always produces correct documents. Refusing to run
 * would leave the user with no way forward but to delete a file they did not
 * know existed.
 */
export async function loadMeta(outputDir: string): Promise<Meta> {
  try {
    const raw = await readFile(join(outputDir, META_FILE), 'utf8');
    const parsed = JSON.parse(raw) as Meta;
    if (parsed.version !== SCHEMA_VERSION || typeof parsed.sections !== 'object') {
      return emptyMeta();
    }
    return { ...emptyMeta(), ...parsed, sections: parsed.sections ?? {} };
  } catch {
    return emptyMeta();
  }
}

/** saveMeta writes the record atomically. */
export async function saveMeta(outputDir: string, meta: Meta): Promise<void> {
  await writeAtomic(join(outputDir, META_FILE), JSON.stringify(meta, null, 2) + '\n');
}

/** Decision is whether a document needs regenerating, and why. */
export interface Decision {
  regenerate: boolean;
  reason: 'never-generated' | 'inputs-changed' | 'file-missing' | 'edited-by-hand' | 'unchanged';
}

/**
 * decide reports whether a document should be regenerated.
 *
 * A file edited by hand is regenerated, but the caller is told so it can ask
 * first: overwriting someone's edit without warning is the kind of thing that
 * makes a tool untrustworthy.
 */
export function decide(
  meta: Meta,
  docType: DocTypeId,
  inputsHash: string,
  currentFile: string | undefined,
): Decision {
  const section = meta.sections[docType];

  if (!section) {
    return { regenerate: true, reason: 'never-generated' };
  }
  if (currentFile === undefined) {
    return { regenerate: true, reason: 'file-missing' };
  }
  if (sha256(currentFile) !== section.outputHash) {
    return { regenerate: true, reason: 'edited-by-hand' };
  }
  if (section.inputsHash !== inputsHash) {
    return { regenerate: true, reason: 'inputs-changed' };
  }
  return { regenerate: false, reason: 'unchanged' };
}

/** recordSection stores what was written for a document. */
export function recordSection(
  meta: Meta,
  docType: DocTypeId,
  inputsHash: string,
  content: string,
): void {
  meta.sections[docType] = {
    inputsHash,
    outputHash: sha256(content),
    generatedAt: new Date().toISOString(),
  };
}
