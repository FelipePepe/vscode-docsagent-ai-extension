import { describe, expect, it } from 'vitest';
import { allDocTypes, findDocType, resolveDocTypes } from '../src/core/docTypes';

describe('docTypes catalogue', () => {
  it('gives every document a distinct id', () => {
    const ids = allDocTypes().map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every document a distinct output path', () => {
    const paths = allDocTypes().map((d) => d.relPath);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('finds a document by id', () => {
    expect(findDocType('database')?.label).toBe('Database Schema');
  });

  it('returns undefined for an id it does not know', () => {
    expect(findDocType('nonexistent')).toBeUndefined();
  });

  it('resolves configured ids in the order they were given', () => {
    const resolved = resolveDocTypes(['changelog', 'readme']);
    expect(resolved.map((d) => d.id)).toEqual(['changelog', 'readme']);
  });

  it('drops ids the catalogue does not know', () => {
    // A workspace can carry a setting from a version that defined a document
    // this one does not; the stale entry must not fail the whole run.
    const resolved = resolveDocTypes(['readme', 'from-a-future-version']);
    expect(resolved.map((d) => d.id)).toEqual(['readme']);
  });
});
