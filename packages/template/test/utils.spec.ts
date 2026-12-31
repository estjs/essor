import { describe, expect, it } from 'vitest';
import { omitProps } from '@estjs/shared';
import { useChildren } from '../src/components/transition-core';

describe('template utils', () => {
  describe('omitProps', () => {
    it('hides excluded keys from reads, "in", and Object.keys', () => {
      const source = { keep: 1, omit: 2, extra: 3 };
      const proxy = omitProps(source, ['omit']);

      expect(proxy.keep).toBe(1);
      expect((proxy as any).omit).toBeUndefined();
      expect('keep' in proxy).toBe(true);
      expect('omit' in proxy).toBe(false);
      expect(Object.keys(proxy)).toEqual(['keep', 'extra']);
    });

    it('hides descriptors for excluded keys while preserving visible ones', () => {
      const source = Object.create(null, {
        keep: {
          enumerable: true,
          configurable: true,
          value: 'visible',
        },
        omit: {
          enumerable: true,
          configurable: true,
          value: 'hidden',
        },
      });

      const proxy = omitProps(source, ['omit']);

      expect(Object.getOwnPropertyDescriptor(proxy, 'keep')?.value).toBe('visible');
      expect(Object.getOwnPropertyDescriptor(proxy, 'omit')).toBeUndefined();
    });
  });
});

describe('useChildren', () => {
  it('unwraps compiled slot shapes and reads getter-backed children on each call', () => {
    let current = 'first';
    const props = Object.defineProperty({}, 'children', {
      configurable: true,
      get() {
        return [() => current];
      },
    });
    const read = useChildren<string>(props);

    expect(read()).toBe('first');
    current = 'second';
    expect(read()).toBe('second');
    expect(useChildren<string>({ children: () => 'direct' })()).toBe('direct');
    expect(useChildren<string>({ children: 'plain' })()).toBe('plain');
  });
});
