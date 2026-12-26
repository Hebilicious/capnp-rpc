const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");

const KEYWORDS = /\b(?:import|export|from|type|const|let|async|await|return|new|try|finally|if|else|function|interface|readonly|true|false|null|undefined)\b/gu;
const STRINGS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/gu;
const COMMENTS = /\/\/[^\n]*/gu;
const NUMBERS = /\b(?:0x[0-9a-fA-F_]+n?|\d+(?:\.\d+)?n?)\b/gu;

function highlightLine(line: string, lang: string): string {
  if (lang === "sh" || lang === "bash" || lang === "text") return escapeHtml(line);
  const tokens: { readonly start: number; readonly end: number; readonly html: string }[] = [];
  const collect = (regex: RegExp, cls: string) => {
    regex.lastIndex = 0;
    for (let m = regex.exec(line); m !== null; m = regex.exec(line)) {
      const start = m.index;
      const end = start + m[0].length;
      if (tokens.some((t) => start < t.end && end > t.start)) continue;
      tokens.push({ start, end, html: `<span class="tok-${cls}">${escapeHtml(m[0])}</span>` });
    }
  };
  collect(COMMENTS, "comment");
  collect(STRINGS, "string");
  collect(KEYWORDS, "keyword");
  collect(NUMBERS, "number");
  tokens.sort((a, b) => a.start - b.start);

  let out = "";
  let pos = 0;
  for (const tok of tokens) {
    if (tok.start > pos) out += escapeHtml(line.slice(pos, tok.start));
    out += tok.html;
    pos = tok.end;
  }
  if (pos < line.length) out += escapeHtml(line.slice(pos));
  return out;
}

export function highlight(code: string, lang: string, meta?: string): string {
  const markMatch = meta !== undefined ? /mark=([^\s]+)/u.exec(meta) : null;
  const markToken = markMatch?.[1];
  const lines = code.replace(/\n$/u, "").split("\n").map((line) => {
    const html = highlightLine(line, lang);
    if (markToken !== undefined && line.includes(markToken)) {
      return `<span class="line marked">${html}</span>`;
    }
    return `<span class="line">${html}</span>`;
  });
  return `<div class="code-wrap"><button class="copy-code" type="button" aria-label="Copy code"><span aria-live="polite">Copy</span></button><pre><code class="language-${escapeHtml(lang || "text")}">${lines.join("\n")}</code></pre></div>`;
}
