type Attribute = string | number | boolean | null | undefined;
type Attributes = Readonly<Record<string, Attribute>> | null;
export type Child = Node | string | number | boolean | null | undefined | readonly Child[];

const isChildList = (child: Child): child is readonly Child[] => Array.isArray(child);

function append(parent: Element | DocumentFragment, children: readonly Child[]) {
  for (const child of children) {
    if (isChildList(child)) append(parent, child);
    else if (child != null && child !== "") parent.append(typeof child === "object" ? child : String(child));
  }
}

function populate(element: Element, attributes: Attributes, children: readonly Child[]) {
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value != null) element.setAttribute(name, String(value));
  }
  append(element, children);
  element.normalize();
}

export function dom(document: Document) {
  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Attributes,
    ...children: Child[]
  ): HTMLElementTagNameMap[K];
  function el(tag: `${string}-${string}`, attributes: Attributes, ...children: Child[]): HTMLElement;
  function el(tag: string, attributes: Attributes, ...children: Child[]) {
    const element = document.createElement(tag);
    populate(element, attributes, children);
    return element;
  }
  return {
    el,
    template(...children: Child[]) {
      const element = document.createElement("template");
      append(element.content, children);
      element.content.normalize();
      return element;
    },
    svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Attributes, ...children: Child[]) {
      const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
      populate(element, attributes, children);
      return element;
    },
    fragment(...children: Child[]) {
      const fragment = document.createDocumentFragment();
      append(fragment, children);
      fragment.normalize();
      return fragment;
    },
  };
}

export function revealHorizontalChild(bar: HTMLElement, child: HTMLElement | null, gap = 0): void {
  if (!child || bar.scrollWidth <= bar.clientWidth) return;
  const frame = bar.getBoundingClientRect();
  const box = child.getBoundingClientRect();
  if (box.left < frame.left) bar.scrollLeft -= frame.left - box.left + gap;
  else if (box.right > frame.right) bar.scrollLeft += box.right - frame.right + gap;
}

export function sameChildren(left: ParentNode, right: ParentNode): boolean {
  const children = Array.from(right.childNodes);
  const templates = left.querySelectorAll("template");
  return (
    left.childNodes.length === children.length &&
    children.every((child, index) => child.isEqualNode(left.childNodes[index] ?? null)) &&
    Array.from(right.querySelectorAll("template")).every(
      (template, index) => templates[index] && sameChildren(templates[index].content, template.content),
    )
  );
}
