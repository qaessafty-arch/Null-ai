import { useState, type ReactNode } from "react";

/**
 * Safe Markdown subset for model output: headings, lists, paragraphs, bold, inline code and
 * fenced code blocks with a copy button and light highlighting. Everything becomes React
 * elements; model output is never injected as HTML, and links are left as plain text.
 */
export function RichText({ text }: { text: string }) {
  const visible = text.replace(/<attachment[\s\S]*?<\/attachment>/g, "[attachment]");
  const parts = visible.split(/```([\w+-]*)\n?([\s\S]*?)(?:```|$)/g);
  const out: ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    out.push(...proseBlocks(parts[i] ?? "", `b${i}`));
    if (parts[i + 2] !== undefined) out.push(<CodeBlock key={`c${i}`} lang={parts[i + 1] ?? ""} code={parts[i + 2]!} />);
  }
  return <>{out}</>;
}

function proseBlocks(prose: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const lines = prose.split("\n");
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushPara = () => {
    if (para.join("").trim()) out.push(<p key={`${key}p${out.length}`}>{inline(para.join("\n").trim())}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, j) => <li key={j}>{inline(it)}</li>);
    out.push(list.ordered ? <ol key={`${key}l${out.length}`}>{items}</ol> : <ul key={`${key}l${out.length}`}>{items}</ul>);
    list = null;
  };
  for (const line of lines) {
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.+)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1]!.length;
      out.push(level <= 2 ? <h3 key={`${key}h${out.length}`}>{inline(heading[2]!)}</h3> : <h4 key={`${key}h${out.length}`}>{inline(heading[2]!)}</h4>);
    } else if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return out;
}

function inline(s: string): ReactNode[] {
  return s.split(/(`[^`]+`|\*\*[^*]+\*\*|(?<![\w*])\*[^*\s][^*]*?\*(?![\w*]))/g).map((seg, k) => {
    if (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2) return <code key={k}>{seg.slice(1, -1)}</code>;
    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) return <strong key={k}>{seg.slice(2, -2)}</strong>;
    if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) return <em key={k}>{seg.slice(1, -1)}</em>;
    return <span key={k}>{seg}</span>;
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the code stays selectable */
    }
  };
  return (
    <figure className="codeblock">
      <figcaption>
        <span>{lang || "code"}</span>
        <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </figcaption>
      <pre className="n-code" data-lang={lang || undefined}>{highlight(code, lang)}</pre>
    </figure>
  );
}

const KEYWORDS = new Set(
  "const let var function return if else for while do switch case break continue import from export default class extends new async await try catch finally throw typeof instanceof in of def elif lambda pass yield with as fn pub use mut struct impl enum match type interface trait where self Self package func go defer echo then fi done select insert update delete where".split(" "),
);
const LITERALS = new Set("true false null undefined None True False nil".split(" "));
const TOKEN = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w]*\b)/g;
const HASH_COMMENTS = new Set(["sh", "bash", "zsh", "shell", "py", "python", "yaml", "yml", "toml", "rb", "ruby", "ps1", "powershell", "dockerfile", "make"]);

/** Light, dependency-free highlighting: comments, strings, numbers, keywords. Text stays text. */
export function highlight(code: string, lang: string): ReactNode[] {
  const hash = HASH_COMMENTS.has(lang.toLowerCase());
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of code.matchAll(TOKEN)) {
    const tok = m[0];
    const at = m.index ?? 0;
    if (tok.startsWith("#") && !hash) continue; // e.g. CSS colours, C preprocessor: leave plain
    if (at > last) out.push(code.slice(last, at));
    const cls = tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("#")
      ? "tk-c"
      : /^["'`]/.test(tok)
        ? "tk-s"
        : /^\d/.test(tok)
          ? "tk-n"
          : KEYWORDS.has(tok)
            ? "tk-k"
            : LITERALS.has(tok)
              ? "tk-n"
              : null;
    out.push(cls ? <span key={at} className={cls}>{tok}</span> : tok);
    last = at + tok.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}
