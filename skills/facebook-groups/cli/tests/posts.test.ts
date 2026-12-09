// Group posts in the Apify item's shape, from made-up stories shaped as Facebook's feed sends them (no real data).
import { describe, expect, test } from "bun:test";
import { findStories, story, toPost } from "../src/lib/posts";
import listGroupPosts from "../src/operations/listGroupPosts";

const ufi = (likes: number, comments: number, shares: number) => ({
  story: {
    story_ufi_container: {
      story: {
        feedback_context: {
          feedback_target_with_context: {
            comment_rendering_instance: { comments: { total_count: comments } },
            comet_ufi_summary_and_actions_renderer: {
              feedback: { reaction_count: { count: likes }, share_count: { count: shares }, top_reactions: { edges: [{ reaction_count: 99 }] } },
            },
          },
        },
      },
    },
  },
});

const node = (id: string, time: number, extra: Record<string, unknown> = {}) => ({
  id: `S:${id}`,
  post_id: id,
  creation_time: time,
  permalink_url: `https://www.facebook.com/groups/g/permalink/${id}/`,
  actors: [{ __typename: "User", id: `u${id}`, name: `Person ${id}` }],
  attachments: [],
  comet_sections: { content: { story: { message: { text: `Text ${id}` } } }, feedback: ufi(3, 2, 1) },
  ...extra,
});

describe("findStories", () => {
  test("finds each story once, in a feed's first page and in its streamed lines, and leaves shared ones inside", () => {
    const shared = node("9", 1_700_000_000);
    const docs = [
      { data: { node: { group_feed: { edges: [{ node: node("1", 1_765_000_000, { attached_story: shared }) }] } } } },
      { label: "x$stream$y", path: [], data: { node: node("2", 1_765_000_100) } },
      { label: "x$stream$y", path: [], data: { node: node("1", 1_765_000_000) } },
    ];
    expect(findStories(docs).map((s: any) => s.post_id)).toEqual(["1", "2"]);
  });
});

describe("toPost", () => {
  const group = { url: "https://www.facebook.com/groups/g", inputUrl: "https://www.facebook.com/groups/g/", title: "G" };

  test("maps a story to the fields boligher reads", () => {
    const s = story.parse(
      node("1", 1_765_000_000, {
        attachments: [
          { styles: { attachment: { all_subattachments: { nodes: [{ media: { __typename: "Photo", id: "p1", image: { uri: "https://cdn/p1.jpg" }, url: "https://fb/p1" } }, { media: { __typename: "Video", id: "v1", preferred_thumbnail: { image: { uri: "https://cdn/v1.jpg" } } } }] } } } },
          { styles: { attachment: { web_link: { url: "https://l.facebook.com/l.php?u=x" } } } },
        ],
      }),
    );
    expect(toPost(s, group)).toEqual({
      legacyId: "1",
      id: "S:1",
      url: "https://www.facebook.com/groups/g/permalink/1/",
      facebookUrl: "https://www.facebook.com/groups/g",
      inputUrl: "https://www.facebook.com/groups/g/",
      groupTitle: "G",
      time: new Date(1_765_000_000_000).toISOString(),
      text: "Text 1",
      user: { id: "u1", name: "Person 1" },
      attachments: [
        { __typename: "Photo", id: "p1", url: "https://fb/p1", image: { uri: "https://cdn/p1.jpg" } },
        { __typename: "Video", id: "v1", url: null, thumbnailImage: { uri: "https://cdn/v1.jpg" } },
      ],
      sharedPost: null,
      link: "https://l.facebook.com/l.php?u=x",
      likesCount: 3,
      commentsCount: 2,
      sharesCount: 1,
    });
  });

  test("a reshare carries the shared post's text, time, link, author and photos", () => {
    const shared = { comet_sections: { content: { story: { message: { text: "Original" }, wwwURL: "https://fb/orig", actors: [{ id: "u9", name: "Nine" }] } }, timestamp: { story: { creation_time: 1_700_000_000 } } }, attachments: [{ media: { __typename: "Photo", id: "p9", photo_image: { uri: "https://cdn/p9.jpg" } } }] };
    const s = story.parse(node("1", 1_765_000_000, { attached_story: shared, comet_sections: { content: { story: { message: null } }, feedback: null } }));
    const p = toPost(s, group);
    expect(p.text).toBeNull();
    expect(p.sharedPost).toEqual({ text: "Original", time: new Date(1_700_000_000_000).toISOString(), url: "https://fb/orig", user: { id: "u9", name: "Nine" }, attachments: [{ __typename: "Photo", id: "p9", url: null, image: { uri: "https://cdn/p9.jpg" } }] });
    expect([p.likesCount, p.commentsCount, p.sharesCount]).toEqual([null, null, null]);
  });
});

describe("listGroupPosts' Contract", () => {
  const read = (answers: unknown[], title = "G | Facebook") => listGroupPosts.response.safeParse({ html: { title, scripts: [] }, answers });

  test("a group's name and its stories", () => {
    const r = read([{ data: { node: node("1", 1_765_000_000) } }]);
    expect(r.success && r.data.title).toBe("G");
    expect(r.success && r.data.stories.length).toBe(1);
  });

  test("a public group with no story at all is Drift; a group that is not public is not", () => {
    expect(read([]).success).toBe(false);
    const hidden = read([], "Facebook");
    expect(hidden.success && hidden.data).toEqual({ title: null, stories: [] });
  });

  test("a story that lost a field it is read from is Drift at that field", () => {
    const r = read([{ data: { node: { ...node("1", 1_765_000_000), actors: [] } } }]);
    expect(r.success).toBe(false);
    expect(!r.success && r.error.issues[0]!.path.slice(0, 3)).toEqual(["stories", 0, "actors"]);
  });

  test("three stories and not one with text is Drift", () => {
    const bare = (id: string) => node(id, 1_765_000_000, { comet_sections: { content: { story: { message: null } }, feedback: null } });
    expect(read([bare("1"), bare("2"), bare("3")]).success).toBe(false);
  });
});

describe("listGroupPosts' page read", () => {
  test("blocks photos and a video post's segments, not Facebook's scripts", async () => {
    const op = (await import("../src/operations/listGroupPosts")).default;
    const { blocks } = await import("../src/runtime/page-read");
    const r = (type: string, url: string) => ({ resourceType: () => type, url: () => url });
    expect(blocks(op.page!, r("fetch", "https://video.fcph1-1.fna.fbcdn.net/o1/v/t2/f2/m366/abc.mp4"))).toBe(true);
    expect(blocks(op.page!, r("xhr", "https://scontent.fcph1-1.fna.fbcdn.net/v/t39/photo.jpg"))).toBe(true);
    expect(blocks(op.page!, r("script", "https://static.xx.fbcdn.net/rsrc.php/v4/yK/r/app.js"))).toBe(false);
  });
});
