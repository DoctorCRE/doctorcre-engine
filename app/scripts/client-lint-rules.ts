import { createRequire } from "node:module";
import { parse } from "@babel/parser";
import { analyze, type Scope } from "eslint-scope";
import { JSDOM } from "jsdom";
import { isUiAsset } from "./ui-bundle.mjs";

type EstreeNode = Scope["block"];
type EstreeProgram = Parameters<typeof analyze>[0];
type Position = { line: number; column: number };
type SourceLocation = { start: Position; end: Position };
type LintNode = EstreeNode & { start: number; end: number; loc: SourceLocation; parent: LintNode | null };
type LintComment = { value: string; start: number; end: number; loc: SourceLocation };
type Detail = { message: string } & ({ node: LintNode } | { loc: SourceLocation });
type RuleContext = {
  sourceCode: { getAllComments(): LintComment[]; getScope(node: EstreeNode): Scope | undefined };
  report(detail: Detail): void;
};
type Report = (ruleId: string, detail: Detail) => void;
type Rule = { meta: { schema: [] }; create(context: RuleContext): Record<string, (node: LintNode) => void> };
type Message = { ruleId: string | null; message: string; line: number; column: number };
type LintResult = {
  filePath: string;
  messages: Message[];
  errorCount: number;
  warningCount: number;
  fatalErrorCount: number;
};
type Selector = { type: string };
type Esquery = {
  parse(selector: string): Selector;
  matches(node: LintNode, selector: Selector, ancestry: LintNode[]): boolean;
};

const require = createRequire(import.meta.url);
// esquery publishes no type declarations; this names the two calls used here.
const esquery: Esquery = require("esquery");

const isAstNode = (value: unknown): value is LintNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
const isLocated = <Comment extends { start?: number; end?: number; loc?: SourceLocation | null }>(
  comment: Comment,
): comment is Comment & LintComment => comment.start !== undefined && comment.end !== undefined && Boolean(comment.loc);
const nameOf = (node: unknown): string | undefined =>
  typeof node === "object" && node !== null && "name" in node && typeof node.name === "string" ? node.name : undefined;

function nodeRuleIssues(node: LintNode, source: string): string[] {
  const type: string = node.type;
  const issues = [
    "TSAnyKeyword",
    "TSNonNullExpression",
    "TSEnumDeclaration",
    "TSModuleDeclaration",
    "TSParameterProperty",
  ].includes(type)
    ? [`${type} is forbidden`]
    : [];
  if (!["TSAsExpression", "TSTypeAssertion"].includes(type)) return issues;
  const annotation: unknown = "typeAnnotation" in node ? node.typeAnnotation : undefined;
  const annotationType = isAstNode(annotation) ? String(annotation.type) : undefined;
  const annotationName = isAstNode(annotation) && "typeName" in annotation ? nameOf(annotation.typeName) : undefined;
  if (annotationType === "TSConstKeyword" || annotationName === "const") return issues;
  const previous = source.split("\n")[node.loc.start.line - 2] || "";
  if (!/^\s*\/\/\s+\S.{12,}$/.test(previous)) issues.push("A cast requires an adjacent one-line reason");
  return issues;
}

export function codeRuleIssues(source: string): string[] {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const issues: string[] = [];
  for (const comment of ast.comments ?? []) {
    if (/@ts-(?:ignore|expect-error|nocheck)|biome-ignore/.test(comment.value))
      issues.push("Suppression directives are forbidden");
  }
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    if (isAstNode(node)) issues.push(...nodeRuleIssues(node, source));
    const entries: [string, unknown][] = Object.entries(node);
    for (const [key, value] of entries) {
      if (["comments", "leadingComments", "trailingComments", "innerComments", "loc"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  }
  visit(ast.program);
  return issues;
}

const schedulers = new Set([
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback",
  "queueMicrotask",
]);

const client: { rules: Record<string, Rule> } = {
  rules: {
    "no-scheduler-alias": {
      meta: { schema: [] },
      create(context) {
        const name = (node: { computed: boolean; property: EstreeNode }): string | undefined => {
          if (!node.computed) return nameOf(node.property);
          let key: EstreeNode | null | undefined = node.property;
          if (key.type === "Identifier") {
            let scope = context.sourceCode.getScope(key);
            while (scope && !scope.set.has(key.name)) scope = scope.upper ?? undefined;
            const variable = scope?.set.get(key.name);
            if (variable?.defs.length !== 1) return;
            const [definition] = variable.defs;
            if (definition?.type !== "Variable" || definition.parent.kind !== "const") return;
            key = definition.node.init;
          }
          if (key?.type === "Literal") return typeof key.value === "string" ? key.value : undefined;
          if (key?.type === "TemplateLiteral" && key.expressions.length === 0)
            return key.quasis[0]?.value.cooked ?? undefined;
        };
        const globals = new Set(["window", "globalThis", "self"]);
        const isGlobal = (node: EstreeNode | null | undefined) => node?.type === "Identifier" && globals.has(node.name);
        const check = (node: LintNode) => {
          const parent = node.parent;
          if (!parent) return;
          if (
            parent.type === "CallExpression" &&
            parent.callee === node &&
            !(node.type === "MemberExpression" && node.computed && node.property.type === "Identifier")
          )
            return;
          if (parent.type === "UnaryExpression" && parent.operator === "typeof") return;
          if ((parent.type === "ConditionalExpression" || parent.type === "IfStatement") && parent.test === node)
            return;
          context.report({
            node,
            message:
              parent.type === "CallExpression" && parent.callee === node
                ? "Do not call schedulers through const-bound computed keys; use a direct bounded call site."
                : "Do not alias schedulers; call the scheduler directly with a bounded call-site exemption.",
          });
        };
        return {
          VariableDeclarator(node) {
            if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && isGlobal(node.init))
              globals.add(node.id.name);
          },
          AssignmentExpression(node) {
            if (node.type === "AssignmentExpression" && node.left.type === "Identifier" && isGlobal(node.right))
              globals.add(node.left.name);
          },
          Identifier(node) {
            if (node.type !== "Identifier" || !schedulers.has(node.name)) return;
            const scope = context.sourceCode.getScope(node);
            if (scope?.references.some((ref) => ref.identifier === node && ref.isRead())) check(node);
            if (node.parent?.type === "ExportSpecifier" && node.parent.local === node) check(node);
          },
          MemberExpression(node) {
            if (node.type !== "MemberExpression" || !isGlobal(node.object)) return;
            const key = name(node);
            if (key && schedulers.has(key)) check(node);
          },
          "ObjectPattern > Property"(node) {
            if (node.type !== "Property") return;
            const owner = node.parent?.parent;
            const key = name({ computed: node.computed, property: node.key });
            const source = owner && ("init" in owner ? owner.init : "right" in owner ? owner.right : undefined);
            if (
              key &&
              ["window", "globalThis", "self"].includes(key) &&
              node.value.type === "Identifier" &&
              isGlobal(source)
            )
              globals.add(node.value.name);
            const binding = nameOf(node.value) || ("left" in node.value ? nameOf(node.value.left) : undefined);
            const parameter =
              owner &&
              /Function/.test(owner.type) &&
              "params" in owner &&
              owner.params.some((param) => param === node.parent) &&
              binding === key;
            if (!parameter && key && schedulers.has(key)) {
              context.report({ node, message: "Do not destructure schedulers; call the scheduler directly." });
            }
          },
        };
      },
    },
    "bounded-exemption": {
      meta: { schema: [] },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (!/eslint-disable(?:-next-line|-line)?\b/.test(comment.value)) continue;
              const [directive = "", reason = ""] = comment.value.split(/\s--\s/, 2);
              if (
                !directive.includes("no-restricted-syntax") &&
                !/^\s*eslint-disable(?:-next-line|-line)?\s*$/.test(directive)
              )
                continue;
              const words = reason.toLowerCase().match(/[a-z]+(?:\/[a-z]+)?/g) || [];
              const placeholder = /\b(?:todo|fixme|tbd|n\/a|temporary|temp|later|xxx|placeholder)\b/i;
              const boundOrOwner =
                /^(?:once|cleared|clearTimeout|clearInterval|cancel|dispose|unmount|abort|stop|max|cap|limit|until|after|only|single|owner|debounce|throttle)$/i;
              if (
                placeholder.test(reason) ||
                words.filter((word) => !placeholder.test(word) && !boundOrOwner.test(word)).length < 4 ||
                !words.some((word) => boundOrOwner.test(word))
              ) {
                context.report({
                  loc: comment.loc,
                  message: "Exemption reasons must explain a bound or owner in at least four words.",
                });
              }
            }
          },
        };
      },
    },
  },
};

const message =
  "Use createPageBudget / createRequestBudget for bounded reads; use TanStack Query refetchInterval for React polling. Audited sites need an inline reason naming the bound.";
const restrictedCall = (names: string) =>
  `:matches(CallExpression, NewExpression):matches([callee.name=/^(${names})$/], [callee.property.name=/^(${names})$/], [callee.property.value=/^(${names})$/], [callee.property.type="TemplateLiteral"][callee.property.expressions.length=0][callee.property.quasis.0.value.cooked=/^(${names})$/])`;
const transportAliases = (name: string) => [
  `VariableDeclarator:matches([init.name="${name}"], [init.property.name="${name}"], [init.property.value="${name}"])`,
  `ObjectPattern > Property:matches([key.name="${name}"], [key.value="${name}"])`,
];
const restrictions = [
  ...transportAliases("EventSource"),
  ":matches(WhileStatement, DoWhileStatement, ForStatement, ForOfStatement[await=true], ForOfStatement:has(AwaitExpression), ForInStatement:has(AwaitExpression))",
  "FunctionDeclaration[id.name=/^create(Page|Request)Budget$/]",
  restrictedCall("setInterval|setTimeout|requestAnimationFrame|requestIdleCallback|queueMicrotask|EventSource"),
  ":matches(CallExpression, NewExpression):matches([callee.name=/retry|reconnect|refetchInterval/i], [callee.property.name=/retry|reconnect|refetchInterval/i], [callee.property.value=/retry|reconnect|refetchInterval/i])",
  "Property:matches([key.name=/retry|reconnect|refetchInterval/i], [key.value=/retry|reconnect|refetchInterval/i])",
  'CallExpression:matches([callee.name="addEventListener"], [callee.property.name="addEventListener"], [callee.property.value="addEventListener"]):not([arguments.0.type="Literal"][arguments.0.value!=/^(focus|online|visibilitychange|pageshow)$/])',
];
const socketRestrictions = [...transportAliases("WebSocket"), restrictedCall("WebSocket")];
const liveChannel = "src/ui/live-channel.ts";

const ancestry = (node: LintNode) => {
  const parents: LintNode[] = [];
  for (let parent = node.parent; parent; parent = parent.parent) parents.push(parent);
  return parents;
};

function parseScript(text: string): { program: EstreeProgram } | { failure: Message } {
  try {
    // The estree plugin makes Babel return ESTree nodes instead of its declared Babel shape.
    const program = parse(text, {
      sourceType: "module",
      plugins: ["typescript", "jsx", "estree"],
      ranges: true,
      allowAwaitOutsideFunction: true,
    }).program as unknown as EstreeProgram;
    return { program };
  } catch (error) {
    const at: Partial<Position> | undefined = Reflect.get(Object(error), "loc");
    const message = error instanceof Error ? error.message : String(error);
    return { failure: { ruleId: null, message, line: at?.line || 1, column: (at?.column || 0) + 1 } };
  }
}

function linkedNodes(program: EstreeProgram): LintNode[] {
  const nodes: LintNode[] = [];
  function visit(node: unknown, parent: LintNode | null) {
    if (!isAstNode(node)) return;
    Object.defineProperty(node, "parent", { value: parent, configurable: true });
    nodes.push(node);
    const entries: [string, unknown][] = Object.entries(node);
    for (const [key, value] of entries) {
      if (["comments", "leadingComments", "trailingComments", "innerComments", "loc", "tokens"].includes(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) visit(child, node);
    }
  }
  visit(program, null);
  return nodes;
}

function scriptComments(text: string): LintComment[] {
  const { comments } = parse(text, {
    sourceType: "module",
    plugins: ["typescript", "jsx", "estree"],
    allowAwaitOutsideFunction: true,
  });
  return (comments ?? []).filter(isLocated);
}

function runRule(nodes: LintNode[], listeners: Record<string, (node: LintNode) => void>) {
  const selectors = Object.entries(listeners).map(
    ([selector, listener]) => [esquery.parse(selector), listener] as const,
  );
  for (const node of nodes)
    for (const [selector, listener] of selectors) if (esquery.matches(node, selector, ancestry(node))) listener(node);
}

function runRules(nodes: LintNode[], sourceCode: RuleContext["sourceCode"], report: Report) {
  for (const [name, rule] of Object.entries(client.rules))
    runRule(nodes, rule.create({ sourceCode, report: (detail) => report(`client/${name}`, detail) }));
}

function restrictedDirective(comment: LintComment): string | undefined {
  const directive = comment.value.split(/\s--\s/, 1)[0] ?? "";
  const match = directive.match(/^\s*(eslint-disable(?:-next-line|-line)?|eslint-enable)(?:\s+(.*?))?\s*$/);
  if (!match) return undefined;
  const names = (match[2] || "").split(/[\s,]+/).filter(Boolean);
  return names.length && !names.includes("no-restricted-syntax") ? undefined : match[1];
}

function exempt(node: LintNode, comments: LintComment[]): boolean {
  let disabled = false;
  for (const comment of comments) {
    const directive = restrictedDirective(comment);
    if (directive === "eslint-disable-next-line" && comment.loc.end.line + 1 === node.loc.start.line) return true;
    if (directive === "eslint-disable-line" && comment.loc.start.line === node.loc.start.line) return true;
    if (directive === "eslint-disable" && comment.end < node.start) disabled = true;
    if (directive === "eslint-enable" && comment.end < node.start) disabled = false;
  }
  return disabled;
}

function lintScript(program: EstreeProgram, text: string, filePath: string, inlineConfig: boolean): Message[] {
  const scopes = analyze(program, { ecmaVersion: 2024, sourceType: "module", fallback: "iteration" }).scopes;
  const nodes = linkedNodes(program);
  const comments = scriptComments(text);
  const messages: Message[] = [];
  const report: Report = (ruleId, detail) => {
    const loc = "loc" in detail ? detail.loc.start : detail.node.loc.start;
    messages.push({ ruleId, message: detail.message, line: loc.line, column: loc.column + 1 });
  };
  const getScope = (node: EstreeNode) =>
    [...scopes]
      .reverse()
      .find(
        (scope) =>
          isAstNode(scope.block) && isAstNode(node) && scope.block.start <= node.start && scope.block.end >= node.end,
      ) || scopes[0];
  runRules(nodes, { getAllComments: () => comments, getScope }, report);
  const allowedSocket = filePath === liveChannel;
  for (const restriction of allowedSocket ? restrictions : [...restrictions, ...socketRestrictions]) {
    const selector = esquery.parse(restriction);
    const socket = socketRestrictions.includes(restriction);
    for (const node of nodes) {
      if (esquery.matches(node, selector, ancestry(node)) && (socket || !inlineConfig || !exempt(node, comments)))
        report("no-restricted-syntax", { node, message });
    }
  }
  return messages;
}

export class ClientLint {
  options: { allowInlineConfig?: boolean };
  constructor(options: { allowInlineConfig?: boolean } = {}) {
    this.options = options;
  }
  async isPathIgnored(path: string): Promise<boolean> {
    return (
      isUiAsset(path) ||
      path === "tours/day-shell.generated.js" ||
      /(^|\/)vendor\//.test(path) ||
      /\.d\.[cm]?ts$/.test(path)
    );
  }
  async lintText(source: string, { filePath }: { filePath: string }): Promise<LintResult[]> {
    if (await this.isPathIgnored(filePath)) return [];
    const sources = filePath.endsWith(".html")
      ? [...JSDOM.fragment(source).querySelectorAll("script:not([src])")].map((script) => script.textContent ?? "")
      : [source];
    const messages: Message[] = [];
    let fatalErrorCount = 0;
    for (const text of sources) {
      const parsed = parseScript(text);
      if ("failure" in parsed) {
        messages.push(parsed.failure);
        fatalErrorCount++;
        continue;
      }
      messages.push(...lintScript(parsed.program, text, filePath, this.options.allowInlineConfig !== false));
    }
    return [{ filePath, messages, errorCount: messages.length, warningCount: 0, fatalErrorCount }];
  }
}
