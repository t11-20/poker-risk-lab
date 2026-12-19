/**
 * Rendered markup as a tree of elements, enough for a test to ask what an element sits inside.
 * React's static markup is well formed, so a tag stack is all the parsing it needs. Not a DOM.
 */

const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);

export interface MarkupElement {
  readonly tag: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly parentElement: MarkupElement | null;
  readonly children: MarkupElement[];
  /** The markup between the open and close tags. */
  inner: string;
  /**
   * Offsets into the parent's `inner`. A search for the tag name binds the wrong close when the same
   * tag nests, and a void tag has no close tag to find.
   */
  openAt: number;
  endAt: number;
  hasAttribute(name: string): boolean;
}

export function markupTree(markup: string): MarkupElement {
  const make = (
    tag: string,
    attributes: Map<string, string>,
    parent: MarkupElement | null,
  ): MarkupElement => ({
    tag,
    attributes,
    parentElement: parent,
    children: [],
    inner: '',
    openAt: 0,
    endAt: 0,
    hasAttribute: (name) => attributes.has(name),
  });
  const root = make('#root', new Map(), null);
  root.endAt = markup.length;
  const open: { element: MarkupElement; contentStart: number }[] = [{ element: root, contentStart: 0 }];
  for (const match of markup.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/gu)) {
    const [whole, closing, tag = '', rest = ''] = match;
    const at = match.index ?? 0;
    const parentFrame = open.at(-1);
    if (parentFrame === undefined) throw new Error(`markup above the root at ${at}`);
    if (closing === '/') {
      const top = open.pop();
      if (top === undefined || top.element.tag !== tag) throw new Error(`unbalanced </${tag}> at ${at}`);
      top.element.inner = markup.slice(top.contentStart, at);
      const frame = open.at(-1);
      if (frame === undefined) throw new Error(`unbalanced </${tag}> at ${at}`);
      top.element.endAt = at + whole.length - frame.contentStart;
      continue;
    }
    const attributes = new Map<string, string>();
    for (const attribute of rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/gu)) {
      attributes.set(attribute[1] ?? '', attribute[2] ?? '');
    }
    const element = make(tag, attributes, parentFrame.element);
    element.openAt = at - parentFrame.contentStart;
    parentFrame.element.children.push(element);
    if (VOID.has(tag) || rest.endsWith('/')) {
      element.endAt = at + whole.length - parentFrame.contentStart;
    } else {
      open.push({ element, contentStart: at + whole.length });
    }
  }
  root.inner = markup;
  return root;
}

export function findAll(root: MarkupElement, test: (element: MarkupElement) => boolean): MarkupElement[] {
  const found: MarkupElement[] = [];
  const walk = (element: MarkupElement): void => {
    if (test(element)) found.push(element);
    for (const child of element.children) walk(child);
  };
  walk(root);
  return found;
}

export const hasClass = (element: MarkupElement, name: string): boolean =>
  (element.attributes.get('class') ?? '').split(/\s+/u).includes(name);
