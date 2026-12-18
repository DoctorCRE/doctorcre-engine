export type DomChild = Node | string | number | boolean | null | undefined | readonly DomChild[];
type Attributes = Record<string, string | number | boolean | null | undefined> | null;
export declare function domChildren(...children: DomChild[]): (Node | string)[];
export declare function domElements(doc?: Document | null): {
  el(tag: string, attributes?: Attributes, ...children: DomChild[]): HTMLElement;
  svg(tag: string, attributes?: Attributes, ...children: DomChild[]): SVGElement;
};
export declare function appShellMarkup(pathname: string, search?: string): string;
