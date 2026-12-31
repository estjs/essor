import { describe, expect, it } from 'vitest';
import { createSSRNode, escape, resolve, unsafeHTML } from '../../src/server/serialize';

describe('server/serialize', () => {
  it('escapes untrusted strings while preserving branded SSR nodes', () => {
    expect(escape('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(resolve(unsafeHTML('<b>x</b>'))).toBe('<b>x</b>');
    expect(resolve(createSSRNode('<i>ok</i>'))).toBe('<i>ok</i>');
    expect(resolve([null, false, 0, true, () => 'hi'])).toBe('0truehi');
  });
});
