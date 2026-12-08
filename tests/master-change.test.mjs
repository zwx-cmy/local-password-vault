// master-change.test.mjs —— 「修改主密码」弹窗校验逻辑回归测试
// 目的：真实执行 js/ui.js 与修复前备份，对照验证错误提示映射。
// 安全：全部使用假数据；断言与输出只涉及长度/布尔值，不打印任何密码原文。

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = 'D:/2026-12-08-09-02-45';
const SRC = `${ROOT}/password-vault/js/ui.js`;
const OLD = `${ROOT}/_backup/masterfix-20261208/ui.js.before`;

const { CFG } = await import(pathToFileURL(`${ROOT}/password-vault/js/config.js`).href);

// ---------- 最小 DOM 桩 ----------
function makeEnv() {
  const els = new Map();
  const el = id => {
    if (!els.has(id)) {
      els.set(id, {
        id, value: '', textContent: '', hidden: false, disabled: false,
        dataset: {}, type: 'text',
        classList: { add() {}, remove() {}, contains: () => false },
        addEventListener() {}, focus() {}, blur() {},
      });
    }
    return els.get(id);
  };

  const doc = {
    getElementById: el,
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => el('__t' + Math.random()),
    body: { appendChild() {}, classList: { add() {}, remove() {} } },
  };
  const win = {
    addEventListener() {},
    location: { href: '', hash: '' },
    history: { pushState() {}, back() {}, replaceState() {} },
  };

  let impl = async () => {};
  const calls = [];
  const V = new Proxy({
    hasVault: async () => false,
    getVaultVersion: async () => 2,
    isAutoUnlockEnabled: async () => false,
    autoUnlock: async () => { throw new Error('disabled'); },
    isUnlocked: () => false,
    changeMasterPassword: async (o, n) => { calls.push({ oldLen: o.length, newLen: n.length }); return impl(); },
  }, { get(t, k) { return k in t ? t[k] : async () => {}; } });

  const FIO = new Proxy({}, { get: () => async () => {} });
  return { el, win, calls, setImpl(fn) { impl = fn; } };
}

const ARGS = ['V', 'FIO', 'generatePassword', 'CFG', 'document', 'window',
  'history', 'location', 'setTimeout', 'clearTimeout', 'alert', 'confirm'];

function loadUi(file) {
  let code = fs.readFileSync(file, 'utf8');
  code = code.replace(/^\s*import[\s\S]*?;\s*$/gm, '');
  code = code.replace(/^export\s+/gm, '');
  return new Function(...ARGS, code);
}

// 统一入口：构造环境 + 执行源码
async function bootWith(file) {
  const env = makeEnv();
  const fn = loadUi(file);
  const stubs = {
    V: new Proxy({
      hasVault: async () => false,
      getVaultVersion: async () => 2,
      isAutoUnlockEnabled: async () => false,
      autoUnlock: async () => { throw new Error('disabled'); },
      isUnlocked: () => false,
      changeMasterPassword: async (o, n) => { env.calls.push({ oldLen: o.length, newLen: n.length }); return env.impl(); },
    }, { get(t, k) { return k in t ? t[k] : async () => {}; } }),
  };
  fn(
    stubs.V,
    new Proxy({}, { get: () => async () => {} }),
    () => 'Xx0!aaaa',
    CFG,
    { getElementById: env.el, querySelectorAll: () => [], addEventListener() {}, createElement: () => env.el('__t'), body: { appendChild() {}, classList: { add() {}, remove() {} } } },
    env.win,
    env.win.history,
    env.win.location,
    () => 0, () => {}, () => {}, () => false
  );
  await new Promise(r => setImmediate(r));
  return env;
}

// ---------- 用例（全部假数据） ----------
const OLD_OK = 'DummyOldPass1!';
const NEW_OK = 'DummyPass123!';

const cases = [
  { name: '三框正确、新旧一致', old: OLD_OK, nw: NEW_OK, cf: NEW_OK, ok: true, expect: '' },
  { name: '确认框少一个字符', old: OLD_OK, nw: NEW_OK, cf: 'DummyPass123', ok: true, expect: '两次输入不一致' },
  { name: '原主密码为空', old: '', nw: NEW_OK, cf: NEW_OK, ok: true, expect: '请输入原主密码' },
  { name: '新密码不足 6 位', old: OLD_OK, nw: 'Ab1!', cf: 'Ab1!', ok: true, expect: `新主密码至少 ${CFG.MIN_MASTER_LEN} 个字符` },
  { name: '原主密码错误（加密层抛出）', old: 'WrongOld1!', nw: NEW_OK, cf: NEW_OK, ok: false, expect: '原主密码错误' },
  { name: '两框带相同尾随空格', old: OLD_OK, nw: NEW_OK + ' ', cf: NEW_OK + ' ', ok: true, expect: '' },
  { name: '仅一框带尾随空格', old: OLD_OK, nw: NEW_OK, cf: NEW_OK + ' ', ok: true, expect: '两次输入不一致' },
  { name: '确认框混入全角空格', old: OLD_OK, nw: NEW_OK, cf: NEW_OK + '\u3000', ok: true, expect: '两次输入不一致' },
];

async function run(file) {
  const results = [];
  for (const c of cases) {
    const env = await bootWith(file);
    const sub = env.win.submitChangeMaster;
    if (typeof sub !== 'function') throw new Error('未导出 submitChangeMaster');
    env.el('old-master').value = c.old;
    env.el('new-master').value = c.nw;
    env.el('new-master-confirm').value = c.cf;
    env.el('master-error').textContent = '';
    env.impl = async () => { if (!c.ok) throw new Error('原主密码错误'); };
    await sub();
    results.push(env.el('master-error').textContent);
  }
  return results;
}

const fixed = await run(SRC);
const before = await run(OLD);

const w = (s, n) => String(s).padEnd(n, ' ').slice(0, n);
console.log(w('用例', 26) + w('期望', 20) + w('修复后', 22) + '修复前');
console.log('-'.repeat(82));
let pass = 0, passOld = 0;
cases.forEach((c, i) => {
  const okNew = fixed[i] === c.expect;
  const okOld = before[i] === c.expect;
  if (okNew) pass++;
  if (okOld) passOld++;
  console.log(
    w(c.name, 26) +
    w(c.expect || '(无错误)', 20) +
    w((okNew ? 'PASS ' : 'FAIL ') + (fixed[i] || '空'), 22) +
    ((okOld ? 'PASS ' : 'FAIL ') + (before[i] || '空'))
  );
});
console.log('-'.repeat(82));
console.log(`修复后: ${pass}/${cases.length} 通过    修复前: ${passOld}/${cases.length} 通过`);
process.exit(pass === cases.length ? 0 : 1);
