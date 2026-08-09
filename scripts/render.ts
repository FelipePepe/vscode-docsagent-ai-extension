import { collectWorkspace, readTextFile } from '../src/collectors/workspace';
import { collectGit } from '../src/collectors/git';
import { collectSchema } from '../src/collectors/schema';
import { collectCode } from '../src/collectors/code';
import { projectNameFrom } from '../src/lm/prompts';
import { renderFallback } from '../src/core/fallback';
import { join } from 'node:path';

const root = process.argv[2]!;
const docType = (process.argv[3] ?? 'database') as never;

const workspace = await collectWorkspace(root);
const git = await collectGit(root);
const schema = await collectSchema(workspace);
const code = await collectCode(workspace);
const manifestContents = new Map<string, string>();
for (const rel of workspace.manifests.slice(0, 8)) {
  const c = await readTextFile(join(root, rel), 32 * 1024);
  if (c !== undefined) manifestContents.set(rel, c);
}
console.log(renderFallback(docType, {
  projectName: projectNameFrom(root, manifestContents),
  workspace, git, schema, code, manifestContents,
}));
