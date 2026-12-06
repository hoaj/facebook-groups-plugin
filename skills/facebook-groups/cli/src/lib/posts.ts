// Group posts from the JSON Facebook's group page carries in its scripts and gets from its feed calls, in the shape of
// the Apify "facebook-groups-scraper" item (hoaj/boligher reads that shape: legacyId, time, text, user, attachments,
// sharedPost, counts, link). Never logs values.
import { z } from "zod";

/** A story as the feed holds it: the fields the post is read from. The rest is read loosely below. */
export const story = z.object({
  id: z.string().nullish(),
  post_id: z.string().min(1),
  creation_time: z.number().positive(),
  permalink_url: z.string().min(1),
  actors: z.array(z.object({ id: z.string().min(1), name: z.string() })).min(1),
  attachments: z.array(z.unknown()).nullish(),
  attached_story: z.unknown().nullish(),
  comet_sections: z.object({
    content: z.object({ story: z.object({ message: z.object({ text: z.string() }).nullish() }) }),
    feedback: z.unknown().nullish(),
  }),
});
export type Story = z.output<typeof story>;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A story node: an object with a post id, a creation time and a permalink. Nested stories (a shared post) are left inside it. */
export const looksLikeStory = (v: Obj) => typeof v.post_id === "string" && typeof v.creation_time === "number" && typeof v.permalink_url === "string";

/** Every story node in `values`, the first of each post id, in the order found. */
export function findStories(values: unknown[]): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  const walk = (x: unknown, depth: number): void => {
    if (depth > 60 || !x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
    const v = x as Obj;
    if (looksLikeStory(v)) {
      if (!seen.has(v.post_id as string)) out.push(v);
      seen.add(v.post_id as string);
      return;
    }
    for (const y of Object.values(v)) walk(y, depth + 1);
  };
  values.forEach((v) => walk(v, 0));
  return out;
}

/** The value at `path` under `v`, or undefined. */
function at(v: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), v);
}

/** The first object under `v` (itself included) that `test` accepts, breadth-first so the nearest wins. */
function first(v: unknown, test: (o: Obj) => boolean, limit = 4000): Obj | undefined {
  const queue: unknown[] = [v];
  for (let i = 0; i < queue.length && i < limit; i++) {
    const x = queue[i];
    if (Array.isArray(x)) queue.push(...x);
    else if (isObj(x)) {
      if (test(x)) return x;
      queue.push(...Object.values(x));
    }
  }
  return undefined;
}

const uri = (v: unknown): string | undefined => (typeof at(v, "uri") === "string" ? (at(v, "uri") as string) : undefined);
const count = (v: unknown): number | null => (typeof v === "number" ? v : typeof at(v, "count") === "number" ? (at(v, "count") as number) : null);

/** A photo or video in an attachment, as the Apify item has it: `image.uri` for a photo, `thumbnailImage.uri` for a video. */
export type Media = { __typename: string; id: string | null; url: string | null; image?: { uri: string }; thumbnailImage?: { uri: string } };

/** Every photo and video under `attachments`, once each, with the best image Facebook gave. */
export function mediaOf(attachments: unknown): Media[] {
  const out: Media[] = [];
  const seen = new Set<string>();
  const walk = (x: unknown, depth: number): void => {
    if (depth > 30 || !x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
    const v = x as Obj;
    const type = typeof v.__typename === "string" ? (v.__typename as string) : "";
    const image = uri(v.image) ?? uri(v.photo_image) ?? uri(v.viewer_image) ?? uri(at(v, "preferred_thumbnail", "image"));
    if ((type === "Photo" || type === "Video") && image) {
      const id = typeof v.id === "string" ? v.id : null;
      const key = id ?? image;
      if (!seen.has(key)) {
        seen.add(key);
        const url = typeof v.url === "string" ? v.url : null;
        out.push(type === "Video" ? { __typename: type, id, url, thumbnailImage: { uri: image } } : { __typename: type, id, url, image: { uri: image } });
      }
      return;
    }
    for (const y of Object.values(v)) walk(y, depth + 1);
  };
  walk(attachments, 0);
  return out;
}

/** The first link off Facebook an attachment carries (a link preview), as Facebook gives it. */
export function linkOf(attachments: unknown): string | null {
  const found = first(attachments, (o) => typeof at(o, "web_link", "url") === "string" || typeof o.external_url === "string");
  if (!found) return null;
  return (at(found, "web_link", "url") as string | undefined) ?? (found.external_url as string);
}

/** What the reshared post shows: its text, time, link, author and photos. Null when the post shares nothing. */
export function sharedPostOf(attached: unknown) {
  if (!isObj(attached)) return null;
  const message = first(attached, (o) => typeof at(o, "message", "text") === "string");
  const time = first(attached, (o) => typeof o.creation_time === "number");
  const link = first(attached, (o) => typeof o.permalink_url === "string" || typeof o.wwwURL === "string");
  const actor = first(attached, (o) => Array.isArray(o.actors) && isObj(o.actors[0]) && typeof (o.actors[0] as Obj).id === "string");
  const a = actor ? ((actor.actors as Obj[])[0] as Obj) : undefined;
  return {
    text: message ? (at(message, "message", "text") as string) : null,
    time: time ? new Date((time.creation_time as number) * 1000).toISOString() : null,
    url: link ? ((link.permalink_url as string | undefined) ?? (link.wwwURL as string)) : null,
    user: a ? { id: a.id as string, name: typeof a.name === "string" ? a.name : null } : null,
    attachments: mediaOf(at(attached, "attachments") ?? attached),
  };
}

/** The feedback a story's footer shows: reactions, comments and shares, each the nearest count Facebook gave. */
function feedbackOf(s: Story) {
  const fb = s.comet_sections.feedback;
  const nearest = (test: (o: Obj) => number | null) => {
    const o = first(fb, (x) => test(x) !== null);
    return o ? test(o) : null;
  };
  return {
    likesCount: nearest((o) => (isObj(o.reaction_count) ? count(o.reaction_count) : null)),
    commentsCount: nearest((o) => count(at(o, "comment_rendering_instance", "comments", "total_count"))),
    sharesCount: nearest((o) => (isObj(o.share_count) ? count(o.share_count) : null)),
  };
}

/** One post in the Apify item's shape. `group` is the group's address; `inputUrl` what the caller asked for. */
export function toPost(s: Story, group: { url: string; inputUrl: string; title: string | null }) {
  return {
    legacyId: s.post_id,
    id: s.id ?? null,
    url: s.permalink_url,
    facebookUrl: group.url,
    inputUrl: group.inputUrl,
    groupTitle: group.title,
    time: new Date(s.creation_time * 1000).toISOString(),
    text: s.comet_sections.content.story.message?.text ?? null,
    user: { id: s.actors[0]!.id, name: s.actors[0]!.name },
    attachments: mediaOf(s.attachments),
    sharedPost: sharedPostOf(s.attached_story),
    link: linkOf(s.attachments) ?? linkOf(s.attached_story),
    ...feedbackOf(s),
  };
}
export type Post = ReturnType<typeof toPost>;
