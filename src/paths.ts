// 路径比较：判断两个写法不同的路径是不是同一个地方。
// Windows 上同一个文件夹可以有好几种写法：大小写不同、/ 和 \ 混着、带 \\?\ 前缀、8.3 短名（RUNNER~1）。
// pathKey 是纯函数（处理写法）；canonicalKey 先让系统把短名、链接展开，再交给 pathKey。

import { realpathSync } from "node:fs";
import { posix, resolve, win32 } from "node:path";

const isWin = () => process.platform === "win32";

/** 只看写法的比较键：Windows 上去掉 \\?\ 前缀、统一成 \、不分大小写；都去掉结尾的分隔符。 */
export function pathKey(p: string, win = isWin()): string {
  if (!win) {
    const n = posix.normalize(p);
    return n.length > 1 ? n.replace(/\/+$/, "") : n;
  }
  let s = p.replace(/\//g, "\\");
  if (/^\\\\\?\\UNC\\/i.test(s)) s = "\\\\" + s.slice(8);
  else if (/^\\\\[?.]\\/.test(s)) s = s.slice(4);
  s = win32.normalize(s);
  if (!/^[a-z]:\\$/i.test(s) && !/^\\+$/.test(s)) s = s.replace(/\\+$/, "");
  return s.toLowerCase();
}

/** 同一个地方吗（只看写法）。 */
export function samePath(a: string, b: string, win = isWin()): boolean {
  return pathKey(a, win) === pathKey(b, win);
}

/** 真实路径的比较键：先转成绝对路径、让系统展开短名和链接（不存在就算了），再取 pathKey。 */
export function canonicalKey(p: string): string {
  const abs = resolve(p);
  let real = abs;
  try {
    real = realpathSync.native(abs);
  } catch {
    /* 不存在的路径就按写法比 */
  }
  return pathKey(real);
}
