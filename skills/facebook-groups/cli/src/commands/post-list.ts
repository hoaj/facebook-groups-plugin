import { z } from "zod";
import { defineCommand, inputFailure } from "../runtime/command";
import listGroupPosts from "../operations/listGroupPosts";
import { toPost } from "../lib/posts";
import { DEFAULT_LIMIT } from "../lib/paging";

/** A group as its address names it: `1882881398604112` or `kollektiverikobenhavn`, from a link or as it is. */
function groupName(input: string): string | undefined {
  const m = input.trim().match(/^(?:https?:\/\/(?:www\.|m\.|web\.)?facebook\.com)?\/?(?:groups\/)?([A-Za-z0-9._-]+)\/?(?:[?#].*)?$/i);
  return m?.[1];
}

const media = z.object({
  __typename: z.string().min(1),
  id: z.string().nullable(),
  url: z.string().nullable(),
  image: z.object({ uri: z.string().min(1) }).optional(),
  thumbnailImage: z.object({ uri: z.string().min(1) }).optional(),
});

const post = z.object({
  legacyId: z.string().min(1),
  id: z.string().nullable(),
  url: z.string().min(1),
  facebookUrl: z.string().min(1),
  inputUrl: z.string().min(1),
  groupTitle: z.string().nullable(),
  time: z.string().min(1),
  text: z.string().nullable(),
  user: z.object({ id: z.string().min(1), name: z.string() }),
  attachments: z.array(media),
  sharedPost: z
    .object({
      text: z.string().nullable(),
      time: z.string().nullable(),
      url: z.string().nullable(),
      user: z.object({ id: z.string().min(1), name: z.string().nullable() }).nullable(),
      attachments: z.array(media),
    })
    .nullable(),
  link: z.string().nullable(),
  likesCount: z.number().nullable(),
  commentsCount: z.number().nullable(),
  sharesCount: z.number().nullable(),
});

export default defineCommand({
  name: "post list",
  summary:
    "The newest posts of a public Facebook group, read signed out, newest first (up to --limit, default 30: the 9–13 Facebook shows before its sign-in wall, then the feed's own next pages past it, until --since), in the Apify facebook-groups-scraper item's shape: legacyId, url, time, text, author, photos, the shared post, link and counts; reachedSince says whether the reading went back to --since",
  args: z.object({
    group: z.string().min(1).describe("the group: its link (https://www.facebook.com/groups/kollektiverikobenhavn), its name in the address, or its number"),
    since: z.string().optional().describe("only posts written after this time, ISO 8601 (2026-12-06T10:00:00Z); the reading stops paging once it reaches it"),
    limit: z.number().int().min(1).max(100).optional().describe("at most this many posts (default 30); each 3–7 past the first dozen cost one more call"),
  }),
  uses: [listGroupPosts],
  output: z.object({ group: z.object({ url: z.string().min(1), title: z.string().nullable() }), posts: z.array(post), reachedSince: z.boolean().nullable() }),
  run: async ({ group, since, limit }, { call }) => {
    const name = groupName(group);
    if (!name) inputFailure("--group is no Facebook group: give its link, or its name or number in the address.");
    const after = since === undefined ? undefined : Date.parse(since);
    if (after !== undefined && Number.isNaN(after)) inputFailure("--since is no time: give it as ISO 8601, 2026-12-06T10:00:00Z.");
    const read = await call(listGroupPosts, { group: name!, since: after, limit: limit ?? DEFAULT_LIMIT });
    if (read.title === null && read.stories.length === 0) inputFailure(`No public Facebook group at ${name}: check the link, and that the group is public.`);
    const url = `https://www.facebook.com/groups/${name}`;
    const inputUrl = /^https?:\/\//i.test(group.trim()) ? group.trim() : url;
    const cap = limit ?? DEFAULT_LIMIT;
    const newer = read.stories
      .map((s) => toPost(s, { url, inputUrl, title: read.title }))
      .filter((p) => after === undefined || Date.parse(p.time) > after)
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    // Whether every post after --since is here: the feed is read newest first, so its last story is the oldest the
    // reading reached; at or before --since, nothing newer is missing (unless --limit cut it off). Not any old story:
    // a pinned post can sit before the feed. A caller that keeps a watermark tells a quiet group (nothing new,
    // reached) from a reading that fell short.
    const last = read.stories.at(-1);
    const reachedSince = after === undefined ? null : last !== undefined && last.creation_time * 1000 <= after && newer.length <= cap;
    return { group: { url, title: read.title }, posts: newer.slice(0, cap), reachedSince };
  },
});
