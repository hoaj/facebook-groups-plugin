// From captures/post-list/ (GET /groups/:group/ signed out, and its POST /api/graphql/ feed calls). The group's page carries
// its newest posts in two places: inline JSON in its scripts (the first few, when the server preloads them) and the
// answers of the feed's own GraphQL calls (CometGroupDiscussionRootSuccessQuery, then GroupsCometFeedRegularStoriesPaginationQuery
// as the visitor scrolls), sent as persisted queries with per-page tokens. So this is a page read: the page is opened
// in Chrome, signed out, its sign-in dialog closed and the feed scrolled until Facebook shows its "See more on Facebook"
// wall (9–13 posts, measured 2026-12-06). Past the wall the page asks for no more, but the feed's pagination query
// still answers signed out: the steps send it again from the same page with the last end_cursor (lib/paging.ts) until
// `limit` posts, a post older than `since`, or no next page. The stories are found in all of it.
import { z } from "zod";
import { defineOperation } from "../runtime/operation";
import { findStories, story } from "../lib/posts";
import { DEFAULT_LIMIT, nextCursor, PAGINATION, REPLAY_HEADERS, storiesIn, wantsMore, withCursor } from "../lib/paging";
import { jsonDocuments } from "../runtime/page-read";

/** The feed's own calls: Facebook names each persisted query in this header. */
const FEED = /^(CometGroupDiscussionRootSuccessQuery|GroupsCometFeedRegularStoriesPaginationQuery)$/;
/** Buttons a signed-out visitor closes, in English and Danish (Chrome takes the computer's language). */
const DISMISS = ["Decline optional cookies", "Afvis valgfrie cookies", "Close", "Luk"];

export default defineOperation({
  name: "GET /groups/:group/",
  effect: "read",
  rest: { method: "GET", path: "/groups/:group/", query: () => ({ sorting_setting: "CHRONOLOGICAL" }) },
  page: {
    collect: { url: "/api/graphql/", header: { name: "x-fb-friendly-name", value: FEED } },
    html: { title: "title", scripts: { css: 'script[type="application/json"]', all: true } },
    // The photos' addresses are in the feed's JSON; loading them (also by script, from the scontent CDN) would only
    // cost proxy traffic, as would a video post's segments, which the player fetches from the video CDN (about 100 KB).
    // Facebook's scripts and styles (80% of a reading, measured 2026-12-06) come from the cache.
    block: ["image", "media", "font", /^https:\/\/scontent[^/]*\.fbcdn\.net\//, /^https:\/\/video[^/]*\.fbcdn\.net\//],
    cache: true,
    steps: async (page, collected, variables) => {
      const { limit = DEFAULT_LIMIT, since } = (variables ?? {}) as { limit?: number; since?: number };
      // The feed's own pagination request and its answers, kept to send it again past the wall.
      let template: { body: string; headers: Record<string, string> } | undefined;
      const texts: Promise<string>[] = [];
      page.on("response", (r) => {
        const h = r.request().headers();
        if (h["x-fb-friendly-name"] !== PAGINATION) return;
        const body = r.request().postData();
        if (body) template = { body, headers: Object.fromEntries(REPLAY_HEADERS.flatMap((k) => (h[k] ? [[k, h[k]!]] : []))) };
        texts.push(r.text().catch(() => ""));
      });
      // Scroll until no new feed answer came three times in a row (the wall stops the feed), but at least six rounds:
      // from the cache the page is ready before its feed is.
      let last = -1;
      let still = 0;
      for (let i = 0; i < 12 && (i < 6 || still < 3); i++) {
        for (const name of DISMISS) {
          const button = page.getByRole("button", { name, exact: true });
          if (await button.count()) await button.first().click({ timeout: 2000 }).catch(() => {});
        }
        await page.mouse.move(640, 400);
        await page.mouse.wheel(0, 3000);
        await page.waitForTimeout(2500);
        const n = collected();
        still = n === last ? still + 1 : 0;
        last = n;
      }
      // Past the wall: the next page, again and again, from the last answer's cursor. Each answer is collected like the
      // page's own, so the Contract reads it the same way.
      // The posts read so far, and the time of the last one in feed order: the oldest the feed has reached (a pinned
      // old post earlier in an answer does not count).
      const seen = new Map<string, number>();
      let reached: number | undefined;
      const add = (docs: unknown[]) => {
        const found = storiesIn(docs);
        found.forEach((s) => seen.set(s.id, s.time));
        reached = found.at(-1)?.time ?? reached;
      };
      const read = await Promise.all(texts);
      read.forEach((t) => add(jsonDocuments(t) ?? []));
      let cursor = nextCursor(jsonDocuments(read.at(-1) ?? "") ?? []);
      for (let calls = 0; template && cursor; calls++) {
        if (!wantsMore({ count: seen.size, oldest: reached, calls }, { limit, since })) break;
        const body = withCursor(template.body, cursor);
        if (!body) break;
        const text = await page.evaluate(
          async ({ body, headers }) => {
            const r = await fetch("/api/graphql/", { method: "POST", body, headers, credentials: "include" });
            return r.ok ? r.text() : "";
          },
          { body, headers: template.headers },
        );
        const docs = jsonDocuments(text) ?? [];
        const before = seen.size;
        add(docs);
        if (seen.size === before) break; // no new post: the feed has ended, or Facebook stopped answering
        cursor = nextCursor(docs);
      }
    },
  },
  variables: z.object({
    group: z.string().regex(/^[A-Za-z0-9._-]+$/),
    /** Read past the sign-in wall until a post older than this (milliseconds since 1970). */
    since: z.number().optional(),
    /** Read past the sign-in wall until about this many posts. */
    limit: z.number().int().positive().optional(),
  }),
  needs: { group: { value: "kollektiverikobenhavn" } },
  response: z
    .object({
      html: z.object({ title: z.string().nullable(), scripts: z.array(z.string()) }),
      answers: z.array(z.unknown()),
    })
    .transform((v, ctx) => {
      // The group's name as served ("Kollektiver i København | Facebook"); only "Facebook" when the group is not public.
      const title = v.html.title?.replace(/\s*\|\s*Facebook$/, "").trim() ?? "";
      const scripts = v.html.scripts.flatMap((s) => {
        try {
          return [JSON.parse(s) as unknown];
        } catch {
          return [];
        }
      });
      const found = findStories([...scripts, ...v.answers]);
      const stories: z.output<typeof story>[] = [];
      for (const [i, s] of found.entries()) {
        const parsed = story.safeParse(s);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, path: ["stories", i, ...issue.path] } as never);
          return z.NEVER;
        }
        stories.push(parsed.data);
      }
      // A public group always has posts: none at all means the page no longer carries them where they are looked for.
      if (title && title !== "Facebook" && stories.length === 0) {
        ctx.addIssue({ code: "custom", path: ["stories"], message: "the group's page carries no posts" });
        return z.NEVER;
      }
      // Some posts are photos alone, but a feed where not one post has text has lost its text.
      if (stories.length >= 3 && stories.every((s) => !s.comet_sections.content.story.message?.text)) {
        ctx.addIssue({ code: "custom", path: ["stories", "comet_sections", "content", "story", "message"], message: "no post has text" });
        return z.NEVER;
      }
      return { title: title && title !== "Facebook" ? title : null, stories };
    }),
});
