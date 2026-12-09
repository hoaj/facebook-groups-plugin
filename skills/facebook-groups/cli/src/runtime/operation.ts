// The Contract every src/operations/<name>.ts exports (SPEC §6).
import type { z } from "zod";
import type { Page } from "playwright-core";
import type { HtmlContract, HtmlFields } from "./html";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type QueryValue = string | number | boolean;

/**
 * Where `check` gets a variable: a chain-root id from the session (`key` "account" means the
 * selected --account), an earlier Operation's parsed result, or a constant (`{ value: 25 }`: what a
 * command passes for a fixed parameter such as a page size or a sort order). A required variable
 * without an entry can never be checked: `check` skips the Operation and lists it in `warnings`.
 */
export type Need =
  | { from: "session"; key: string }
  | { from: string; pick(result: any): unknown }
  | { value: unknown };

export type Operation<V extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = {
  /** GraphQL operationName, or "METHOD /path/:param" for REST. */
  name: string;
  /** Declared, never inferred from the method. */
  effect: "read" | "write";
  /** Trimmed GraphQL query: only the fields the CLI reads. POSTed to origin + site.graphqlPath. */
  graphql?: string;
  /**
   * REST request. `:name` segments in `path` are filled from variables. `body` builds the request
   * body from variables, sent as JSON, or form-urlencoded when `bodyType` is "form" (a flat object
   * of strings, numbers, booleans or arrays of them). For `check --writes`, the intercepted request's
   * path params, query and body fields (JSON or form, by its content-type) are merged into one object
   * and checked against `variables`; a body that is no object is the variable `body`. So a Contract
   * keeps each body field a top-level variable: `body: (v) => ({ name: v.name })`.
   */
  rest?: {
    method: Method;
    path: string;
    body?(vars: z.output<V>): unknown;
    /** How `body` is encoded: "json" (the default) or "form" (application/x-www-form-urlencoded). */
    bodyType?: "json" | "form";
    /** Query parameters: an array repeats its key (`categories[]=a&categories[]=b`), undefined and null are left out. */
    query?(vars: z.output<V>): Record<string, QueryValue | QueryValue[] | null | undefined>;
  };
  /**
   * The answer is HTML (a server-rendered page, a fragment), or HTML inside JSON (`from`): the values
   * are picked with CSS selectors (runtime/html.ts) and the picked object is what `response` parses.
   * Without `from` the request asks for HTML (`accept: text/html`).
   */
  html?: HtmlContract;
  /**
   * A page read: the request `rest` builds (a GET) is opened in Chrome as a visitor would see it, `steps` drive the
   * page, and the answers the page's own scripts got are what `response` parses (runtime/page-read.ts). For data
   * that only the page's own calls carry, sent with tokens or ids the CLI cannot make (a signed or persisted query).
   */
  page?: PageContract;
  /** Validated before any call; a failure is `input` and nothing is sent. */
  variables: V;
  /** Only the fields the CLI reads; a parse failure is Drift. */
  response: R;
  needs?: Record<string, Need>;
  /** Writes only: drives the UI (relative URLs resolve against the site origin) up to the request, which `check --writes` intercepts and aborts. */
  trigger?(page: Page): Promise<void>;
};

/**
 * What a page read keeps. `response` gets `{ html, answers }`: `html` what `html` picks from the page itself (null
 * without it), `answers` every JSON document in the collected answers, in the order they came (an answer of several
 * JSON lines, a streamed GraphQL result, gives one document per line).
 */
export type PageContract = {
  /**
   * The page's own requests whose answers are kept: a part or RegExp of their URL, and a request header that must
   * match too (Meta names its persisted queries in `x-fb-friendly-name`). The page may send these and GETs; every
   * other request it sends that is no GET is aborted, so the page cannot write.
   */
  collect: { url: string | RegExp; header?: { name: string; value: string | RegExp } };
  /** Picks from the page itself (inline JSON in its scripts), as an HTML Operation's html.fields. */
  html?: HtmlFields;
  /**
   * Requests the page never loads: a Playwright resource type ("image", "media", "font", "stylesheet"), or a RegExp
   * of the URL (a photo CDN the page fetches by script). What a read does not need costs traffic, which a proxy bills
   * by the gigabyte; a URL the answers name still reaches the Contract.
   */
  block?: ("image" | "media" | "font" | "stylesheet" | RegExp)[];
  /**
   * Keep Chrome's disk cache between runs (in the state dir, page-cache/), so the site's scripts and styles load once,
   * not on every read. Each run still starts from a fresh profile: no cookie or storage carries over.
   */
  cache?: boolean;
  /**
   * Drives the loaded page as a visitor would (close a dialog, scroll). `collected()` counts the answers kept so far;
   * `variables` are the Operation's, as the call validated them (how far to read, say).
   */
  steps?(page: Page, collected: () => number, variables?: unknown): Promise<void>;
};

export const defineOperation =<V extends z.ZodType, R extends z.ZodType>(op: Operation<V, R>): Operation<V, R> => op;
