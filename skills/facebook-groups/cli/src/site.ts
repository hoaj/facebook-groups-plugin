// Public Facebook groups, read signed out: the group's page in Chrome, as a signed-out visitor sees it, and the posts its
// own feed calls got (a page read, runtime/page-read.ts). Never store personal data.
import { defineSite, type Auth } from "./runtime/site";

const WRITES = "Posting, reacting, commenting, joining a group or changing anything on Facebook: the skill only reads public groups signed out";

export default defineSite({
  plugin: "facebook-groups",
  skill: "facebook-groups",
  repo: "hoaj/facebook-groups-plugin",
  version: "0.2.0",
  generatedWith: "0.35.1",
  origin: "https://www.facebook.com",
  auth: "none" as Auth,
  needsChrome: true,
  // Whether the plugin repo's daily drift check (.github/workflows/drift-check.yml) runs this skill's read-only `check`. add-skill
  // asks; false keeps the skill out of it (a site that must not see traffic from CI, a short-lived sign-in).
  dailyCheck: true,
  // The posts come from Facebook's own feed calls, which the page sends with tokens and persisted-query ids the CLI
  // cannot make: Operations are page reads, which open the page in Chrome. regen sets needsChrome from transport.
  transport: "browser",
  // Facebook sends a signed-out address that has asked much lately to its sign-in page (measured 2026-12-06 in
  // hoaj/cph-activities: a 302 to /login/?next=…). Paths only: the "See more on Facebook" dialog every signed-out
  // group page shows holds a sign-in form too, so a selector would call every reading walled.
  signInWall: { paths: ["/login", "/login.php"] },
  // Non-GET requests the pages send that change no data (token refresh, post-login), so
  // check --writes lets them through; every other non-GET is aborted while a trigger runs.
  readOnlyRequests: [],
  // Requests this CLI never sends, whatever a command or --confirm says: what the maintainer decided
  // it must never do (place an order, pay, delete the account). { method?, path, why } or
  // { graphql, why }; see the generator's reference/contracts.md.
  // A page read also aborts every request its page sends that is no GET and not collected, so Facebook's own GraphQL
  // mutations never leave; these hold for every request the CLI or its Chrome sends.
  never: [
    { method: "PUT", path: "/*", why: WRITES },
    { method: "PATCH", path: "/*", why: WRITES },
    { method: "DELETE", path: "/*", why: WRITES },
    { method: "POST", path: "/ajax/*", why: WRITES },
  ],
  accounts: async () => [],
});
