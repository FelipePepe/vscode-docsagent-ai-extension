import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

/**
 * TempRepo is a throwaway Git repository for tests.
 *
 * Tests run against real `git` rather than a mock: the collector's whole job
 * is parsing what git actually prints, and a mock would only assert that the
 * parser agrees with our guess about that format.
 */
export class TempRepo {
  readonly dir: string;

  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), 'docsagent-test-'));
    this.git(['init', '--quiet', '--initial-branch=main']);
    this.git(['config', 'user.name', 'Test Author']);
    this.git(['config', 'user.email', 'test@example.com']);
    this.git(['config', 'commit.gpgsign', 'false']);
  }

  git(args: readonly string[]): string {
    return execFileSync('git', [...args], {
      cwd: this.dir,
      encoding: 'utf8',
      env: this.env(),
    });
  }

  /**
   * env isolates the fixture from the developer's own Git setup.
   *
   * A machine can carry global hooks — a branch-protection hook that refuses
   * commits on main is a real example — and a global config that changes
   * defaults. Both would make these tests pass or fail depending on whose
   * machine they run on, which is the opposite of what a fixture is for.
   */
  private env(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      // An empty hooks path disables every sample and inherited hook.
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/dev/null',
    };
  }

  write(relPath: string, content: string): void {
    const full = join(this.dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }

  /** commit stages everything and records a commit with a fixed date. */
  commit(message: string, isoDate = '2026-01-01T12:00:00Z'): void {
    this.git(['add', '-A']);
    execFileSync('git', ['commit', '--quiet', '--no-verify', '-m', message], {
      cwd: this.dir,
      encoding: 'utf8',
      env: { ...this.env(), GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate },
    });
  }

  tag(name: string, isoDate = '2026-01-01T12:00:00Z'): void {
    execFileSync('git', ['tag', '-a', name, '-m', name], {
      cwd: this.dir,
      encoding: 'utf8',
      env: { ...this.env(), GIT_COMMITTER_DATE: isoDate },
    });
  }

  dispose(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
