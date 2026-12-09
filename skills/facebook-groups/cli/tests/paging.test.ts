// Reading past the sign-in wall: the cursor, the next request and when to stop, from made-up feed answers (no real data).
import { describe, expect, test } from "bun:test";
import { MAX_CALLS, nextCursor, storiesIn, wantsMore, withCursor } from "../src/lib/paging";

const story = (id: string, time: number) => ({ post_id: id, creation_time: time, permalink_url: `https://www.facebook.com/groups/g/permalink/${id}/` });
const answer = (stories: object[], page_info: object) => [{ data: { node: { group_feed: { edges: stories.map((node) => ({ node })), page_info } } } }];

describe("nextCursor", () => {
  test("the last page_info's cursor when it has a next page", () => {
    expect(nextCursor(answer([], { end_cursor: "c1", has_next_page: true }))).toBe("c1");
    expect(nextCursor([...answer([], { end_cursor: "c1", has_next_page: true }), ...answer([], { end_cursor: "c2", has_next_page: true })])).toBe("c2");
  });

  test("a later page_info with no next page (a nested list's) does not hide the feed's cursor", () => {
    expect(nextCursor([...answer([], { end_cursor: "c1", has_next_page: true }), { comments: { page_info: { end_cursor: "k", has_next_page: false } } }])).toBe("c1");
  });

  test("none when the feed has ended or carries no page_info", () => {
    expect(nextCursor(answer([], { end_cursor: "c1", has_next_page: false }))).toBeUndefined();
    expect(nextCursor([{ data: {} }])).toBeUndefined();
    expect(nextCursor([])).toBeUndefined();
  });
});

test("storiesIn names each post once, with its creation time", () => {
  expect(storiesIn(answer([story("1", 100), story("2", 90), story("1", 100)], {}))).toEqual([
    { id: "1", time: 100 },
    { id: "2", time: 90 },
  ]);
});

describe("withCursor", () => {
  test("asks for the page after the cursor and keeps every other field", () => {
    const body = new URLSearchParams({ doc_id: "9", lsd: "t", variables: JSON.stringify({ id: "g", count: 3, cursor: "old" }) }).toString();
    const next = new URLSearchParams(withCursor(body, "new")!);
    expect(next.get("doc_id")).toBe("9");
    expect(next.get("lsd")).toBe("t");
    expect(JSON.parse(next.get("variables")!)).toEqual({ id: "g", count: 3, cursor: "new" });
  });

  test("a body without variables, or with variables that are no JSON object, is not sent again", () => {
    expect(withCursor("doc_id=9", "c")).toBeUndefined();
    expect(withCursor("variables=nope", "c")).toBeUndefined();
    expect(withCursor("variables=%5B1%5D", "c")).toBeUndefined();
  });
});

describe("wantsMore", () => {
  test("until --limit posts", () => {
    expect(wantsMore({ count: 12, oldest: 100, calls: 0 }, { limit: 30 })).toBe(true);
    expect(wantsMore({ count: 30, oldest: 100, calls: 4 }, { limit: 30 })).toBe(false);
  });

  test("until a post older than --since (seconds against milliseconds)", () => {
    expect(wantsMore({ count: 12, oldest: 1000, calls: 0 }, { limit: 30, since: 999_000 })).toBe(true);
    expect(wantsMore({ count: 12, oldest: 999, calls: 0 }, { limit: 30, since: 999_000 })).toBe(false);
  });

  test("never past MAX_CALLS", () => {
    expect(wantsMore({ count: 1, oldest: undefined, calls: MAX_CALLS }, { limit: 100 })).toBe(false);
  });
});
