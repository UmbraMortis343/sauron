// Shared state. Modules import these objects and change their fields;
// the objects themselves are never reassigned.

export const KIND = { important: "Important", lookup: "Look up", thought: "Thought", discuss: "Discuss" };

// Who wrote something, for team libraries ("by" is your account id; "me" in older records).
export const byMe = () => ({ by: S.me.id, ...(S.me.name ? { byName: S.me.name } : {}) });
export const isMine = (d) => !d || !d.by || d.by === "me" || d.by === S.me.id;
export const whoWrote = (d) => (isMine(d) ? null : d.byName || "A teammate");

// Where teammates download Marginalia (a public page with only the installer, no code).
export const DOWNLOAD_URL = "https://github.com/UmbraMortis343/sauron/releases/latest";

// App data and UI state
export const S = {
  backend: null,
  me: { id: "me", name: null },
  lib: { active: "personal", teams: [] },   // which library is showing, and your teams
  canWrite: true,
  claude: { ready: false },  // engine status from the main process
  brief: "",              // "what I'm researching and why", sent to Claude
  sync: null,             // cloud sync status from the main process
  libraryPath: "",
  papers: new Map(),      // id -> paper
  anns: new Map(),        // id -> annotation
  gloss: new Map(),       // id -> glossary term
  threads: new Map(),     // id -> discussion thread
  refs: new Map(),        // id -> saved reference / suggestion to follow up
  links: new Map(),       // id -> link between two papers on the map, with a reason
  view: "read",           // "read" or "map" in the middle of the window
  meta: new Map(),
  thread: null,           // open discussion thread id (shown in the inspector)
  pending: {},            // threadId -> { reqId, text, status } while Claude is replying
  threadErrors: {},       // threadId -> { message, code }
  drafts: {},             // threadId -> unsent composer text
  cur: null,              // open paper id
  pendingOpen: null,
  tab: "notes",
  filter: "all",
  showDone: false,
  focusAnn: null,
  glSearch: "",
};

// The open PDF
export const R = { pdf: null, paperId: null, pages: [], scale: 1, fit: true, token: 0, observer: null };

// Open glossary panels
export const P = { list: [], openTimer: null, sweepTimer: null, z: 0 };

// Glossary matching index
export const GL = { re: null, reExact: null, map: new Map() };
