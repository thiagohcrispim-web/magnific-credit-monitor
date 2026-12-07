/**
 * Leitor mínimo de TOON (Token-Oriented Object Notation), o formato em que algumas
 * ferramentas do MCP do Magnific (ex.: creations_search) respondem em vez de JSON.
 *
 * Cobre o que o Magnific usa: objetos por indentação (`chave: valor` / `chave:`),
 * listas `chave[N]:` com itens `- `, listas inline `chave[N]: a,b` e tabulares
 * `chave[N]{c1,c2}:` com uma linha por item. Strings entre aspas seguem JSON.
 */

interface Line {
  indent: number;
  text: string;
}

const KEY_RE = /^("(?:[^"\\]|\\.)*"|[^:"[{]+?)(?:\[(\d+)\])?(?:\{([^}]*)\})?:(?: (.*))?$/;

export function decodeToon(input: string): unknown {
  const lines: Line[] = input
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const indent = l.length - l.trimStart().length;
      return { indent, text: l.trim() };
    });
  if (lines.length === 0) return {};
  const [value] = parseObject(lines, 0, lines[0].indent);
  return value;
}

function parseObject(lines: Line[], start: number, indent: number): [Record<string, unknown>, number] {
  const obj: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length && lines[i].indent === indent && !isListItem(lines[i].text)) {
    const m = KEY_RE.exec(lines[i].text);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1].startsWith('"') ? (JSON.parse(m[1]) as string) : m[1].trim();
    const isArray = m[2] !== undefined;
    const fields = m[3];
    const rest = m[4];
    i++;
    if (isArray) {
      if (fields !== undefined) {
        const cols = splitRow(fields);
        const rows: Record<string, unknown>[] = [];
        while (i < lines.length && lines[i].indent > indent) {
          const cells = splitRow(lines[i].text).map(parsePrimitive);
          const row: Record<string, unknown> = {};
          cols.forEach((c, k) => (row[c] = cells[k]));
          rows.push(row);
          i++;
        }
        obj[key] = rows;
      } else if (rest !== undefined && rest !== "") {
        obj[key] = splitRow(rest).map(parsePrimitive);
      } else {
        const [list, next] = parseList(lines, i, indent);
        obj[key] = list;
        i = next;
      }
    } else if (rest !== undefined && rest !== "") {
      obj[key] = parsePrimitive(rest);
    } else if (i < lines.length && lines[i].indent > indent) {
      const [child, next] = parseObject(lines, i, lines[i].indent);
      obj[key] = child;
      i = next;
    } else {
      obj[key] = {};
    }
  }
  return [obj, i];
}

function parseList(lines: Line[], start: number, parentIndent: number): [unknown[], number] {
  const list: unknown[] = [];
  let i = start;
  if (i >= lines.length || lines[i].indent <= parentIndent) return [list, i];
  const itemIndent = lines[i].indent;
  while (i < lines.length && lines[i].indent === itemIndent && isListItem(lines[i].text)) {
    const rest = lines[i].text.slice(2);
    if (KEY_RE.test(rest) && !rest.startsWith('"')) {
      // "- chave: valor": vira um objeto cujas demais chaves estão em itemIndent + 2.
      lines[i] = { indent: itemIndent + 2, text: rest };
      const [obj, next] = parseObject(lines, i, itemIndent + 2);
      list.push(obj);
      i = next;
    } else {
      list.push(parsePrimitive(rest));
      i++;
    }
  }
  return [list, i];
}

function isListItem(text: string): boolean {
  return text.startsWith("- ") || text === "-";
}

/** Divide por vírgulas fora de aspas. */
function splitRow(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === '"' && text[k - 1] !== "\\") inQuotes = !inQuotes;
    if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parsePrimitive(raw: string): unknown {
  const s = raw.trim();
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return Number(s);
  return s;
}
