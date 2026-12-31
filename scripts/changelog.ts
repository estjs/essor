import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import standardChangelog from 'standard-changelog';
import { version } from '../package.json';

const VERSION_REG = /\d+\.\d+\.\d+/;

function getLastChangeLogCommit(): string {
  const blame = execSync('git blame CHANGELOG.md', {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return (
    blame
      .split('\n')
      .find((line) => VERSION_REG.test(line))
      ?.slice(0, 8) ?? ''
  );
}

async function generateChangelog(): Promise<void> {
  console.log(` package.json version: ${version}\n`);

  const lastCommit = getLastChangeLogCommit();
  if (!lastCommit || lastCommit === '00000000') {
    console.log('no commit found, skip changelog update');
    return;
  }

  const changelogPath = path.resolve('CHANGELOG.md');
  const current = readFileSync(changelogPath, 'utf8');
  const header =
    current.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] ??
    current.match(/^# Changelog(?:\r?\n|$)/)?.[0] ??
    '';
  const sections = [header, current.slice(header.length)];

  await new Promise<void>((resolveStream, rejectStream) => {
    standardChangelog({}, null, { from: lastCommit, to: 'HEAD' })
      .on('data', (chunk: Buffer | string) => {
        let section = chunk.toString().trim();
        section = section.replaceAll(/\(([\d-]+)\)/g, '`$1`');
        section = section.replaceAll(/^#\s/gm, '## ').trim();
        sections.splice(1, 0, `${section}\n`);
      })
      .on('end', resolveStream)
      .on('error', rejectStream);
  });

  await writeFile(changelogPath, sections.join('\n'), 'utf8');
  console.log('generate changelog done.');
}

await generateChangelog();
