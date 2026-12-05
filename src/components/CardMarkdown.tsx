import React, { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { sanitizeMarkdownUrl } from '../utils/markdownFormatting';

export interface CardMarkdownProps {
  content: string;
  inline?: boolean;
  theme?: 'light' | 'dark';
  className?: string;
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

function transformMdastBreaks(node: MdastNode, inline: boolean): void {
  if (!Array.isArray(node.children)) return;
  if (node.type === 'code' || node.type === 'inlineCode') return;

  const nextChildren: MdastNode[] = [];
  for (const child of node.children) {
    if (inline && child.type === 'break') {
      nextChildren.push({ type: 'text', value: ' ' });
      continue;
    }

    if (child.type === 'text' && typeof child.value === 'string' && /\r?\n/.test(child.value)) {
      if (inline) {
        nextChildren.push({ type: 'text', value: child.value.replace(/\r?\n/g, ' ') });
      } else {
        const parts = child.value.split(/\r?\n/);
        parts.forEach((part, idx) => {
          if (part.length > 0) {
            nextChildren.push({ type: 'text', value: part });
          }
          if (idx < parts.length - 1) {
            nextChildren.push({ type: 'break' });
          }
        });
      }
      continue;
    }

    transformMdastBreaks(child, inline);
    nextChildren.push(child);
  }
  node.children = nextChildren;
}

function createRemarkCardBreaks(inline: boolean) {
  return function remarkCardBreaksPlugin() {
    return (tree: MdastNode) => {
      transformMdastBreaks(tree, inline);
    };
  };
}

const stripCardMetaComments = (raw: string): string =>
  raw.replace(/<!--card_meta:[\s\S]*?-->/g, '');

const handleLinkPointer = (e: React.PointerEvent | React.MouseEvent) => {
  e.stopPropagation();
};

const handleLinkDoubleClick = (e: React.MouseEvent) => {
  e.stopPropagation();
};

const handleLinkClick = (e: React.MouseEvent) => {
  e.stopPropagation();
};

export const CardMarkdown: React.FC<CardMarkdownProps> = React.memo(({
  content,
  inline = false,
  theme = 'light',
  className = '',
}) => {
  const cleanedContent = useMemo(() => stripCardMetaComments(content || ''), [content]);

  const remarkPlugins = useMemo(
    () => [remarkGfm, createRemarkCardBreaks(inline)],
    [inline]
  );

  const isDark = theme === 'dark';

  const linkClass = isDark
    ? 'text-sky-400 hover:text-sky-300 underline decoration-sky-400/50 underline-offset-2 break-words cursor-pointer'
    : 'text-blue-600 hover:text-blue-700 hover:underline decoration-blue-600/40 underline-offset-2 break-words cursor-pointer';

  const components = useMemo<Components>(() => {
    const renderLink = (href: string | undefined, children: React.ReactNode) => {
      const safeHref = sanitizeMarkdownUrl(href);
      if (!safeHref) {
        return <span>{children}</span>;
      }
      return (
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          data-drag-ignore="true"
          onPointerDown={handleLinkPointer}
          onMouseDown={handleLinkPointer}
          onDoubleClick={handleLinkDoubleClick}
          onClick={handleLinkClick}
          className={linkClass}
        >
          {children}
        </a>
      );
    };

    const renderImageAsLink = (src: string | undefined, alt: string | undefined) => {
      const label = (alt && alt.trim()) || src || '';
      const safeHref = sanitizeMarkdownUrl(src);
      if (!safeHref) {
        return <span>{label}</span>;
      }
      return (
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          data-drag-ignore="true"
          onPointerDown={handleLinkPointer}
          onMouseDown={handleLinkPointer}
          onDoubleClick={handleLinkDoubleClick}
          onClick={handleLinkClick}
          className={linkClass}
        >
          {label}
        </a>
      );
    };

    if (inline) {
      const inlineBlock = ({ children }: { children?: React.ReactNode }) => (
        <span className="inline [&:not(:last-child)]:mr-1">{children}</span>
      );

      return {
        p: inlineBlock,
        h1: inlineBlock,
        h2: inlineBlock,
        h3: inlineBlock,
        h4: inlineBlock,
        h5: inlineBlock,
        h6: inlineBlock,
        ul: inlineBlock,
        ol: inlineBlock,
        li: ({ children }) => (
          <span className="inline [&:not(:last-child)]:mr-1">{children}</span>
        ),
        blockquote: inlineBlock,
        pre: ({ children }) => (
          <span className="inline font-mono text-[12px]">{children}</span>
        ),
        code: ({ children }) => (
          <code className="px-1 rounded bg-neutral-100 text-neutral-700 font-mono text-[12px]">
            {children}
          </code>
        ),
        strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
        em: ({ children }) => <em className="italic">{children}</em>,
        del: ({ children }) => <del className="line-through text-neutral-400">{children}</del>,
        br: () => <span> </span>,
        hr: () => <span className="mx-1 text-neutral-300">·</span>,
        input: ({ type, checked }) => {
          if (type === 'checkbox') {
            return (
              <span className="mr-0.5 text-neutral-400" aria-hidden="true">
                {checked ? '☑' : '☐'}
              </span>
            );
          }
          return null;
        },
        table: inlineBlock,
        thead: inlineBlock,
        tbody: inlineBlock,
        tr: inlineBlock,
        th: inlineBlock,
        td: inlineBlock,
        a: ({ href, children }) => renderLink(href, children),
        img: ({ src, alt }) => renderImageAsLink(src, alt),
      };
    }

    return {
      p: ({ children }) => (
        <p className="my-0 [&:not(:last-child)]:mb-1 leading-[20px]">{children}</p>
      ),
      h1: ({ children }) => (
        <h1
          className={`text-sm font-semibold leading-[20px] mt-1 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-100' : 'text-neutral-800'
          }`}
        >
          {children}
        </h1>
      ),
      h2: ({ children }) => (
        <h2
          className={`text-[13px] font-semibold leading-[19px] mt-1 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-100' : 'text-neutral-800'
          }`}
        >
          {children}
        </h2>
      ),
      h3: ({ children }) => (
        <h3
          className={`text-xs font-semibold leading-[18px] mt-0.5 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-200' : 'text-neutral-700'
          }`}
        >
          {children}
        </h3>
      ),
      h4: ({ children }) => (
        <h4
          className={`text-xs font-semibold leading-[18px] mt-0.5 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-200' : 'text-neutral-700'
          }`}
        >
          {children}
        </h4>
      ),
      h5: ({ children }) => (
        <h5
          className={`text-xs font-medium leading-[18px] mt-0.5 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-300' : 'text-neutral-700'
          }`}
        >
          {children}
        </h5>
      ),
      h6: ({ children }) => (
        <h6
          className={`text-xs font-medium leading-[18px] mt-0.5 mb-0.5 first:mt-0 ${
            isDark ? 'text-neutral-300' : 'text-neutral-600'
          }`}
        >
          {children}
        </h6>
      ),
      ul: ({ className: ulClass, children }) => {
        const isTaskList = ulClass?.includes('contains-task-list');
        return (
          <ul
            className={`${
              isTaskList ? 'list-none pl-0' : 'list-disc pl-4'
            } my-0.5 space-y-0.5 [li>&]:my-0`}
          >
            {children}
          </ul>
        );
      },
      ol: ({ children }) => (
        <ol className="list-decimal pl-4 my-0.5 space-y-0.5 [li>&]:my-0">{children}</ol>
      ),
      li: ({ className: liClass, children }) => {
        const isTaskItem = liClass?.includes('task-list-item');
        return (
          <li
            className={`leading-[20px] [&>p]:inline [&>p]:mb-0 ${
              isTaskItem ? 'flex items-start gap-1.5 list-none' : ''
            }`}
          >
            {children}
          </li>
        );
      },
      input: ({ type, checked }) => {
        if (type === 'checkbox') {
          return (
            <input
              type="checkbox"
              checked={Boolean(checked)}
              disabled
              readOnly
              tabIndex={-1}
              className="mt-[3px] h-3.5 w-3.5 rounded border-neutral-300 accent-neutral-600 shrink-0 pointer-events-none cursor-default"
            />
          );
        }
        return null;
      },
      strong: ({ children }) => (
        <strong className={`font-semibold ${isDark ? 'text-neutral-100' : 'text-neutral-800'}`}>
          {children}
        </strong>
      ),
      em: ({ children }) => <em className="italic">{children}</em>,
      del: ({ children }) => (
        <del className={`line-through ${isDark ? 'text-neutral-500' : 'text-neutral-400'}`}>
          {children}
        </del>
      ),
      blockquote: ({ children }) => (
        <blockquote
          className={`border-l-2 pl-2 my-0.5 [&>p]:mb-0 ${
            isDark
              ? 'border-neutral-600 text-neutral-400'
              : 'border-neutral-300 text-neutral-500'
          }`}
        >
          {children}
        </blockquote>
      ),
      pre: ({ children }) => (
        <pre
          data-drag-ignore="true"
          onPointerDown={(e) => e.stopPropagation()}
          className={`my-1 p-1.5 rounded-md border font-mono text-[11px] leading-snug overflow-x-auto overscroll-contain whitespace-pre ${
            isDark
              ? 'bg-neutral-900 border-neutral-700 text-neutral-200'
              : 'bg-neutral-100 border-neutral-200/80 text-neutral-800'
          }`}
        >
          {children}
        </pre>
      ),
      code: ({ children }) => (
        <code
          className={`px-1 py-[1px] rounded font-mono text-[12px] [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:border-0 [pre_&]:text-[11px] ${
            isDark
              ? 'bg-neutral-800 text-neutral-200'
              : 'bg-neutral-100 text-neutral-800'
          }`}
        >
          {children}
        </code>
      ),
      hr: () => (
        <hr className={`my-1.5 ${isDark ? 'border-neutral-700' : 'border-neutral-200'}`} />
      ),
      table: ({ children }) => (
        <div
          data-drag-ignore="true"
          onPointerDown={(e) => e.stopPropagation()}
          className="overflow-x-auto overscroll-contain my-1 rounded border border-neutral-200/80"
        >
          <table className="w-full text-[11px] border-collapse">{children}</table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className={isDark ? 'bg-neutral-800' : 'bg-neutral-100/80'}>{children}</thead>
      ),
      tbody: ({ children }) => (
        <tbody className={isDark ? 'divide-y divide-neutral-700' : 'divide-y divide-neutral-200/70'}>
          {children}
        </tbody>
      ),
      tr: ({ children }) => <tr>{children}</tr>,
      th: ({ children }) => (
        <th
          className={`px-1.5 py-1 text-left font-semibold border-r last:border-r-0 ${
            isDark ? 'border-neutral-700 text-neutral-200' : 'border-neutral-200/70 text-neutral-700'
          }`}
        >
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td
          className={`px-1.5 py-1 border-r last:border-r-0 ${
            isDark ? 'border-neutral-700 text-neutral-300' : 'border-neutral-200/70 text-neutral-600'
          }`}
        >
          {children}
        </td>
      ),
      a: ({ href, children }) => renderLink(href, children),
      img: ({ src, alt }) => renderImageAsLink(src, alt),
    };
  }, [inline, isDark, linkClass]);

  if (!cleanedContent) return null;

  if (inline) {
    return (
      <span className={`inline whitespace-normal ${className}`}>
        <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
          {cleanedContent}
        </ReactMarkdown>
      </span>
    );
  }

  return (
    <div className={`whitespace-normal break-words ${className}`}>
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {cleanedContent}
      </ReactMarkdown>
    </div>
  );
});
