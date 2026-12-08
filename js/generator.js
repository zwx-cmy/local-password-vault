// generator.js —— 强密码生成器。使用拒绝采样避免取模偏置，
// 所有随机性来自 crypto.getRandomValues，不使用 Math.random。
import { randomBytes } from './crypto.js';

const SETS = {
  upper:   'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lower:   'abcdefghijklmnopqrstuvwxyz',
  digits:  '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?'
};

function uniformInt(maxExclusive) {
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  let x;
  do {
    crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return x % maxExclusive;
}

export function generatePassword({ length = 20, upper = true, lower = true, digits = true, symbols = true } = {}) {
  if (!Number.isInteger(length) || length < 8 || length > 64) {
    throw new Error('密码长度必须为 8 到 64 的整数');
  }
  const chosen = [];
  if (upper) chosen.push(SETS.upper);
  if (lower) chosen.push(SETS.lower);
  if (digits) chosen.push(SETS.digits);
  if (symbols) chosen.push(SETS.symbols);
  if (chosen.length === 0) throw new Error('至少选择一种字符类型');

  const all = chosen.join('');
  const chars = chosen.map(set => set[uniformInt(set.length)]);
  while (chars.length < length) chars.push(all[uniformInt(all.length)]);

  for (let i = chars.length - 1; i > 0; i--) {
    const j = uniformInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
