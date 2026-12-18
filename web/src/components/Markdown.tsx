import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';
import { memo, useState, type ReactNode } from 'react';
import { parseInline, parseMarkdown, type Block } from '../../../shared/markdown.ts';

function Math({ tex, display }: { tex: string; display: boolean }) {
  // KaTeX escapes its input; what it can't read is shown as it was written
  const html = katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: false });
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function Inline({ text }: { text: string }): ReactNode {
  return parseInline(text).map((t, i) => {
    switch (t.t) {
      case 'code':
        return <code key={i}>{t.text}</code>;
      case 'math':
        return <Math key={i} tex={t.text} display={t.display} />;
      case 'bold':
        return <strong key={i}><Inline text={t.text} /></strong>;
      case 'italic':
        return <em key={i}><Inline text={t.text} /></em>;
      default:
        return t.text;
    }
  });
}

function Code({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  return (
    <div className="md-code">
      <button className="link" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      <pre>{text}</pre>
    </div>
  );
}

function BlockView({ block: b }: { block: Block }) {
  switch (b.t) {
    case 'code':
      return <Code text={b.text} />;
    case 'math':
      return <Math tex={b.text} display />;
    case 'heading':
      return <p className="md-heading"><Inline text={b.text} /></p>;
    case 'item':
      return (
        <div className="md-item" style={{ marginLeft: b.depth * 18 }}>
          <span className="md-marker">{b.marker}</span>
          <div><Inline text={b.text} /></div>
        </div>
      );
    default:
      return <p><Inline text={b.text} /></p>;
  }
}

/** An AI answer in light Markdown: paragraphs, lists, code and math. No HTML, links or images. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      {parseMarkdown(text).map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  );
});
