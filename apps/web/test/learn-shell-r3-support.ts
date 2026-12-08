import { readFileSync } from 'node:fs';
import { withMedia } from '../../../packages/ui/test/support/css-math.ts';

export const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
export const styles = (file: string, ...conditions: string[]) =>
  withMedia(read(`../src/styles/${file}.css`).replace(/\/\*[\s\S]*?\*\//gu, ''), ...conditions);
export const PHONE = '(width < 37.5em)';
export const NARROW = '(width < 20em)';
