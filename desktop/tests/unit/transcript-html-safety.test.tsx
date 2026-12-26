// Exported transcripts load nothing from the network and link only to web pages.
import { describe, expect, it } from 'vitest';
import { buildTranscriptHtml, safeHttpUrl, TRANSCRIPT_CSP } from '../../src/lib/transcript-html';
import type { DebateEvent } from '../../src/lib/engine-client';

function events(content: string, headlineUrl = 'https://example.com/a'): DebateEvent[] {
  return [
    { type: 'session.start', ticker: 'TSLA', trade_date: '2026-07-06' },
    { type: 'news.headlines', headlines: [{ title: 'Headline', url: headlineUrl, publisher: 'P', pub_date: '2026-07-06' }] },
    { type: 'agent.message', phase: 'analysts', agent: 'news_analyst', content },
    { type: 'session.complete', decision: { stance: 'neutral', conviction: 0.5, reasoning: content } },
  ] as unknown as DebateEvent[];
}

describe('exported transcript safety', () => {
  it('carries a CSP that blocks scripts, network loads, forms and base rewrites', () => {
    const { html } = buildTranscriptHtml(events('hi'));
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${TRANSCRIPT_CSP}">`);
    for (const d of ["default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'", 'img-src data:']) {
      expect(TRANSCRIPT_CSP).toContain(d);
    }
    expect(TRANSCRIPT_CSP).not.toMatch(/script-src|https?:/);
  });

  it('drops markdown images (no remote load when the file is opened)', () => {
    const { html } = buildTranscriptHtml(events('look ![pixel](https://tracker.example/p.gif?u=1)'));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('tracker.example');
    expect(html).toContain('[image: pixel]');
  });

  it('keeps https links and renders other schemes as plain text', () => {
    const { html } = buildTranscriptHtml(events(
      '[ok](https://example.org/x) [js](javascript:alert(1)) [file](file:///etc/passwd) [rel](/local)',
    ));
    expect(html).toContain('href="https://example.org/x"');
    expect(html).not.toMatch(/javascript:|file:\/\/|href="\/local"/);
    expect(html).toContain('rel="noreferrer noopener"');
  });

  it('only links headlines with a web URL', () => {
    expect(buildTranscriptHtml(events('x', 'javascript:alert(1)')).html).not.toContain('javascript:');
    expect(buildTranscriptHtml(events('x', 'https://news.example/a')).html).toContain('href="https://news.example/a"');
  });

  it('safeHttpUrl accepts only http and https', () => {
    expect(safeHttpUrl('https://a.example/')).toBe('https://a.example/');
    expect(safeHttpUrl('http://a.example/')).toBe('http://a.example/');
    for (const u of ['javascript:x', 'data:text/html,x', 'file:///x', 'mailto:a@b.c', '/rel', '', null, undefined]) {
      expect(safeHttpUrl(u as string)).toBeNull();
    }
  });
});
