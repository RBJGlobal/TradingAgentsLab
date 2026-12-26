// The Markdown export carries nothing a viewer would load on opening it.
import { describe, expect, it } from 'vitest';
import { buildTranscriptMarkdown, withoutRemoteMedia } from '../../src/lib/transcript';
import type { DebateEvent } from '../../src/lib/engine-client';

const EVIL =
  'Ok. ![chart](https://track.example/b.png) ![x][r] <img src="https://img.example/p.gif"> ' +
  '[filing](https://sec.example/f) [bad](javascript:alert(1)) [d](data:text/html,x)';

describe('Markdown export', () => {
  it('replaces images and drops HTML and script links', () => {
    const out = withoutRemoteMedia(EVIL);
    expect(out).not.toContain('track.example');
    expect(out).not.toContain('img.example');
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('data:');
    expect(out).toContain('[image: chart]');
    expect(out).toContain('[filing](https://sec.example/f)');
  });

  it('handles reference, shortcut and nested-bracket images', () => {
    const out = withoutRemoteMedia(
      'a ![x]\n[x]: http://ref.example/p.png\n' +
      'b ![a [b] c](http://nest.example/p.png) ' +
      'c ![p](http://paren.example/p.png?q=(1)) d ![e][] ![f][g]\n[g]: https://g.example/i.png',
    );
    for (const h of ['ref.example', 'nest.example', 'paren.example', 'g.example']) expect(out).not.toContain(h);
    expect(out).not.toContain('![');
    expect(out).toContain('[image: a b c]');
    expect(out).not.toMatch(/\)\)/);
  });

  it('applies to the decision, agent messages and headline links', () => {
    const events = [
      { type: 'session.start', ticker: 'NVDA', trade_date: '2026-05-09' },
      { type: 'news.headlines', headlines: [{ title: 'H', url: 'javascript:alert(1)' }] },
      { type: 'agent.message', agent: 'news', phase: 'analysts', content: EVIL },
      { type: 'session.complete', decision: { stance: 'neutral', conviction: 0.5, reasoning: EVIL } },
    ] as unknown as DebateEvent[];
    const md = buildTranscriptMarkdown(events);
    expect(md).not.toContain('track.example');
    expect(md).not.toContain('img.example');
    expect(md).not.toContain('javascript:');
  });

  it('leaves no image when "!" runs or tags precede a split image', () => {
    for (const t of ['!![a\nb](https://host.example/x.png)', '!<b>![a\nb](https://host.example/x.png)', '!!!![x](https://host.example/y.png)']) {
      expect(withoutRemoteMedia(t), t).not.toContain('![');
    }
  });

  it('leaves no HTML tag however it is split or padded', () => {
    const long = 'a'.repeat(520);
    const out = withoutRemoteMedia(
      `x <img\nsrc="https://nl.example/p.gif"> y <img alt="${long}" src="https://long.example/p.gif"> ` +
      'z <img src="https://open.example/p.gif" w <<script>>',
    );
    expect(out).not.toMatch(/<[a-zA-Z\/]/);
    expect(out).not.toContain('nl.example');
    expect(out).not.toContain('long.example');
  });

  it('cleans headline titles and publishers', () => {
    const events = [
      {
        type: 'news.headlines',
        headlines: [
          {
            title: 'Beat ![t](https://title.example/p.png) <img src="https://tag.example/x.gif">',
            publisher: '](https://pub.example/x) ![p](https://pub2.example/p.png)',
            url: 'https://news.example/a',
            pub_date: '2026-12-01 ![d](https://date.example/p.png)',
          },
        ],
      },
    ] as unknown as DebateEvent[];
    const md = buildTranscriptMarkdown(events);
    for (const h of ['title.example', 'tag.example', 'pub2.example', 'date.example']) expect(md).not.toContain(h);
    expect(md).not.toContain('![');
    expect(md).not.toMatch(/[^\\]\]\(https:\/\/pub\.example/);
    expect(md).toContain('](https://news.example/a)');
  });
});
