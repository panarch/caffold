// A route: its kind and the fields that kind reads. Parsing and the route
// builders below return one; which fields it carries depends on its kind.
export interface ParsedRoute {
  kind: string;
  new?: boolean;
  taskId?: string;
  botId?: string;
  workspaceId?: string;
  calendar?: boolean;
  voiceChat?: boolean;
  board?: boolean;
  issue?: string;
  box?: string;
  list?: string;
  view?: string;
  cwd?: string;
  sectionId?: string;
  sectionSurface?: string;
  sectionTool?: string;
  section?: string;
  noteId?: string;
  secondaryNoteId?: string;
  review?: boolean;
  recovery?: boolean;
  terminal?: boolean;
  browser?: boolean;
  request?: string;
  reviewScope?: string;
  reviewNavigator?: string;
  reviewViewer?: string;
  reviewFind?: string;
  reviewFindAt?: string;
  path?: string;
  line?: number | null;
  baseRef?: string;
  headRef?: string;
  page?: number;
  sha?: string;
  number?: number | null;
  files?: boolean;
  [field: string]: unknown;
}

// A Section's Detail route, with each field at the value its surface reads.
export type SectionDetailRoute = {
  kind: "tasks";
  new: false;
  taskId: "";
  cwd: "";
  sectionId: string;
  sectionSurface: "new" | "review" | "git" | "github" | "terminal";
  sectionTool: string;
  reviewScope: string;
  reviewNavigator: string;
  reviewViewer: string;
  reviewFind: string;
  reviewFindAt: string;
  path: string;
  line: number | null;
  baseRef: string;
  headRef: string;
  page: number;
  sha: string;
  number: number | null;
  files: boolean;
};

// A route a caller hands in, as far as these functions need it typed.
type RouteInput = { kind?: string } | null | undefined;

// One query parameter a route reads: its name in the address, the route field
// it fills, how its text is read, and its value when absent. `keepsPlace`
// marks a parameter that only changes how the same screen is shown, such as a
// page number or Review's viewer, so changing it alone keeps the person where
// they are.
interface QueryField {
  name: string;
  key: string;
  type?: "positiveInteger" | "positiveLine" | "boolean";
  defaultValue: string | number | boolean | null;
  keepsPlace?: true;
}

type PatternToken =
  | { kind: "literal"; value: string }
  | { kind: "param" | "rest"; name: string };

// A value a definition states outright or derives from the route.
type Derived<T> = T | ((route: ParsedRoute) => T);

// One route as declared below: its address pattern and query, the surface and
// target it opens, how its fields become a route, and the route it sits under.
interface RouteConfig {
  id: string;
  kind: string;
  pattern: string;
  query?: readonly QueryField[];
  surface?: string;
  canonical?: boolean;
  domain?: Derived<string | null>;
  mode?: Derived<string | null | undefined>;
  target?: Derived<string>;
  params?: Record<string, "string" | "positiveInteger">;
  toRoute(
    fields: Partial<ParsedRoute>,
    query: Partial<ParsedRoute>,
  ): ParsedRoute | null;
  matchesRoute?(route: ParsedRoute | null | undefined): boolean;
  parent?(route: ParsedRoute): ParsedRoute | null;
}

interface RouteDefinition extends RouteConfig {
  surface: string;
  tokens: PatternToken[];
  query: readonly QueryField[];
  params: Record<string, "string" | "positiveInteger">;
  matchesRoute(route: ParsedRoute | null | undefined): boolean;
}

const PAGE_QUERY: QueryField[] = [
  {
    name: "page",
    key: "page",
    type: "positiveInteger",
    defaultValue: 1,
    keepsPlace: true,
  },
];
const COMPARE_QUERY: QueryField[] = [
  { name: "base", key: "baseRef", defaultValue: "", keepsPlace: true },
  { name: "head", key: "headRef", defaultValue: "", keepsPlace: true },
];
const CWD_QUERY: QueryField[] = [
  { name: "cwd", key: "cwd", defaultValue: "", keepsPlace: true },
];
const NOTES_QUERY: QueryField[] = [
  {
    name: "beside",
    key: "secondaryNoteId",
    defaultValue: "",
    keepsPlace: true,
  },
];
const NEW_TASK_QUERY: QueryField[] = [...CWD_QUERY];
// A find lists its places in the navigator's place, so like the navigator
// itself it changes how the Review is shown rather than what it shows.
const TASK_REVIEW_QUERY: QueryField[] = [
  {
    name: "scope",
    key: "reviewScope",
    defaultValue: "working",
    keepsPlace: true,
  },
  {
    name: "nav",
    key: "reviewNavigator",
    defaultValue: "changes",
    keepsPlace: true,
  },
  { name: "view", key: "reviewViewer", defaultValue: "diff", keepsPlace: true },
  { name: "file", key: "path", defaultValue: "" },
  { name: "line", key: "line", type: "positiveLine", defaultValue: null },
  { name: "base", key: "baseRef", defaultValue: "", keepsPlace: true },
  { name: "find", key: "reviewFind", defaultValue: "", keepsPlace: true },
  { name: "at", key: "reviewFindAt", defaultValue: "", keepsPlace: true },
];
const FILE_QUERY: QueryField[] = [
  { name: "file", key: "path", defaultValue: "" },
];
const GIT_COMPARE_QUERY: QueryField[] = [
  ...COMPARE_QUERY,
  { name: "file", key: "path", defaultValue: "" },
];
const GIT_LOG_QUERY: QueryField[] = [
  ...PAGE_QUERY,
  { name: "sha", key: "sha", defaultValue: "" },
  { name: "file", key: "path", defaultValue: "" },
];
const PULL_FILES_QUERY: QueryField[] = [...PAGE_QUERY, ...FILE_QUERY];
const SECTION_DETAIL_QUERY: QueryField[] = [
  { name: "section", key: "sectionId", defaultValue: "" },
  { name: "surface", key: "sectionSurface", defaultValue: "new" },
  { name: "tool", key: "sectionTool", defaultValue: "" },
  ...TASK_REVIEW_QUERY,
  { name: "head", key: "headRef", defaultValue: "", keepsPlace: true },
  ...PAGE_QUERY,
  { name: "sha", key: "sha", defaultValue: "" },
  {
    name: "number",
    key: "number",
    type: "positiveInteger",
    defaultValue: null,
  },
  { name: "files", key: "files", type: "boolean", defaultValue: false },
];

const ROUTE_DEFINITIONS = [
  routeDefinition({
    id: "notes-home",
    kind: "notes",
    pattern: "/notes",
    surface: "task-workspace",
    target: "list",
    toRoute: () => notesRoute(),
    matchesRoute: (route) => route?.kind === "notes" && !route.noteId,
    parent: () => null,
  }),
  routeDefinition({
    id: "notes-note",
    kind: "notes",
    pattern: "/notes/[noteId]",
    query: NOTES_QUERY,
    surface: "task-workspace",
    target: "note",
    toRoute: ({ noteId }, query) => notesRoute(noteId, query.secondaryNoteId),
    matchesRoute: (route) => route?.kind === "notes" && Boolean(route.noteId),
    parent: () => notesRoute(),
  }),
  routeDefinition({
    id: "settings-home",
    kind: "settings",
    pattern: "/settings",
    surface: "task-workspace",
    target: "list",
    toRoute: () => settingsRoute(),
    matchesRoute: (route) => route?.kind === "settings" && !route.section,
    parent: () => null,
  }),
  routeDefinition({
    id: "settings-appearance",
    kind: "settings",
    pattern: "/settings/appearance",
    surface: "task-workspace",
    target: "appearance",
    toRoute: () => settingsRoute("appearance"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "appearance",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-display-language",
    kind: "settings",
    pattern: "/settings/display-language",
    surface: "task-workspace",
    target: "display-language",
    toRoute: () => settingsRoute("display-language"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "display-language",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-fonts",
    kind: "settings",
    pattern: "/settings/fonts",
    surface: "task-workspace",
    target: "fonts",
    toRoute: () => settingsRoute("fonts"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "fonts",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-keyboard",
    kind: "settings",
    pattern: "/settings/keyboard",
    surface: "task-workspace",
    target: "keyboard",
    toRoute: () => settingsRoute("keyboard"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "keyboard",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-files",
    kind: "settings",
    pattern: "/settings/files",
    surface: "task-workspace",
    target: "files",
    toRoute: () => settingsRoute("files"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "files",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-language-servers",
    kind: "settings",
    pattern: "/settings/language-servers",
    surface: "task-workspace",
    target: "language-servers",
    toRoute: () => settingsRoute("language-servers"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "language-servers",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-devices",
    kind: "settings",
    pattern: "/settings/devices",
    surface: "task-workspace",
    target: "devices",
    toRoute: () => settingsRoute("devices"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "devices",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-notifications",
    kind: "settings",
    pattern: "/settings/notifications",
    surface: "task-workspace",
    target: "notifications",
    toRoute: () => settingsRoute("notifications"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "notifications",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-name-and-icon",
    kind: "settings",
    pattern: "/settings/name-and-icon",
    surface: "task-workspace",
    target: "name-and-icon",
    toRoute: () => settingsRoute("name-and-icon"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "name-and-icon",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-remote-access",
    kind: "settings",
    pattern: "/settings/remote-access",
    surface: "task-workspace",
    target: "remote-access",
    toRoute: () => settingsRoute("remote-access"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "remote-access",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-previews",
    kind: "settings",
    pattern: "/settings/previews",
    surface: "task-workspace",
    target: "previews",
    toRoute: () => settingsRoute("previews"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "previews",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-voice",
    kind: "settings",
    pattern: "/settings/voice",
    surface: "task-workspace",
    target: "voice",
    toRoute: () => settingsRoute("voice"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "voice",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-voice-chat",
    kind: "settings",
    pattern: "/settings/voice-chat",
    surface: "task-workspace",
    target: "voice-chat",
    toRoute: () => settingsRoute("voice-chat"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "voice-chat",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-decision-model",
    kind: "settings",
    pattern: "/settings/decision-model",
    surface: "task-workspace",
    target: "decision-model",
    toRoute: () => settingsRoute("decision-model"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "decision-model",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-browser-use",
    kind: "settings",
    pattern: "/settings/browser-use",
    surface: "task-workspace",
    target: "browser-use",
    toRoute: () => settingsRoute("browser-use"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "browser-use",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-codex",
    kind: "settings",
    pattern: "/settings/codex",
    surface: "task-workspace",
    target: "codex",
    toRoute: () => settingsRoute("codex"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "codex",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-claude",
    kind: "settings",
    pattern: "/settings/claude",
    surface: "task-workspace",
    target: "claude",
    toRoute: () => settingsRoute("claude"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "claude",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-grok",
    kind: "settings",
    pattern: "/settings/grok",
    surface: "task-workspace",
    target: "grok",
    toRoute: () => settingsRoute("grok"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "grok",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-antigravity",
    kind: "settings",
    pattern: "/settings/antigravity",
    surface: "task-workspace",
    target: "antigravity",
    toRoute: () => settingsRoute("antigravity"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "antigravity",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-copilot",
    kind: "settings",
    pattern: "/settings/copilot",
    surface: "task-workspace",
    target: "copilot",
    toRoute: () => settingsRoute("copilot"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "copilot",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-muse",
    kind: "settings",
    pattern: "/settings/muse",
    surface: "task-workspace",
    target: "muse",
    toRoute: () => settingsRoute("muse"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "muse",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-goose",
    kind: "settings",
    pattern: "/settings/goose",
    surface: "task-workspace",
    target: "goose",
    toRoute: () => settingsRoute("goose"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "goose",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "settings-about",
    kind: "settings",
    pattern: "/settings/about",
    surface: "task-workspace",
    target: "about",
    toRoute: () => settingsRoute("about"),
    matchesRoute: (route) =>
      route?.kind === "settings" && route.section === "about",
    parent: () => settingsRoute(),
  }),
  routeDefinition({
    id: "section-detail",
    kind: "tasks",
    pattern: "/",
    query: SECTION_DETAIL_QUERY,
    surface: "task-workspace",
    domain: (route) => sectionRouteDomain(route),
    mode: (route) => sectionRouteMode(route),
    target: (route) => sectionRouteTarget(route),
    toRoute: (_, query) => sectionDetailRoute(query),
    matchesRoute: (route) =>
      route?.kind === "tasks" && Boolean(route.sectionId),
    parent: (route) => sectionParentRoute(route),
  }),
  routeDefinition({
    id: "bots-home",
    kind: "bots",
    pattern: "/bots",
    surface: "task-workspace",
    target: "home",
    toRoute: () => ({ kind: "bots" }),
    matchesRoute: (route) =>
      route?.kind === "bots" &&
      !route.new &&
      !route.calendar &&
      !route.voiceChat &&
      !route.botId &&
      !route.workspaceId,
    parent: () => null,
  }),
  routeDefinition({
    id: "bots-calendar",
    kind: "bots",
    pattern: "/bots/calendar",
    surface: "task-workspace",
    target: "calendar",
    toRoute: () => ({ kind: "bots", calendar: true }),
    matchesRoute: (route) => route?.kind === "bots" && Boolean(route.calendar),
    parent: () => ({ kind: "bots" }),
  }),
  routeDefinition({
    id: "bots-voice-chat",
    kind: "bots",
    pattern: "/bots/voice-chat",
    surface: "task-workspace",
    target: "voice-chat",
    toRoute: () => ({ kind: "bots", voiceChat: true }),
    matchesRoute: (route) => route?.kind === "bots" && Boolean(route.voiceChat),
    parent: () => ({ kind: "bots" }),
  }),
  routeDefinition({
    id: "bots-new",
    kind: "bots",
    pattern: "/bots/new",
    surface: "task-workspace",
    target: "new",
    toRoute: () => ({ kind: "bots", new: true }),
    matchesRoute: (route) =>
      route?.kind === "bots" && Boolean(route.new) && !route.workspaceId,
    parent: () => ({ kind: "bots" }),
  }),
  routeDefinition({
    id: "workspace-new-bot",
    kind: "bots",
    pattern: "/workspaces/[workspaceId]/new",
    surface: "task-workspace",
    target: "new",
    params: { workspaceId: "string" },
    toRoute: ({ workspaceId }) => ({ kind: "bots", workspaceId, new: true }),
    matchesRoute: (route) =>
      route?.kind === "bots" && Boolean(route.workspaceId && route.new),
    parent: () => ({ kind: "bots" }),
  }),
  routeDefinition({
    id: "bots-browser",
    kind: "bots",
    pattern: "/bots/[botId]/browser",
    surface: "task-workspace",
    target: "browser",
    params: { botId: "string" },
    query: [{ name: "request", key: "request", defaultValue: "" }],
    toRoute: ({ botId }, query) => ({
      kind: "bots",
      botId,
      ...query,
      browser: true,
    }),
    matchesRoute: (route) =>
      route?.kind === "bots" && Boolean(route.botId && route.browser),
    parent: (route) => ({ kind: "bots", botId: route.botId }),
  }),
  routeDefinition({
    id: "bots-board",
    kind: "bots",
    pattern: "/workspaces/[workspaceId]/board",
    surface: "task-workspace",
    target: "board",
    params: { workspaceId: "string" },
    query: [
      { name: "bot", key: "botId", defaultValue: "" },
      { name: "issue", key: "issue", defaultValue: "" },
      { name: "list", key: "list", defaultValue: "" },
      { name: "box", key: "box", defaultValue: "" },
    ],
    toRoute: ({ workspaceId }, query) => ({
      kind: "bots",
      workspaceId,
      board: true,
      ...query,
      list: query.issue ? "" : query.list,
      box: query.issue || query.list ? "" : query.box,
    }),
    matchesRoute: (route) =>
      route?.kind === "bots" && Boolean(route.workspaceId && route.board),
    parent: (route) => ({ kind: "bots", botId: route.botId }),
  }),
  routeDefinition({
    id: "bots-files",
    kind: "bots",
    pattern: "/workspaces/[workspaceId]/files",
    target: (route) => (route.path ? "file" : "files"),
    params: { workspaceId: "string" },
    query: [
      { name: "bot", key: "botId", defaultValue: "" },
      { name: "file", key: "path", defaultValue: "" },
      { name: "view", key: "view", defaultValue: "", keepsPlace: true },
    ],
    toRoute: ({ workspaceId }, query) =>
      workspaceId ? botFilesRoute(workspaceId, query) : null,
    matchesRoute: (route) =>
      route?.kind === "bots" && Boolean(route.workspaceId && route.files),
    parent: (route) =>
      route.path && route.workspaceId
        ? botFilesRoute(route.workspaceId, { botId: route.botId })
        : { kind: "bots", botId: route.botId },
  }),
  routeDefinition({
    id: "bots-detail",
    kind: "bots",
    pattern: "/bots/[botId]",
    target: "detail",
    surface: "task-workspace",
    params: { botId: "string" },
    toRoute: ({ botId }) => ({ kind: "bots", botId }),
    matchesRoute: (route) =>
      route?.kind === "bots" &&
      Boolean(route.botId) &&
      !route.board &&
      !route.browser &&
      !route.files,
    parent: () => ({ kind: "bots" }),
  }),
  routeDefinition({
    id: "global-tasks-home",
    kind: "tasks",
    pattern: "/",
    surface: "task-workspace",
    target: "home",
    toRoute: (_, query) => tasksRoute(query),
    matchesRoute: (route) =>
      route?.kind === "tasks" && !route.new && !route.taskId,
    parent: () => null,
  }),
  routeDefinition({
    id: "legacy-global-tasks-list",
    kind: "tasks",
    pattern: "/tasks",
    canonical: false,
    surface: "task-workspace",
    target: "home",
    toRoute: (_, query) => tasksRoute(query),
  }),
  routeDefinition({
    id: "global-tasks-new",
    kind: "tasks",
    pattern: "/tasks/new",
    query: NEW_TASK_QUERY,
    surface: "task-workspace",
    target: "new",
    toRoute: (_, query) => tasksRoute({ ...query, new: true }),
    matchesRoute: (route) => route?.kind === "tasks" && Boolean(route.new),
    parent: () => tasksRoute(),
  }),
  routeDefinition({
    id: "global-tasks-review",
    kind: "tasks",
    pattern: "/tasks/[taskId]/review",
    query: TASK_REVIEW_QUERY,
    surface: "task-workspace",
    target: (route) => (cleanPath(route.path) ? "review-file" : "review"),
    params: { taskId: "string" },
    toRoute: ({ taskId }, query) =>
      tasksRoute({ ...query, taskId, review: true }),
    matchesRoute: (route) =>
      route?.kind === "tasks" && Boolean(route.taskId) && Boolean(route.review),
    parent: (route) =>
      route.path
        ? tasksRoute({
            taskId: route.taskId,
            review: true,
            reviewScope: route.reviewScope,
            reviewNavigator: route.reviewNavigator,
            reviewViewer: route.reviewViewer,
            reviewFind: route.reviewFind,
            reviewFindAt: route.reviewFindAt,
            baseRef: route.baseRef,
          })
        : tasksRoute(),
  }),
  routeDefinition({
    id: "task-git-compare",
    kind: "compare",
    pattern: "/tasks/[taskId]/git/compare",
    query: GIT_COMPARE_QUERY,
    surface: "task-workspace",
    domain: "git",
    target: (route) => (cleanPath(route.path) ? "file" : "list"),
    params: { taskId: "string" },
    toRoute: ({ taskId }, query) => gitCompareRoute(taskId, query),
    parent: (route) =>
      route.path
        ? gitCompareRoute(route.taskId, {
            baseRef: route.baseRef,
            headRef: route.headRef,
          })
        : tasksRoute(),
  }),
  routeDefinition({
    id: "task-git-log",
    kind: "log",
    pattern: "/tasks/[taskId]/git/log",
    query: GIT_LOG_QUERY,
    surface: "task-workspace",
    domain: "git",
    target: (route) => (route.path ? "file" : route.sha ? "commit" : "list"),
    params: { taskId: "string" },
    toRoute: ({ taskId }, query) => gitLogRoute(taskId, query),
    parent: (route) => {
      if (route.path) {
        return gitLogRoute(route.taskId, {
          page: route.page,
          sha: route.sha,
        });
      }
      if (route.sha) {
        return gitLogRoute(route.taskId, { page: route.page });
      }
      return tasksRoute();
    },
  }),
  routeDefinition({
    id: "task-github-issues-list",
    kind: "issues",
    pattern: "/tasks/[taskId]/github/issues",
    query: PAGE_QUERY,
    surface: "task-workspace",
    domain: "github",
    target: "list",
    params: { taskId: "string" },
    toRoute: ({ taskId }, query) => githubIssuesRoute(taskId, query),
    parent: () => tasksRoute(),
  }),
  routeDefinition({
    id: "task-github-issues-detail",
    kind: "issues",
    pattern: "/tasks/[taskId]/github/issues/[number]",
    query: PAGE_QUERY,
    surface: "task-workspace",
    domain: "github",
    target: "detail",
    params: { taskId: "string", number: "positiveInteger" },
    toRoute: ({ taskId, number }, query) =>
      githubIssuesRoute(taskId, { ...query, number }),
    parent: (route) => githubIssuesRoute(route.taskId, { page: route.page }),
  }),
  routeDefinition({
    id: "task-github-pulls-list",
    kind: "pulls",
    pattern: "/tasks/[taskId]/github/pulls",
    query: PAGE_QUERY,
    surface: "task-workspace",
    domain: "github",
    target: "list",
    params: { taskId: "string" },
    toRoute: ({ taskId }, query) => githubPullsRoute(taskId, query),
    parent: () => tasksRoute(),
  }),
  routeDefinition({
    id: "task-github-pulls-detail",
    kind: "pulls",
    pattern: "/tasks/[taskId]/github/pulls/[number]",
    query: PAGE_QUERY,
    surface: "task-workspace",
    domain: "github",
    target: "detail",
    params: { taskId: "string", number: "positiveInteger" },
    toRoute: ({ taskId, number }, query) =>
      githubPullsRoute(taskId, { ...query, number }),
    parent: (route) => githubPullsRoute(route.taskId, { page: route.page }),
  }),
  routeDefinition({
    id: "task-github-pulls-files",
    kind: "pulls",
    pattern: "/tasks/[taskId]/github/pulls/[number]/files",
    query: PULL_FILES_QUERY,
    surface: "task-workspace",
    domain: "github",
    target: (route) => (cleanPath(route.path) ? "file" : "files"),
    params: { taskId: "string", number: "positiveInteger" },
    toRoute: ({ taskId, number }, query) =>
      githubPullsRoute(taskId, { ...query, number, files: true }),
    parent: (route) =>
      route.path
        ? githubPullsRoute(route.taskId, {
            page: route.page,
            number: route.number,
            files: true,
          })
        : githubPullsRoute(route.taskId, {
            page: route.page,
            number: route.number,
          }),
  }),
  routeDefinition({
    id: "global-tasks-browser",
    kind: "tasks",
    pattern: "/tasks/[taskId]/browser",
    surface: "task-workspace",
    target: "browser",
    params: { taskId: "string" },
    query: [{ name: "request", key: "request", defaultValue: "" }],
    toRoute: ({ taskId }, query) =>
      tasksRoute({ taskId, ...query, browser: true }),
    matchesRoute: (route) =>
      route?.kind === "tasks" && Boolean(route.taskId && route.browser),
    parent: (route) => tasksRoute({ taskId: route.taskId }),
  }),
  routeDefinition({
    id: "global-tasks-terminal",
    kind: "tasks",
    pattern: "/tasks/[taskId]/terminal",
    surface: "task-workspace",
    target: "terminal",
    params: { taskId: "string" },
    toRoute: ({ taskId }) => tasksRoute({ taskId, terminal: true }),
    matchesRoute: (route) =>
      route?.kind === "tasks" &&
      Boolean(route.taskId) &&
      Boolean(route.terminal),
    parent: () => tasksRoute(),
  }),
  routeDefinition({
    id: "global-tasks-recovery",
    kind: "tasks",
    pattern: "/tasks/[taskId]/recovery",
    surface: "task-workspace",
    target: "recovery",
    params: { taskId: "string" },
    toRoute: ({ taskId }) => tasksRoute({ taskId, recovery: true }),
    matchesRoute: (route) =>
      route?.kind === "tasks" &&
      Boolean(route.taskId) &&
      Boolean(route.recovery),
    parent: () => tasksRoute(),
  }),
  routeDefinition({
    id: "global-tasks-detail",
    kind: "tasks",
    pattern: "/tasks/[taskId]",
    surface: "task-workspace",
    target: "detail",
    toRoute: ({ taskId }, query) => tasksRoute({ ...query, taskId }),
    matchesRoute: (route) =>
      route?.kind === "tasks" &&
      Boolean(route.taskId) &&
      !route.review &&
      !route.recovery &&
      !route.terminal &&
      !route.browser,
    parent: () => tasksRoute(),
  }),
];

const CANONICAL_ROUTE_DEFINITIONS = ROUTE_DEFINITIONS.filter(
  (definition) => definition.canonical !== false,
);

export function parseRoute(url = window.location.href): ParsedRoute | null {
  const parsed = new URL(url, routeOrigin());
  for (const definition of ROUTE_DEFINITIONS) {
    const fields = matchPath(definition, parsed.pathname);
    if (!fields) {
      continue;
    }

    const route = definition.toRoute(fields, parseQuery(definition, parsed));
    if (route) {
      return route;
    }
  }

  return null;
}

// The route a rendered link's href names, only for a path that stays in this
// application. `//host/...` and `/\host/...` are paths a browser follows to
// another host, so they name none.
export function parseLinkRoute(href: unknown): ParsedRoute | null {
  const value = `${href ?? ""}`.trim();
  if (!value.startsWith("/")) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value, routeOrigin());
  } catch {
    return null;
  }
  return url.origin === routeOrigin() ? parseRoute(url.href) : null;
}

// Building and comparing an app route uses only its path and query. A fixed
// base lets URL normalize them independently of the browser displaying it.
const ROUTE_URL_BASE = "https://caffold.invalid";

export function routeUrl(
  input: { kind: string; [field: string]: unknown } | null | undefined,
) {
  const route = input as ParsedRoute;
  const definition = routeDefinitionFor(route);
  const url = new URL(ROUTE_URL_BASE);
  if (!definition) {
    url.pathname = "/";
    return `${url.pathname}${url.search}`;
  }

  url.pathname = buildPath(definition, route);
  writeQuery(
    definition,
    definition.kind === "notes"
      ? notesRoute(route.noteId, route.secondaryNoteId)
      : route,
    url.searchParams,
  );
  return `${url.pathname}${url.search}`;
}

export function parentRoute(route: ParsedRoute | null | undefined) {
  if (!route) {
    return null;
  }

  return routeDefinitionFor(route)?.parent?.(route) ?? null;
}

export function isWorkspaceList(route: ParsedRoute | null | undefined) {
  const id = route && routeDefinitionFor(route)?.id;
  return (
    id === "global-tasks-home" ||
    id === "bots-home" ||
    id === "notes-home" ||
    id === "settings-home"
  );
}

// Whether two routes show the same screen: their addresses match once the
// parameters that only change how a screen is shown are left out. Callers use
// this instead of each screen declaring whether a move is worth a history
// entry.
export function routeSamePlace(
  left: ParsedRoute | null | undefined,
  right: ParsedRoute | null | undefined,
) {
  return Boolean(left && right) && placeUrl(left) === placeUrl(right);
}

// How many parents separate a route from one it sits under, read from the
// declared parents above, or null when the second route is not above the
// first.
export function routeAscentSteps(
  from: ParsedRoute | null | undefined,
  to: ParsedRoute | null | undefined,
) {
  if (!from || !to) {
    return null;
  }

  let steps = 0;
  for (let above = parentRoute(from); above; above = parentRoute(above)) {
    steps += 1;
    if (routeEquals(above, to)) {
      return steps;
    }
  }

  return null;
}

export function routeEquals(
  left: { kind: string; [field: string]: unknown },
  right: { kind: string; [field: string]: unknown },
) {
  return routeUrl(left) === routeUrl(right);
}

export function routeSurface(route: RouteInput) {
  return routeDefinitionFor(route as ParsedRoute)?.surface ?? "task-workspace";
}

// Which bottom-tab surface a route belongs to. Notes and Settings own their
// own tabs; every Task, Section, Git, and GitHub route belongs to Tasks.
export function routeTab(
  route: RouteInput,
): "tasks" | "bots" | "notes" | "settings" {
  const kind = routeDefinitionFor(route as ParsedRoute)?.kind;
  return kind === "bots" || kind === "notes" || kind === "settings"
    ? kind
    : "tasks";
}

export function routeDomain(input: RouteInput) {
  const route = input as ParsedRoute;
  const domain = routeDefinitionFor(route)?.domain;
  return typeof domain === "function" ? domain(route) : (domain ?? null);
}

export function routeMode(input: RouteInput) {
  const route = input as ParsedRoute;
  const definition = routeDefinitionFor(route);
  const mode = definition?.mode ?? definition?.kind;
  return typeof mode === "function" ? mode(route) : (mode ?? null);
}

export function routeTarget(input: RouteInput) {
  const route = input as ParsedRoute;
  const target = routeDefinitionFor(route)?.target;
  return typeof target === "function" ? target(route) : (target ?? null);
}

function routeDefinition(config: RouteConfig) {
  const definition = {
    ...config,
    surface: config.surface ?? "task-workspace",
    tokens: compilePattern(config.pattern),
    query: config.query ?? [],
    params: config.params ?? {},
  } as RouteDefinition;
  definition.matchesRoute ??= (route) =>
    routeMatchesDefinition(definition, route);
  return definition;
}

// A route's address without the parameters that keep its place.
function placeUrl(route: ParsedRoute | null | undefined) {
  const url = new URL(routeUrl(route), ROUTE_URL_BASE);
  for (const query of routeDefinitionFor(route)?.query ?? []) {
    if (query.keepsPlace) {
      url.searchParams.delete(query.name);
    }
  }
  return `${url.pathname}${url.search}`;
}

function routeDefinitionFor(route: ParsedRoute | null | undefined) {
  return (
    CANONICAL_ROUTE_DEFINITIONS.find((definition) =>
      definition.matchesRoute(route),
    ) ?? null
  );
}

function routeMatchesDefinition(
  definition: RouteDefinition,
  route: ParsedRoute | null | undefined,
) {
  if (route?.kind !== definition.kind) {
    return false;
  }

  for (const token of definition.tokens) {
    if (token.kind !== "param") {
      continue;
    }
    if (!route[token.name]) {
      return false;
    }
  }

  for (const key of ["taskId", "sha", "number"]) {
    const queryOwnsKey = definition.query.some((query) => query.key === key);
    if (!hasToken(definition, "param", key) && !queryOwnsKey && route?.[key]) {
      return false;
    }
  }

  const pathIsQuery = definition.query.some((query) => query.key === "path");
  if (
    !pathIsQuery &&
    hasToken(definition, "rest", "path") !== Boolean(cleanPath(route.path))
  ) {
    return false;
  }

  if (definition.kind === "pulls") {
    const target =
      typeof definition.target === "function"
        ? definition.target(route)
        : definition.target;
    const expectsFilesTarget = target === "files" || target === "file";
    if (Boolean(route.files) !== expectsFilesTarget) {
      return false;
    }
  }

  return true;
}

function hasToken(definition: RouteDefinition, kind: string, name: string) {
  return definition.tokens.some(
    (token) => token.kind === kind && "name" in token && token.name === name,
  );
}

function compilePattern(pattern: string): PatternToken[] {
  return pattern
    .split("/")
    .filter(Boolean)
    .map((part) => {
      const restMatch = part.match(/^\[\.\.\.(.+)]$/);
      if (restMatch) {
        return { kind: "rest" as const, name: restMatch[1] };
      }

      const paramMatch = part.match(/^\[(.+)]$/);
      if (paramMatch) {
        return { kind: "param" as const, name: paramMatch[1] };
      }

      return { kind: "literal" as const, value: part };
    });
}

function matchPath(definition: RouteDefinition, pathname: string) {
  const segments = rawPathSegments(pathname);
  const fields: Partial<ParsedRoute> = {};
  let segmentIndex = 0;

  for (const token of definition.tokens) {
    if (token.kind === "rest") {
      if (segmentIndex >= segments.length) {
        return null;
      }

      fields[token.name] = decodePathTail(segments.slice(segmentIndex));
      return fields[token.name] ? fields : null;
    }

    const segment = segments[segmentIndex];
    if (segment === undefined) {
      return null;
    }

    if (token.kind === "literal") {
      if (safeDecode(segment) !== token.value) {
        return null;
      }
      segmentIndex += 1;
      continue;
    }

    const value = decodeParam(definition, token.name, segment);
    if (value === null) {
      return null;
    }

    fields[token.name] = value;
    segmentIndex += 1;
  }

  return segmentIndex === segments.length ? fields : null;
}

function buildPath(definition: RouteDefinition, route: ParsedRoute) {
  const parts: string[] = [];
  for (const token of definition.tokens) {
    if (token.kind === "literal") {
      parts.push(token.value);
      continue;
    }

    if (token.kind === "rest") {
      const clean = cleanPath(route[token.name]);
      parts.push(
        ...clean
          .split("/")
          .filter(Boolean)
          .map((segment) => encodeURIComponent(segment)),
      );
      continue;
    }

    parts.push(
      encodeURIComponent(route[token.name] as string | number | boolean),
    );
  }

  return `/${parts.join("/")}`;
}

function decodeParam(
  definition: RouteDefinition,
  name: string,
  segment: string,
) {
  const value = safeDecode(segment);
  if (definition.params[name] === "positiveInteger") {
    return positiveInteger(value);
  }

  return value;
}

function parseQuery(definition: RouteDefinition, url: URL) {
  const values: Partial<ParsedRoute> = {};
  for (const query of definition.query) {
    const rawValue = url.searchParams.get(query.name);
    if (query.type === "positiveInteger") {
      values[query.key] = positiveInteger(rawValue) ?? query.defaultValue;
    } else if (query.type === "positiveLine") {
      values[query.key] = positiveLine(rawValue) ?? query.defaultValue;
    } else if (query.type === "boolean") {
      values[query.key] = rawValue === "true";
    } else {
      values[query.key] = rawValue ?? query.defaultValue;
    }
  }
  return values;
}

function writeQuery(
  definition: RouteDefinition,
  route: ParsedRoute,
  searchParams: URLSearchParams,
) {
  for (const query of definition.query) {
    const value = route[query.key] ?? query.defaultValue;
    if (`${value}` === `${query.defaultValue}` || value === "") {
      continue;
    }

    searchParams.set(query.name, `${value}`);
  }
}

function tasksRoute(options: Partial<ParsedRoute> = {}): ParsedRoute {
  const review = Boolean(options.review && options.taskId);
  const reviewPath = review ? reviewFilePath(options.path) : "";
  return {
    kind: "tasks",
    new: Boolean(options.new),
    taskId: options.taskId ?? "",
    cwd: options.new ? taskCwd(options.cwd) : "",
    ...(options.recovery && options.taskId && !review
      ? { recovery: true }
      : {}),
    ...(options.browser && options.taskId
      ? {
          browser: true,
          ...(options.request ? { request: options.request } : {}),
        }
      : {}),
    ...(options.terminal && options.taskId && !review && !options.recovery
      ? { terminal: true }
      : {}),
    ...(review
      ? {
          review: true,
          reviewScope: enumValue(
            options.reviewScope,
            ["working", "branch"],
            "working",
          ),
          reviewNavigator: enumValue(
            options.reviewNavigator,
            ["changes", "files"],
            "changes",
          ),
          reviewViewer: enumValue(
            options.reviewViewer,
            ["diff", "visual", "source", "preview"],
            "diff",
          ),
          ...reviewFindFields(options),
          path: reviewPath,
          line: reviewPath ? positiveLine(options.line) : null,
          baseRef: `${options.baseRef ?? ""}`,
        }
      : {}),
  };
}

export function sectionDetailRoute(
  options: Record<string, unknown> = {},
): SectionDetailRoute | null {
  const sectionId = `${options.sectionId ?? ""}`.trim();
  if (!sectionId) {
    return null;
  }

  const sectionSurface = enumValue(
    options.sectionSurface,
    ["new", "review", "git", "github", "terminal"],
    "new",
  );
  const sectionTool =
    sectionSurface === "git"
      ? enumValue(options.sectionTool, ["compare", "log"], "compare")
      : sectionSurface === "github"
        ? enumValue(options.sectionTool, ["issues", "pulls"], "issues")
        : "";
  const path =
    sectionSurface === "review"
      ? reviewFilePath(options.path)
      : ["git", "github"].includes(sectionSurface)
        ? safeRelativePath(options.path)
        : "";
  const number =
    sectionSurface === "github" ? positiveInteger(options.number) : null;
  const files =
    sectionSurface === "github" &&
    sectionTool === "pulls" &&
    Boolean(options.files && number);

  return {
    kind: "tasks",
    new: false,
    taskId: "",
    cwd: "",
    sectionId,
    sectionSurface,
    sectionTool,
    reviewScope: enumValue(
      options.reviewScope,
      ["working", "branch"],
      "working",
    ),
    reviewNavigator: enumValue(
      options.reviewNavigator,
      ["changes", "files"],
      "changes",
    ),
    reviewViewer: enumValue(
      options.reviewViewer,
      ["diff", "visual", "source", "preview"],
      "diff",
    ),
    ...(sectionSurface === "review"
      ? reviewFindFields(options)
      : { reviewFind: "", reviewFindAt: "" }),
    path,
    line: path ? positiveLine(options.line) : null,
    baseRef: `${options.baseRef ?? ""}`,
    headRef:
      sectionSurface === "git" && sectionTool === "compare"
        ? `${options.headRef ?? ""}`
        : "",
    page: ["log", "issues", "pulls"].includes(sectionTool)
      ? (positiveInteger(options.page) ?? 1)
      : 1,
    sha:
      sectionSurface === "git" && sectionTool === "log"
        ? `${options.sha ?? ""}`
        : "",
    number,
    files,
  };
}

function sectionRouteDomain(route: ParsedRoute) {
  return route?.sectionSurface === "git" || route?.sectionSurface === "github"
    ? route.sectionSurface
    : null;
}

function sectionRouteMode(route: ParsedRoute) {
  return sectionRouteDomain(route) ? route.sectionTool : "tasks";
}

function sectionRouteTarget(route: ParsedRoute) {
  if (route?.sectionSurface === "new") {
    return "section";
  }
  if (route?.sectionSurface === "terminal") {
    return "terminal";
  }
  if (route?.sectionSurface === "review") {
    return route.path ? "review-file" : "review";
  }
  if (route?.sectionSurface === "git") {
    return route.sectionTool === "log"
      ? route.path
        ? "file"
        : route.sha
          ? "commit"
          : "list"
      : route.path
        ? "file"
        : "list";
  }
  if (route?.sectionSurface === "github") {
    if (route.sectionTool === "pulls" && route.files) {
      return route.path ? "file" : "files";
    }
    return route.number ? "detail" : "list";
  }
  return "section";
}

function sectionParentRoute(route: ParsedRoute): ParsedRoute | null {
  if (route.sectionSurface === "review") {
    return route.path
      ? sectionDetailRoute({
          sectionId: route.sectionId,
          sectionSurface: "review",
          reviewScope: route.reviewScope,
          reviewNavigator: route.reviewNavigator,
          reviewViewer: route.reviewViewer,
          reviewFind: route.reviewFind,
          reviewFindAt: route.reviewFindAt,
          baseRef: route.baseRef,
        })
      : tasksRoute();
  }
  if (route.sectionSurface === "git") {
    if (route.path) {
      return sectionDetailRoute({ ...route, path: "" });
    }
    if (route.sectionTool === "log" && route.sha) {
      return sectionDetailRoute({ ...route, sha: "" });
    }
    return tasksRoute();
  }
  if (route.sectionSurface === "github") {
    if (route.path) {
      return sectionDetailRoute({ ...route, path: "" });
    }
    if (route.files) {
      return sectionDetailRoute({ ...route, files: false });
    }
    if (route.number) {
      return sectionDetailRoute({ ...route, number: null });
    }
    return tasksRoute();
  }
  return tasksRoute();
}

function notesRoute(
  noteId: unknown = "",
  secondaryNoteId: unknown = "",
): ParsedRoute {
  const primary = `${noteId ?? ""}`;
  const secondary = `${secondaryNoteId ?? ""}`;
  return {
    kind: "notes",
    noteId: primary,
    ...(primary && secondary && primary !== secondary
      ? { secondaryNoteId: secondary }
      : {}),
  };
}

function settingsRoute(section = ""): ParsedRoute {
  return {
    kind: "settings",
    section: [
      "appearance",
      "display-language",
      "fonts",
      "keyboard",
      "files",
      "language-servers",
      "devices",
      "notifications",
      "name-and-icon",
      "remote-access",
      "previews",
      "voice",
      "voice-chat",
      "decision-model",
      "browser-use",
      "codex",
      "claude",
      "grok",
      "antigravity",
      "copilot",
      "muse",
      "goose",
      "about",
    ].includes(section)
      ? section
      : "",
  };
}

function gitCompareRoute(
  taskId: string | undefined,
  options: Partial<ParsedRoute> = {},
): ParsedRoute {
  return {
    kind: "compare",
    taskId,
    baseRef: options.baseRef ?? "",
    headRef: options.headRef ?? "",
    path: safeRelativePath(options.path),
  };
}

function gitLogRoute(
  taskId: string | undefined,
  options: Partial<ParsedRoute> = {},
): ParsedRoute {
  return {
    kind: "log",
    taskId,
    page: options.page ?? 1,
    sha: options.sha ?? "",
    path: safeRelativePath(options.path),
  };
}

function githubIssuesRoute(
  taskId: string | undefined,
  options: Partial<ParsedRoute> = {},
): ParsedRoute {
  return {
    kind: "issues",
    taskId,
    page: options.page ?? 1,
    number: options.number ?? null,
  };
}

function githubPullsRoute(
  taskId: string | undefined,
  options: Partial<ParsedRoute> = {},
): ParsedRoute {
  return {
    kind: "pulls",
    taskId,
    page: options.page ?? 1,
    number: options.number ?? null,
    files: Boolean(options.files),
    path: safeRelativePath(options.path),
  };
}

// Folder disclosure stays with the tree. Each file opens with its best preview.
export function botFilesRoute(
  workspaceId: string,
  { path, view, botId }: Pick<ParsedRoute, "path" | "view" | "botId"> = {},
): ParsedRoute {
  const relative = (value = "") =>
    /^(?:\/|[a-z]:[\\/])/i.test(value) ||
    value.includes("\\") ||
    value.includes("\0")
      ? ""
      : safeRelativePath(value);

  const file = relative(path);
  return {
    kind: "bots",
    workspaceId,
    botId,
    files: true,
    path: file,
    view: file && view === "source" ? "source" : "",
  };
}

function taskCwd(path: unknown) {
  return path === "." ? "." : cleanPath(path);
}

function routeOrigin() {
  return window.location.origin;
}

function rawPathSegments(pathname: string) {
  return pathname.split("/").filter(Boolean);
}

function decodePathTail(segments: string[]) {
  return cleanPath(segments.map((segment) => safeDecode(segment)).join("/"));
}

function cleanPath(path: unknown) {
  return `${path ?? ""}`
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}

function safeRelativePath(path: unknown) {
  const segments = `${path ?? ""}`.split("/");
  if (segments.some((segment) => segment === "..")) {
    return "";
  }
  return cleanPath(path);
}

// A Review file path: relative to the Task's root, or from Caffold's root when
// it starts with `/`.
function reviewFilePath(path: unknown) {
  const text = `${path ?? ""}`.replaceAll("\\", "/");
  const fromRoot = text.startsWith("/");
  const segments: string[] = [];
  for (const segment of text.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length && segments.at(-1) !== "..") {
        segments.pop();
      } else if (!fromRoot) {
        segments.push(segment);
      }
      continue;
    }
    segments.push(segment);
  }
  const joined = segments.join("/");
  return fromRoot && joined ? `/${joined}` : joined;
}

// The list of places Review shows for a name in place of its navigator, and
// where that name is: `<file>:<line>:<column>`.
function reviewFindFields(options: {
  reviewFind?: unknown;
  reviewFindAt?: unknown;
}) {
  const reviewFind = enumValue(
    options.reviewFind,
    ["", "references", "definitions"],
    "",
  );
  return {
    reviewFind,
    reviewFindAt: reviewFind ? `${options.reviewFindAt ?? ""}` : "",
  };
}

function enumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return (allowed as readonly unknown[]).includes(value)
    ? (value as T)
    : fallback;
}

function positiveInteger(value: unknown) {
  const number = Number.parseInt(`${value ?? ""}`, 10);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function positiveLine(value: unknown) {
  const text = `${value ?? ""}`;
  if (!/^[1-9][0-9]*$/.test(text)) {
    return null;
  }
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
