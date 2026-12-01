declare module 'node:fs' {
  const fs: {
    readFileSync(path: string | URL, encoding: 'utf8'): string;
  };
  export default fs;
}

declare module 'node:test' {
  export default function test(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  const assert: {
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
    match(string: string, regexp: RegExp, message?: string): void;
  };
  export default assert;
}
