// Reading past Facebook's sign-in wall. A signed-out visitor's feed stops after 9–13 posts, when the page shows its
// "See more on Facebook" wall and stops asking for more. The feed's own pagination query still answers, signed out:
// sent again from the same page with the last answer's end_cursor, it returns the next 3–7 posts (measured on
// 2026-12-09: 11 posts became 32 with five more calls). These helpers decide what to send and when to stop; the
// Operation's steps send it. Never logs values.
import { findStories } from "./posts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The feed's pagination query, as Facebook names it in the x-fb-friendly-name header. */
export const PAGINATION = "GroupsCometFeedRegularStoriesPaginationQuery";

/** How many posts a reading aims for when the caller names no --limit. */
export const DEFAULT_LIMIT = 30;

/** At most this many calls past the wall in one reading, whatever --limit and --since ask (about 100 posts). */
export const MAX_CALLS = 20;

/** The headers the page's own pagination request carried that the replay needs; the browser adds the rest. */
export const REPLAY_HEADERS = ["content-type", "x-fb-friendly-name", "x-fb-lsd", "x-asbd-id"];

/** The cursor of the next page in a feed answer's documents: the last page_info that has a next page, else undefined. */
export function nextCursor(docs: unknown[]): string | undefined {
  let cursor: string | undefined;
  let more = false;
  const walk = (x: unknown, depth: number): void => {
    if (depth > 60 || !x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
    const v = x as Obj;
    if (typeof v.end_cursor === "string" && "has_next_page" in v) {
      cursor = v.end_cursor;
      more = v.has_next_page === true;
    }
    for (const y of Object.values(v)) walk(y, depth + 1);
  };
  docs.forEach((d) => walk(d, 0));
  return more && cursor ? cursor : undefined;
}

/** The post ids and creation times (seconds) of the stories in a feed answer's documents. */
export function storiesIn(docs: unknown[]): { id: string; time: number }[] {
  return findStories(docs).map((s) => ({ id: (s as Obj).post_id as string, time: (s as Obj).creation_time as number }));
}

/** The pagination request's form body again, asking for the page after `cursor`. Undefined when it has no variables. */
export function withCursor(body: string, cursor: string): string | undefined {
  const form = new URLSearchParams(body);
  const raw = form.get("variables");
  if (raw === null) return undefined;
  let vars: unknown;
  try {
    vars = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObj(vars)) return undefined;
  form.set("variables", JSON.stringify({ ...vars, cursor }));
  return form.toString();
}

/**
 * Whether to ask for one more page: posts are still wanted (fewer than `limit`), the oldest read is not older than
 * `since` (milliseconds), and the reading has calls left.
 */
export function wantsMore(read: { count: number; oldest: number | undefined; calls: number }, want: { limit: number; since?: number }): boolean {
  if (read.calls >= MAX_CALLS || read.count >= want.limit) return false;
  return want.since === undefined || read.oldest === undefined || read.oldest * 1000 > want.since;
}
