// post list's reachedSince: whether a reading went back to --since, from made-up stories (no real data).
import { expect, test } from "bun:test";
import postList from "../src/commands/post-list";

const node = (id: string, time: number) => ({
  post_id: id,
  creation_time: time,
  permalink_url: `https://www.facebook.com/groups/g/permalink/${id}/`,
  actors: [{ id: `u${id}`, name: `Person ${id}` }],
  attachments: [],
  comet_sections: { content: { story: { message: { text: `Text ${id}` } } } },
});
const run = (args: Record<string, unknown>, times: number[]) =>
  postList.run({ group: "g", ...args } as never, { call: async () => ({ title: "G", stories: times.map((t, i) => node(String(i + 1), t)) }) } as never) as Promise<{
    posts: { time: string }[];
    reachedSince: boolean | null;
  }>;
const iso = (s: number) => new Date(s * 1000).toISOString();

test("reachedSince is true when the reading saw a post at or before --since, and only newer posts are returned", async () => {
  const out = await run({ since: iso(1000) }, [1300, 1200, 1000, 900]);
  expect(out.posts.map((p) => p.time)).toEqual([iso(1300), iso(1200)]);
  expect(out.reachedSince).toBe(true);
});

test("a quiet group: no post after --since, but the reading reached it", async () => {
  const out = await run({ since: iso(1000) }, [900, 800]);
  expect(out.posts).toEqual([]);
  expect(out.reachedSince).toBe(true);
});

test("reachedSince is false when every post read is newer than --since, or --limit cut posts off", async () => {
  expect((await run({ since: iso(1000) }, [1300, 1200])).reachedSince).toBe(false);
  const capped = await run({ since: iso(1000), limit: 2 }, [1300, 1200, 1100, 900]);
  expect(capped.posts.length).toBe(2);
  expect(capped.reachedSince).toBe(false);
});

test("an old post out of feed order (a pinned post first) does not make a short reading look whole", async () => {
  const out = await run({ since: iso(1000) }, [500, 1300, 1200]);
  expect(out.posts.map((p) => p.time)).toEqual([iso(1300), iso(1200)]);
  expect(out.reachedSince).toBe(false);
});

test("reachedSince is null without --since", async () => {
  expect((await run({}, [1300])).reachedSince).toBeNull();
});
