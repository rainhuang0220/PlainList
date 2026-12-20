import { describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import MarkdownReader from './MarkdownReader.vue';
import * as markdown from './safeMarkdown';
import { renderSafeMarkdown } from './safeMarkdown';

describe('safe ChatGPT journal markdown', () => {
  it('escapes every occurrence and preserves query strings and lines on WebViews without replaceAll', () => {
    const original = Object.getOwnPropertyDescriptor(String.prototype, 'replaceAll');
    let html: string;
    try {
      Reflect.deleteProperty(String.prototype, 'replaceAll');
      html = renderSafeMarkdown('&& <> "<>" \'\'\r\n[链接](https://example.org/a?x=1&y=2&z=3)\r- 第二行');
    } finally {
      if (original) Object.defineProperty(String.prototype, 'replaceAll', original);
    }
    expect(html).toContain('&amp;&amp; &lt;&gt; &quot;&lt;&gt;&quot; &#39;&#39;');
    expect(html).toContain('href="https://example.org/a?x=1&amp;y=2&amp;z=3"');
    expect(html).toContain('<li>第二行</li>');
  });

  it('falls back to escaped multiline text if the renderer fails', async () => {
    const renderer = vi.spyOn(markdown, 'renderSafeMarkdown').mockImplementationOnce(() => {
      throw new TypeError('unsupported');
    });
    try {
      const html = await renderToString(h(MarkdownReader, { text: '<img src=x>\n**正文**' }));
      expect(html).toContain('&lt;img src=x&gt;\n**正文**');
      expect(html).not.toContain('<img');
    } finally {
      renderer.mockRestore();
    }
  });

  it('renders supported reading elements', () => {
    const html = renderSafeMarkdown('## 标题\n\n- **完成**：`code`\n\n[资料](https://example.com)');
    expect(html).toContain('<h2>标题</h2>');
    expect(html).toContain('<strong>完成</strong>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('href="https://example.com"');
  });

  it('never executes raw HTML or unsafe links', () => {
    const html = renderSafeMarkdown('<script>alert(1)</script>\n\n[run](javascript:alert(1))');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;script&gt;');
  });
});
