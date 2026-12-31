import { escapeHTML, escapeRCDATA, isUnsafeUrl } from '../src';

describe('escape Utils', () => {
  describe('escapeHTML', () => {
    const testCases = [
      { input: '<div>', expected: '&lt;div&gt;' },
      { input: '"quote"', expected: '&quot;quote&quot;' },
      { input: '&ampersand', expected: '&amp;ampersand' },
      { input: "'single'", expected: '&#39;single&#39;' },
      {
        input: '<div class="test">&</div>',
        expected: '&lt;div class=&quot;test&quot;&gt;&amp;&lt;/div&gt;',
      },
      { input: '', expected: '' },
      { input: 'normal text', expected: 'normal text' },
      { input: 123, expected: '123' },
      { input: null, expected: 'null' },
      { input: undefined, expected: 'undefined' },
    ];

    testCases.forEach(({ input, expected }) => {
      it(`should escapeHTML '${input}' to '${expected}'`, () => {
        expect(escapeHTML(input)).toBe(expected);
      });
    });

    it('should escape all HTML special characters', () => {
      const input = '<>&"\'test';
      const expected = '&lt;&gt;&amp;&quot;&#39;test';
      expect(escapeHTML(input)).toBe(expected);
    });

    it('should handle text without special characters efficiently', () => {
      const input = 'Hello World 123';
      expect(escapeHTML(input)).toBe(input);
    });

    it('should handle consecutive special characters', () => {
      const input = '<<<>>>&&&"""\'\'\'';
      const expected = '&lt;&lt;&lt;&gt;&gt;&gt;&amp;&amp;&amp;&quot;&quot;&quot;&#39;&#39;&#39;';
      expect(escapeHTML(input)).toBe(expected);
    });

    it('should convert non-string values to strings before escaping', () => {
      expect(escapeHTML(true)).toBe('true');
      expect(escapeHTML(false)).toBe('false');
      expect(escapeHTML(0)).toBe('0');
      expect(escapeHTML({})).toContain('[object Object]');
    });
  });
});

// Security invariants are intentionally phrased in terms of parser delimiters,
// rather than snapshots, so future escaping changes cannot reintroduce a sink.
describe('security properties', () => {
  const sampleStrings = (() => {
    let state = 0x5eed1234;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const alphabet = '<>&"\'!-/?=\u0000\u0009\u000A\u000D\u001F\u007FaAzZ09 ';
    const samples = [
      '',
      'plain text',
      '<>&"\'',
      '<!--',
      '-->',
      '--!>',
      '<!--<!----!>-->',
      '</script><img src=x onerror=alert(1)>',
      '&amp;&lt;&gt;&quot;&#39;&unknown;',
    ];
    for (let run = 0; run < 100; run++) {
      const length = nextInt(40);
      let value = '';
      for (let index = 0; index < length; index++) {
        value += alphabet[nextInt(alphabet.length)];
      }
      samples.push(value);
    }
    return samples;
  })();

  it('never emits a raw HTML delimiter from arbitrary text', () => {
    for (const input of sampleStrings) {
      const output = escapeHTML(input);
      expect(output).not.toMatch(/[<>"']/);
      expect(output).not.toMatch(/&(?!amp;|quot;|#39;|lt;|gt;)/);
    }
  });

  it('never emits a raw RCDATA closing delimiter', () => {
    for (const input of sampleStrings) {
      const output = escapeRCDATA(input);
      expect(output).not.toContain('<');
    }
  });

  it('rejects javascript and vbscript URLs despite ASCII controls', () => {
    const controlCases = [
      '',
      '\u0000',
      '\t\n\r ',
      '\u0001\u000B\u000C\u001F\u007F',
      ...sampleStrings.map((sample) => sample.replaceAll(/[^\u0000-\u0020\u007F]/g, '')),
    ];
    for (const insertion of controlCases) {
      expect(isUnsafeUrl(`java${insertion}script:alert(1)`)).toBe(true);
      expect(isUnsafeUrl(`vb${insertion}script:alert(1)`)).toBe(true);
    }
  });

  it('rejects markup-bearing data MIME types and accepts image data', () => {
    for (const mime of ['text/html', 'text/xml', 'application/xml', 'image/svg+xml']) {
      expect(isUnsafeUrl(`data:${mime},payload`)).toBe(true);
    }
    expect(isUnsafeUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isUnsafeUrl('data:text/plain,payload')).toBe(false);
  });
});
