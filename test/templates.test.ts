import { describe, expect, it } from 'vitest';
import {
  allTemplates,
  applicableSections,
  isWorthWriting,
  renderOutline,
  templateFor,
  type Evidence,
} from '../src/core/templates';
import { allDocTypes } from '../src/core/docTypes';

describe('document templates', () => {
  it('defines a template for every document type', () => {
    for (const docType of allDocTypes()) {
      expect(templateFor(docType.id)).toBeDefined();
      expect(templateFor(docType.id).id).toBe(docType.id);
    }
  });

  it('gives every template a title, purpose and audience', () => {
    for (const template of allTemplates()) {
      expect(template.title.length).toBeGreaterThan(0);
      expect(template.purpose).toMatch(/\.$/);
      expect(template.audience.length).toBeGreaterThan(0);
    }
  });

  it('gives every section a heading, brief and at least one block', () => {
    for (const template of allTemplates()) {
      expect(template.sections.length).toBeGreaterThan(0);
      for (const section of template.sections) {
        expect(section.heading.length).toBeGreaterThan(0);
        expect(section.brief.length).toBeGreaterThan(20);
        expect(section.blocks.length).toBeGreaterThan(0);
      }
    }
  });

  it('gives every always-written template a section that always applies', () => {
    // A template whose every section is conditional renders as a bare title.
    // That is correct only for a document the engine may decline to write at
    // all, which is why the two rules are checked together.
    for (const template of allTemplates()) {
      const unconditional = template.sections.filter((s) => s.requires === undefined);
      if (unconditional.length === 0) {
        expect(isWorthWriting(template.id, new Set())).toBe(false);
      }
    }
  });

  it('keeps section headings distinct within a template', () => {
    for (const template of allTemplates()) {
      const headings = template.sections.map((s) => s.heading);
      expect(new Set(headings).size).toBe(headings.length);
    }
  });
});

describe('isWorthWriting', () => {
  it('refuses a database document for a repository with no persistence', () => {
    // Asked for sections about a schema, a model given no schema describes
    // the one such a project would plausibly have. Not asking is the fix.
    expect(isWorthWriting('database', new Set())).toBe(false);
  });

  it('allows a database document once any persistence is found', () => {
    expect(isWorthWriting('database', new Set<Evidence>(['persistence']))).toBe(true);
  });

  it('allows every other document regardless of evidence', () => {
    for (const docType of allDocTypes()) {
      if (docType.id === 'database') {
        continue;
      }
      expect(isWorthWriting(docType.id, new Set())).toBe(true);
    }
  });
});

describe('applicableSections', () => {
  it('leaves the database template with no sections when there is no persistence', () => {
    // Overview and Access patterns were unconditional once, which is how a
    // repository with no database still received 400 words about one.
    const sections = applicableSections(templateFor('database'), new Set());
    expect(sections).toEqual([]);
  });

  it('keeps the narrative sections once persistence is found', () => {
    const sections = applicableSections(
      templateFor('database'),
      new Set<Evidence>(['persistence']),
    );
    expect(sections.map((s) => s.heading)).toEqual(['Overview', 'Access patterns']);
  });

  it('adds conditional sections as evidence appears', () => {
    const template = templateFor('database');
    const withTables = applicableSections(template, new Set<Evidence>(['tables']));
    expect(withTables.map((s) => s.heading)).toContain('Entity relationships');
    expect(withTables.map((s) => s.heading)).toContain('Tables');
    expect(withTables.map((s) => s.heading)).not.toContain('Stored routines');
  });

  it('preserves the declared order', () => {
    const template = templateFor('technical');
    const all: Evidence[] = ['scripts', 'envVars', 'tests', 'symbols', 'tables'];
    const sections = applicableSections(template, new Set(all));
    expect(sections.map((s) => s.heading)).toEqual(template.sections.map((s) => s.heading));
  });
});

describe('renderOutline', () => {
  it('substitutes the project name into the title', () => {
    const outline = renderOutline(templateFor('readme'), 'acme', new Set());
    expect(outline).toContain('# acme');
  });

  it('numbers the sections and states their headings', () => {
    const outline = renderOutline(templateFor('architecture'), 'acme', new Set());
    expect(outline).toContain('1. `## Overview`');
    expect(outline).toContain('2. `## Module map`');
  });

  it('describes the blocks each section should contain', () => {
    const outline = renderOutline(templateFor('database'), 'acme', new Set<Evidence>(['tables']));
    expect(outline).toContain('a Mermaid `erDiagram`');
    expect(outline).toContain('a Markdown table');
  });

  it('tells the writer not to reinstate omitted sections', () => {
    // Without this the model helpfully adds an empty schema chapter back.
    const outline = renderOutline(templateFor('database'), 'acme', new Set());
    expect(outline).toMatch(/sections were omitted .* Do not add them back\./s);
  });

  it('says nothing about omissions when everything applies', () => {
    const all: Evidence[] = ['persistence', 'tables', 'routines'];
    const outline = renderOutline(templateFor('database'), 'acme', new Set(all));
    expect(outline).not.toContain('omitted');
  });
});
