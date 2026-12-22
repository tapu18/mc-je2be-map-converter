import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// docs/findings.md は分類ディレクトリだけの索引。個別ファイルへのリンクを足すと
// 並行するブランチのマージで同じ行が衝突するため、機械的に禁じる（#1139）。
const docs = join(import.meta.dirname, '..', 'docs');
const index = readFileSync(join(docs, 'findings.md'), 'utf8');
const links = [...index.matchAll(/\]\((findings\/[^)]*)\)/g)].map(match => match[1]!);

describe('docs/findings.md', () => {
  it('links every category directory under docs/findings/', () => {
    const directories = readdirSync(join(docs, 'findings'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => `findings/${entry.name}/`);
    const missing = directories.filter(directory => !links.includes(directory));
    expect(missing, '新しい分類ディレクトリを docs/findings.md の一覧に足してください').toEqual([]);
  });

  it('links only category directories, not individual files', () => {
    const fileLinks = links.filter(link => !/^findings\/[^/]+\/$/.test(link));
    expect(fileLinks, '個別ファイルへのリンクは docs/findings.md に書かず、分類ディレクトリに置くだけにしてください').toEqual([]);
  });

  it('links only existing directories', () => {
    const existing = new Set(readdirSync(join(docs, 'findings')).map(name => `findings/${name}/`));
    expect(links.filter(link => !existing.has(link))).toEqual([]);
  });
});
