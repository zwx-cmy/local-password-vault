// 构建前把纯静态前端同步到 dist/，避免把 node_modules 与 src-tauri 打包进应用。
import { cpSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
for (const p of ['index.html', 'css', 'js', 'tests']) {
  cpSync(resolve(root, p), resolve(dist, p), { recursive: true });
  console.log('synced', p);
}
