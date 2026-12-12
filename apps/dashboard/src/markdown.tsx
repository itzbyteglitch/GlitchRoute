import { Fragment, type ReactNode } from "react";

/**
 * A deliberately small markdown renderer. It builds React nodes rather than HTML strings, so model
 * output can never inject markup. It covers what a chat transcript actually uses: paragraphs,
 * headings, lists, quotes, fenced code, inline code, bold, italics and links.
 */

function highlight(code: string, _language: string): ReactNode[] {
  const keywords =
    /^(const|let|var|function|return|if|else|for|while|import|from|export|class|new|await|async|try|catch|throw|true|false|null|undefined|def|elif|print|in|not|and|or|with|as)$/;
  const lines = code.split("\n");
  return lines.map((line, lineIndex) => {
    const tokens: ReactNode[] = [];
    let index = 0;
    const pattern = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/.*$|#.*$|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(line)) !== null) {
      if (match.index > index) tokens.push(line.slice(index, match.index));
      const value = match[0];
      let className = "";
      if (/^["'`]/.test(value)) className = "md-tok-string";
      else if (/^(\/\/|#)/.test(value)) className = "md-tok-comment";
      else if (keywords.test(value)) className = "md-tok-keyword";
      else if (/^\d/.test(value)) className = "md-tok-number";
      tokens.push(
        className ? (
          <span key={`${lineIndex}-${match.index}`} className={className}>
            {value}
          </span>
        ) : (
          <Fragment key={`${lineIndex}-${match.index}`}>{value}</Fragment>
        ),
      );
      index = match.index + value.length;
    }
    if (index < line.length) tokens.push(line.slice(index));
    return (
      <Fragment key={`line-${lineIndex}`}>
        {tokens}
        {lineIndex < lines.length - 1 ? "\n" : null}
      </Fragment>
    );
  });
}

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const value = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (value.startsWith("`")) {
      nodes.push(<code key={key} className="md-code">{value.slice(1, -1)}</code>);
    } else if (value.startsWith("**")) {
      nodes.push(<strong key={key}>{value.slice(2, -2)}</strong>);
    } else if (value.startsWith("*")) {
      nodes.push(<em key={key}>{value.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(value);
      if (link) {
        const href = link[2]!;
        const safe = /^(https?:|mailto:|\/|#)/.test(href) ? href : "#";
        nodes.push(
          <a key={key} href={safe} target="_blank" rel="noreferrer noopener">
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(value);
      }
    }
    last = match.index + value.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  let key = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trimStart().startsWith("```")) {
      const language = line.trim().slice(3).trim();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]!.trimStart().startsWith("```")) {
        body.push(lines[index]!);
        index += 1;
      }
      index += 1;
      blocks.push(
        <pre key={`code-${key++}`} className="md-pre">
          <code>{highlight(body.join("\n"), language)}</code>
        </pre>,
      );
      continue;
    }
    if (/^#{1,4}\s/.test(line)) {
      const level = line.match(/^#+/)![0].length;
      const content = line.replace(/^#+\s*/, "");
      const Tag = (`h${Math.min(level + 2, 6)}`) as keyof JSX.IntrinsicElements;
      blocks.push(<Tag key={`h-${key++}`}>{inline(content, `h${key}`)}</Tag>);
      index += 1;
      continue;
    }
    if (/^\s*[-*+]\s/.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*[-*+]\s/.test(lines[index]!)) {
        items.push(<li key={`li-${key++}`}>{inline(lines[index]!.replace(/^\s*[-*+]\s/, ""), `li${key}`)}</li>);
        index += 1;
      }
      blocks.push(<ul key={`ul-${key++}`}>{items}</ul>);
      continue;
    }
    if (/^\s*\d+\.\s/.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*\d+\.\s/.test(lines[index]!)) {
        items.push(<li key={`li-${key++}`}>{inline(lines[index]!.replace(/^\s*\d+\.\s/, ""), `ol${key}`)}</li>);
        index += 1;
      }
      blocks.push(<ol key={`ol-${key++}`}>{items}</ol>);
      continue;
    }
    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (index < lines.length && lines[index]!.startsWith(">")) {
        quote.push(lines[index]!.replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(<blockquote key={`q-${key++}`}>{inline(quote.join(" "), `q${key}`)}</blockquote>);
      continue;
    }
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index]!.trim() !== "" &&
      !/^#{1,4}\s/.test(lines[index]!) &&
      !/^\s*[-*+]\s/.test(lines[index]!) &&
      !lines[index]!.trimStart().startsWith("```")
    ) {
      paragraph.push(lines[index]!);
      index += 1;
    }
    blocks.push(<p key={`p-${key++}`}>{inline(paragraph.join(" "), `p${key}`)}</p>);
  }

  return <div className="md-body">{blocks}</div>;
}
