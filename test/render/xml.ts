// 测试用：不靠依赖的 XML 良构检查。

/** 不靠依赖的 XML 良构检查：标签配对、属性带引号、实体合法。 */
export function wellFormed(xml: string): string | undefined {
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|(<)|(&(?!(?:amp|lt|gt|quot|#\d+|#x[0-9a-f]+);))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[5]) return `孤立的 < 在 ${m.index}`;
    if (m[6]) return `非法的 & 在 ${m.index}：${xml.slice(m.index, m.index + 12)}`;
    if (!m[2]) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return `</${m[2]}> 没配上`;
    } else if (!m[4]) stack.push(m[2]);
  }
  return stack.length ? `没关上：${stack.join(",")}` : undefined;
}

