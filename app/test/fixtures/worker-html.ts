import { JSDOM } from "jsdom";

type ContentOptions = { html?: boolean };
type EndTag = { before(content: string, options?: ContentOptions): void };
type HtmlElement = Omit<Element, "append"> & {
  setInnerContent(content: string, options?: ContentOptions): void;
  append(content: string, options?: ContentOptions): void;
  onEndTag(handler: (end: EndTag) => void | Promise<void>): void;
};

const escapeHtml = (text: string) => text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);

export class FixtureHtmlRewriter {
  handlers = new Map<string, { element(node: HtmlElement): void }>();
  on(selector: string, handler: { element(node: HtmlElement): void }) {
    this.handlers.set(selector, handler);
    return this;
  }
  transform(response: Response) {
    const handlers = this.handlers;
    return new Response(
      new ReadableStream({
        async start(stream) {
          const html = await response.text();
          if (!/<html[\s>]/i.test(html)) {
            stream.enqueue(new TextEncoder().encode(html));
            stream.close();
            return;
          }
          const dom = new JSDOM(html);
          const ends: (() => void | Promise<void>)[] = [];
          try {
            for (const [selector, handler] of handlers) {
              dom.window.document.querySelectorAll(selector).forEach((element) => {
                handler.element(
                  Object.assign(element, {
                    setInnerContent(content: string, options?: ContentOptions) {
                      if (options?.html) element.innerHTML = content;
                      else element.textContent = content;
                    },
                    append(content: string, options?: ContentOptions) {
                      element.insertAdjacentHTML("beforeend", options?.html ? content : escapeHtml(content));
                    },
                    onEndTag(end: (tag: EndTag) => void | Promise<void>) {
                      ends.push(() =>
                        end({
                          before(content: string, options?: ContentOptions) {
                            element.insertAdjacentHTML("beforeend", options?.html ? content : escapeHtml(content));
                          },
                        }),
                      );
                    },
                  }),
                );
              });
            }
            for (const end of ends) await end();
            stream.enqueue(new TextEncoder().encode(dom.serialize()));
            stream.close();
          } finally {
            dom.window.close();
          }
        },
      }),
      response,
    );
  }
}
