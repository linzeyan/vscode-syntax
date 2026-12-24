/**
 * The Git History page: the toolbar, the table of commits with the graph
 * drawn in its first column, a commit's details opened under its row, find,
 * the Changes tab's patches, and the `data-vscode-context` that VSCode's own
 * context menus key on.
 *
 * It holds no git of its own. Everything it shows comes from the host
 * (gitGraphPanel.ts), and everything it does beyond drawing is a message back.
 */
import "@vscode/codicons/dist/codicon.css";
import "./gitGraph.css";

import {
  asCssVariable,
  getHistoryItemColor,
  getHistoryItemIndex,
  type ISCMHistoryItemViewModel,
  layout,
} from "../gitGraphLayout";
import {
  type CommitDetails,
  type FileChange,
  type FilePatch,
  type Graph,
  type GraphCommit,
  type PatchCommit,
  type Scope,
  UNCOMMITTED,
  type ViewOptions,
} from "../gitGraphProtocol";
import { ansiLines, type AnsiStyle, type DifftView, type DiffViewer } from "../gitGraphViewers";
import {
  graphColumnCount,
  renderSCMHistoryGraphPlaceholder,
  renderSCMHistoryItemGraph,
  SWIMLANE_HEIGHT,
  SWIMLANE_WIDTH,
} from "./gitGraphDraw";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const vscode = acquireVsCodeApi();
const post = (message: { type: string; [key: string]: unknown }) => vscode.postMessage(message);

const ROW = SWIMLANE_HEIGHT;

type Column = "date" | "author" | "commit";
interface Columns {
  widths: Partial<Record<"graph" | "description" | Column, number>>;
  hidden: Column[];
  muteMerges: boolean;
  fileView: "tree" | "list";
}
interface Remote {
  name: string;
  pr: boolean;
}
type FileEntry = FileChange & { from: string; to: string };
type PatchEntry = FilePatch & { from: string; to: string };
type Tab = "graph" | "changes";

interface State {
  repos: string[];
  repo?: string;
  view?: ViewOptions;
  /** The file or folder the history is narrowed to, if any. */
  scope?: Scope;
  graph?: Graph;
  subjects: string[];
  remotes: Remote[];
  diffTool: boolean;
  /** Whether there is git to run; without it poly reads and nothing changes the repository. */
  git: boolean;
  layout?: ISCMHistoryItemViewModel[];
  /** The commit whose details are open, and the one compared with it if any. */
  open?: string;
  compare?: string;
  details?: {
    hash: string;
    details?: CommitDetails;
    files?: FileEntry[];
    message?: string;
    error?: string;
    loading?: boolean;
  };
  columns: Columns;
  find: { query: string; caseSensitive: boolean; regex: boolean; matches: number[]; current: number };
  waitingForMore: boolean;
  tab: Tab;
  /** Whether the path follows the file in the editor. */
  follow: boolean;
  /** The Changes tab's pages so far; absent until the first arrives for this path. */
  patches?: {
    head: string;
    uncommitted: FilePatch[];
    commits: PatchCommit[];
    subjects: string[];
    more: boolean;
    error?: string;
  };
  waitingForPatches: boolean;
  /** How the Changes tab draws a file's diff: `poly.gitHistory.diffViewer`. */
  diffViewer: DiffViewer;
}

const state: State = {
  repos: [],
  subjects: [],
  remotes: [],
  diffTool: false,
  git: true,
  columns: { widths: {}, hidden: [], muteMerges: true, fileView: "tree" },
  find: { query: "", caseSensitive: false, regex: false, matches: [], current: -1 },
  waitingForMore: false,
  tab: "graph",
  follow: false,
  waitingForPatches: false,
  diffViewer: "builtin",
};

// ---------------------------------------------------------------- elements

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | undefined> = {},
  ...children: (Node | string | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) node.setAttribute(name, value);
  }
  for (const child of children) {
    if (child !== undefined && child !== false) node.append(child);
  }
  return node;
}
const icon = (name: string, title?: string) =>
  el("span", { class: `codicon codicon-${name}`, title, "aria-hidden": title ? undefined : "true" });
const context = (value: Record<string, unknown>) => JSON.stringify({ ...value, preventDefaultContextMenuItems: true });
const short = (hash: string) => hash.slice(0, 8);

function button(id: string, codicon: string, title: string): HTMLButtonElement {
  const node = el("button", { id, class: "icon-button", title, "aria-label": title }, icon(codicon));
  return node;
}

const toolbar = el("header", { class: "toolbar" });
const graphTab = el("button", { class: "tab", role: "tab", title: "The commits as a graph" }, "Graph");
const changesTab = el(
  "button",
  { class: "tab", role: "tab", title: "What each commit changed, as patches" },
  "Changes",
);
const tabs = el("div", { class: "tabs", role: "tablist", "aria-label": "View" }, graphTab, changesTab);
const repoSelect = el("select", { id: "repo", title: "Repository", "aria-label": "Repository" });
const branchButton = el("button", {
  id: "branches",
  class: "dropdown",
  "aria-haspopup": "true",
  title: "Branches to show",
});
const remoteToggle = el("input", { type: "checkbox", id: "show-remotes" });
const scopeLabel = el("span", { class: "scope", hidden: "" });
const scopeClear = button("scope-clear", "close", "Show the Whole Repository");
const pickButton = button("pick-path", "go-to-file", "Show the History of a File or Folder…");
const followButton = button("follow", "link", "Follow the Active Editor");
const remoteLabel = el(
  "label",
  { class: "check", for: "show-remotes", title: "Show remote-tracking branches" },
  remoteToggle,
  el("span", {}, "Remote Branches"),
);
const findInput = el("input", {
  id: "find",
  type: "text",
  placeholder: "Find commits",
  spellcheck: "false",
  "aria-label": "Find commits",
});
const findCount = el("span", { class: "find-count", "aria-live": "polite" });
const findBox = el("div", { class: "find", role: "search" });
const caseToggle = button("find-case", "case-sensitive", "Match Case");
const regexToggle = button("find-regex", "regex", "Use Regular Expression");
const findPrevious = button("find-previous", "arrow-up", "Previous Match (Shift+Enter)");
const findNext = button("find-next", "arrow-down", "Next Match (Enter)");
const optionsButton = button("options", "filter", "View Options");
const fetchButton = button("fetch", "repo-fetch", "Fetch from All Remotes");
const remotesButton = button("remotes", "cloud", "Remotes…");
const refreshButton = button("refresh", "refresh", "Refresh (Ctrl/Cmd+R)");
const progress = el("div", { class: "progress", role: "progressbar", hidden: "" });
const scroller = el("main", { id: "scroller", tabindex: "-1" });
const table = el("table", { class: "commits" });
const colgroup = el("colgroup");
const head = el("thead");
const rows = el("tbody");
const footer = el("div", { class: "footer" });
const changes = el("main", { id: "changes", tabindex: "-1", hidden: "" });
const changesList = el("div", { class: "patches" });
const changesFooter = el("div", { class: "footer" });
const notice = el("div", { class: "notice", hidden: "" });
const popover = el("div", { class: "popover", hidden: "", role: "dialog" });

findBox.append(icon("search"), findInput, findCount, caseToggle, regexToggle, findPrevious, findNext);
toolbar.append(
  el(
    "div",
    { class: "toolbar-group" },
    tabs,
    repoSelect,
    branchButton,
    scopeLabel,
    pickButton,
    followButton,
    remoteLabel,
  ),
  findBox,
  el("div", { class: "toolbar-group end" }, optionsButton, fetchButton, remotesButton, refreshButton),
);
table.append(colgroup, head, rows);
scroller.append(table, footer);
changes.append(changesList, changesFooter);
document.body.append(toolbar, progress, scroller, changes, notice, popover);

// ---------------------------------------------------------------- columns

const COLUMN_TITLES: Record<"graph" | "description" | Column, string> = {
  graph: "Graph",
  description: "Description",
  date: "Date",
  author: "Author",
  commit: "Commit",
};
const visible = (): ("graph" | "description" | Column)[] =>
  (["graph", "description", "date", "author", "commit"] as const).filter((column) =>
    !state.columns.hidden.includes(column as Column)
  );

/** As wide as the widest row's graph, which is as wide as renderSCMHistoryItemGraph makes it. */
function graphWidth(): number {
  return SWIMLANE_WIDTH * (Math.max(1, ...(state.layout ?? []).map(graphColumnCount)) + 1);
}

/** What the details row leaves free on its left, for the lanes that run past it. */
function setGraphWidth(width: number): void {
  table.style.setProperty("--graph-width", `${width}px`);
}

function renderHeader(): void {
  colgroup.replaceChildren();
  const row = el("tr");
  for (const column of visible()) {
    const col = el("col", { class: column });
    const width = column === "graph" ? state.columns.widths.graph ?? graphWidth() : state.columns.widths[column];
    if (column === "graph") setGraphWidth(width!);
    if (width && column !== "description") col.style.width = `${width}px`;
    colgroup.append(col);
    const cell = el("th", { class: column, scope: "col" }, COLUMN_TITLES[column]);
    if (column !== "description") {
      const grip = el("span", { class: "grip", title: "Drag to resize" });
      grip.addEventListener("mousedown", (event) => resize(event, column, col));
      cell.append(grip);
    }
    row.append(cell);
  }
  head.replaceChildren(row);
  head.setAttribute(
    "data-vscode-context",
    context({
      webviewSection: "header",
      polyDate: !state.columns.hidden.includes("date"),
      polyAuthor: !state.columns.hidden.includes("author"),
      polyCommit: !state.columns.hidden.includes("commit"),
    }),
  );
}

function resize(event: MouseEvent, column: "graph" | Column, col: HTMLTableColElement): void {
  event.preventDefault();
  const start = event.clientX;
  const initial = col.getBoundingClientRect().width || (state.columns.widths[column] ?? 80);
  const move = (moved: MouseEvent) => {
    const width = Math.max(column === "graph" ? SWIMLANE_WIDTH * 2 : 48, Math.round(initial + moved.clientX - start));
    state.columns.widths[column] = width;
    col.style.width = `${width}px`;
    if (column === "graph") setGraphWidth(width);
  };
  const done = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", done);
    document.body.classList.remove("resizing");
    post({ type: "columns", columns: state.columns });
  };
  document.body.classList.add("resizing");
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", done);
}

// ---------------------------------------------------------------- rows

const isMerge = (commit: GraphCommit) => commit.parents.length > 1;

/** Commits HEAD reaches among those listed: what Revert and Drop make sense on. */
function ancestorsOfHead(graph: Graph): Set<string> {
  const byHash = new Map(graph.commits.map((commit) => [commit.hash, commit]));
  const reached = new Set<string>();
  const queue = graph.head ? [graph.head] : [];
  while (queue.length > 0) {
    const hash = queue.pop()!;
    if (reached.has(hash)) continue;
    reached.add(hash);
    for (const parent of byHash.get(hash)?.parents ?? []) queue.push(parent);
  }
  return reached;
}

// Numeric, so it fits its column in every locale: a long month name in some is twice as wide.
const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const FULL_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" });

function relative(seconds: number): string {
  const delta = Date.now() / 1000 - seconds;
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [31536000, "year"],
    [2592000, "month"],
    [604800, "week"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [size, unit] of units) {
    if (Math.abs(delta) >= size) return format.format(-Math.round(delta / size), unit);
  }
  return format.format(0, "second");
}

/** The reference labels of one commit, local branches first, each with its remotes folded in. */
function labels(commit: GraphCommit, graph: Graph, colour: string): HTMLElement[] {
  const found: HTMLElement[] = [];
  const remotesLeft = [...commit.remotes];
  const remoteOf = (name: string) => state.remotes.find((remote) => remote.name === name);
  const anyPr = state.remotes.some((remote) => remote.pr);
  const heads = [...commit.heads].sort((a, b) => (a === graph.headBranch ? -1 : b === graph.headBranch ? 1 : 0));
  for (const branch of heads) {
    const current = branch === graph.headBranch;
    const label = el(
      "span",
      {
        class: `ref branch${current ? " current" : ""}`,
        title: current ? `${branch} (checked out)` : `${branch} — double-click to check out`,
        "data-vscode-context": context({ webviewSection: "branch", branch, polyCurrent: current, polyPr: anyPr }),
        "data-branch": branch,
      },
      icon(current ? "check" : "git-branch"),
      el("span", { class: "name" }, branch),
    );
    // Git Graph's combined label: `main` with each remote that has `main` on this same commit.
    for (const remote of remotesLeft.filter((r) => r.name === `${r.remote}/${branch}`)) {
      remotesLeft.splice(remotesLeft.indexOf(remote), 1);
      label.append(el(
        "span",
        {
          class: "remote-part",
          title: remote.name,
          "data-vscode-context": context({
            webviewSection: "remoteBranch",
            remoteBranch: remote.name,
            remote: remote.remote,
            branch,
            polyPr: remoteOf(remote.remote)?.pr ?? false,
          }),
        },
        icon("cloud"),
        remote.remote,
      ));
    }
    label.style.setProperty("--lane", colour);
    found.push(label);
  }
  if (!graph.headBranch && commit.hash === graph.head) {
    const label = el(
      "span",
      { class: "ref detached", title: "HEAD is detached here" },
      icon("debug-disconnect"),
      "HEAD",
    );
    label.style.setProperty("--lane", colour);
    found.unshift(label);
  }
  for (const remote of remotesLeft) {
    const branch = remote.name.slice(remote.remote.length + 1);
    const isHead = branch === "HEAD";
    const label = el(
      "span",
      {
        class: `ref remote-branch${isHead ? " remote-head" : ""}`,
        title: remote.name,
        "data-vscode-context": context(
          isHead
            ? { webviewSection: "remoteHead", remoteBranch: remote.name }
            : {
              webviewSection: "remoteBranch",
              remoteBranch: remote.name,
              remote: remote.remote,
              branch,
              polyPr: remoteOf(remote.remote)?.pr ?? false,
            },
        ),
      },
      icon("cloud"),
      el("span", { class: "name" }, remote.name),
    );
    label.style.setProperty("--lane", colour);
    found.push(label);
  }
  for (const tag of commit.tags) {
    found.push(el(
      "span",
      {
        class: "ref tag",
        title: tag.annotated ? `${tag.name} (annotated)` : tag.name,
        "data-vscode-context": context({ webviewSection: "tag", tag: tag.name, polyAnnotated: tag.annotated }),
      },
      icon("tag"),
      el("span", { class: "name" }, tag.name),
    ));
  }
  if (commit.stash) {
    found.push(
      el(
        "span",
        { class: "ref stash", title: commit.stash.selector },
        icon("git-stash"),
        el("span", { class: "name" }, commit.stash.selector),
      ),
    );
  }
  return found;
}

/** What each row or section was drawn from, so the next graph redraws only what it changes. */
const drawn = new WeakMap<Element, string>();

function renderRows(): void {
  const graph = state.graph;
  if (!graph) return rows.replaceChildren();
  const ancestors = ancestorsOfHead(graph);
  const columns = visible();
  const keys = graph.commits.map((commit, index) => {
    const { kind, inputSwimlanes, outputSwimlanes } = state.layout![index];
    return JSON.stringify([
      commit,
      state.subjects[index],
      kind,
      inputSwimlanes,
      outputSwimlanes,
      ancestors.has(commit.hash),
      commit.hash === graph.head,
      commit.heads.length > 0 && graph.headBranch,
      state.remotes,
      columns,
      state.columns.muteMerges,
    ]);
  });
  const wanted = new Set(keys);
  const kept = new Map<string, HTMLElement>();
  for (const row of [...rows.children] as HTMLElement[]) {
    const key = drawn.get(row);
    if (key !== undefined && wanted.has(key)) kept.set(key, row);
    else row.remove();
  }
  let next = rows.firstElementChild;
  keys.forEach((key, index) => {
    const row = kept.get(key) ?? commitRow(index, columns, ancestors);
    drawn.set(row, key);
    row.dataset.index = String(index);
    if (row === next) next = next.nextElementSibling;
    else rows.insertBefore(row, next);
  });
  renderOpen();
}

function commitRow(index: number, columns: string[], ancestors: Set<string>): HTMLElement {
  const graph = state.graph!;
  const commit = graph.commits[index];
  const viewModel = state.layout![index];
  const colour = asCssVariable(getHistoryItemColor(viewModel));
  const uncommitted = commit.hash === UNCOMMITTED;
  const row = el("tr", {
    class: [
      "commit",
      uncommitted ? "uncommitted" : "",
      commit.stash ? "stash-row" : "",
      state.columns.muteMerges && isMerge(commit) ? "muted" : "",
      commit.hash === graph.head ? "head" : "",
    ].filter(Boolean).join(" "),
    "data-hash": commit.hash,
    tabindex: "-1",
    "data-vscode-context": context(
      uncommitted
        ? { webviewSection: "uncommitted" }
        : commit.stash
        ? { webviewSection: "stash", hash: commit.hash, selector: commit.stash.selector }
        : {
          webviewSection: "commit",
          hash: commit.hash,
          subject: commit.subject,
          parents: commit.parents,
          polyMerge: isMerge(commit),
          polyRoot: commit.parents.length === 0,
          polyHead: commit.hash === graph.head,
          polyAncestor: ancestors.has(commit.hash),
        },
    ),
  });
  for (const column of columns) {
    switch (column) {
      case "graph":
        // The kind is a class on the cell, as VS Code puts it on the
        // graph's container: the stylesheet hollows HEAD's circle by it.
        row.append(el(
          "td",
          { class: `graph ${viewModel.kind === "HEAD" ? "current" : viewModel.kind}`, "aria-hidden": "true" },
          renderSCMHistoryItemGraph(viewModel),
        ));
        break;
      case "description": {
        const subject = el("span", { class: "subject" });
        if (uncommitted) {
          subject.textContent = commit.subject;
        } else {
          subject.innerHTML = state.subjects[index] ?? "";
        }
        row.append(el("td", { class: "description" }, ...labels(commit, graph, colour), subject));
        break;
      }
      case "date": {
        const date = new Date(commit.date * 1000);
        row.append(
          el(
            "td",
            { class: "date", title: `${FULL_DATE.format(date)} (${relative(commit.date)})` },
            DATE_FORMAT.format(date),
          ),
        );
        break;
      }
      case "author":
        row.append(
          el(
            "td",
            { class: "author", title: uncommitted ? undefined : `${commit.author} <${commit.email}>` },
            uncommitted ? "*" : commit.author,
          ),
        );
        break;
      case "commit":
        row.append(
          el(
            "td",
            { class: "commit-hash", title: uncommitted ? undefined : commit.hash },
            uncommitted ? "*" : short(commit.hash),
          ),
        );
        break;
    }
  }
  return row;
}

/** The details under the open commit's row, in place of any shown before. */
function renderOpen(): void {
  rows.querySelector(".details-row")?.remove();
  const index = state.open === undefined ? -1 : state.graph!.commits.findIndex((c) => c.hash === state.open);
  if (index >= 0) rows.children[index].after(detailsRow(visible().length, state.layout![index]));
  markSelection();
}

function markSelection(): void {
  for (const row of rows.querySelectorAll<HTMLElement>("tr.commit")) {
    row.classList.toggle("selected", row.dataset.hash === state.open);
    row.classList.toggle("compared", row.dataset.hash === state.compare);
  }
}

// ---------------------------------------------------------------- details

/**
 * The open commit's details, with the lanes leaving it carried on down their
 * left, its own lane thicker -- as VS Code draws them past a commit's changed
 * files when one is expanded in its graph. The placeholder is drawn one row
 * high and stretched to the details' height: the lanes are straight there.
 */
function detailsRow(span: number, viewModel: ISCMHistoryItemViewModel): HTMLTableRowElement {
  const lanes = renderSCMHistoryGraphPlaceholder(
    viewModel.outputSwimlanes,
    viewModel.historyItem.parentIds.length > 0 ? getHistoryItemIndex(viewModel) : undefined,
  );
  lanes.classList.add("graph-placeholder");
  lanes.setAttribute("viewBox", `0 0 ${SWIMLANE_WIDTH * (viewModel.outputSwimlanes.length + 1)} ${SWIMLANE_HEIGHT}`);
  lanes.setAttribute("preserveAspectRatio", "none");
  lanes.setAttribute("aria-hidden", "true");
  const cell = el("td", { colspan: String(span) }, lanes, renderDetails());
  return el("tr", { class: "details-row" }, cell);
}

interface Folder {
  folders: Map<string, Folder>;
  files: FileEntry[];
}

function tree(files: FileEntry[]): Folder {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.newPath.split("/");
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      if (!folder.folders.has(part)) folder.folders.set(part, { folders: new Map(), files: [] });
      folder = folder.folders.get(part)!;
    }
    folder.files.push(file);
  }
  return root;
}

const TYPE_TITLES: Record<FileChange["type"], string> = {
  A: "Added",
  M: "Modified",
  D: "Deleted",
  R: "Renamed",
  U: "Untracked",
};

const listed = new WeakMap<Element, FileEntry>();

function fileRow(file: FileEntry, label: string, depth: number): HTMLElement {
  const stats = file.additions === null
    ? el("span", { class: "stats binary" }, file.type === "U" && file.additions === null ? "" : "binary")
    : el(
      "span",
      { class: "stats" },
      el("span", { class: "added" }, `+${file.additions}`),
      el("span", { class: "deleted" }, `−${file.deletions}`),
    );
  const renamed = file.type === "R"
    ? el("span", { class: "renamed-from", title: file.oldPath }, `← ${file.oldPath}`)
    : undefined;
  const item = el(
    "li",
    {
      class: `file type-${file.type}`,
      role: "treeitem",
      tabindex: "0",
      title: `${TYPE_TITLES[file.type]}: ${file.newPath}`,
      "data-vscode-context": context({
        webviewSection: "file",
        path: file.newPath,
        oldPath: file.oldPath,
        type: file.type,
        from: file.from,
        to: file.to,
        polyDeleted: file.type === "D",
      }),
    },
    el("span", { class: "badge" }, file.type),
    el("span", { class: "file-name" }, label),
    renamed,
    stats,
  );
  item.style.paddingLeft = `${8 + depth * 14}px`;
  listed.set(item, file);
  // The whole list goes with it, in the order shown here -- tree or flat,
  // collapsed folders included -- for the diff to step through.
  const open = () => {
    const shown = [...item.closest(".files")!.querySelectorAll("li.file")];
    post({ type: "open", files: shown.map((row) => listed.get(row)), index: shown.indexOf(item) });
  };
  item.addEventListener("click", open);
  item.addEventListener("keydown", (event) => {
    if (event.key === "Enter") open();
  });
  return item;
}

function renderFolder(folder: Folder, depth: number, list: HTMLElement): void {
  const names = [...folder.folders.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    // Compact folders, as Git Graph and the explorer both do: a chain of
    // folders each holding only the next is one row.
    let label = name;
    let inner = folder.folders.get(name)!;
    while (inner.files.length === 0 && inner.folders.size === 1) {
      const [next, nested] = [...inner.folders.entries()][0];
      label += `/${next}`;
      inner = nested;
    }
    const children = el("ul", { role: "group" });
    const toggle = el(
      "li",
      { class: "folder", role: "treeitem", "aria-expanded": "true", tabindex: "0", title: label },
      icon("chevron-down"),
      icon("folder-opened"),
      el("span", { class: "file-name" }, label),
    );
    toggle.style.paddingLeft = `${8 + depth * 14}px`;
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      toggle.querySelector(".codicon-chevron-down, .codicon-chevron-right")!.className = `codicon codicon-chevron-${
        open ? "down" : "right"
      }`;
      toggle.querySelector(".codicon-folder-opened, .codicon-folder")!.className = `codicon codicon-folder${
        open ? "-opened" : ""
      }`;
      children.hidden = !open;
    });
    list.append(toggle, children);
    renderFolder(inner, depth + 1, children);
  }
  for (const file of [...folder.files].sort((a, b) => a.newPath.localeCompare(b.newPath))) {
    list.append(fileRow(file, file.newPath.slice(file.newPath.lastIndexOf("/") + 1), depth));
  }
}

function renderFiles(files: FileEntry[]): HTMLElement {
  const added = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deleted = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
  const viewToggle = button(
    "file-view",
    state.columns.fileView === "tree" ? "list-flat" : "list-tree",
    state.columns.fileView === "tree" ? "View as List" : "View as Tree",
  );
  viewToggle.addEventListener("click", () => {
    state.columns.fileView = state.columns.fileView === "tree" ? "list" : "tree";
    post({ type: "columns", columns: state.columns });
    rerenderDetails();
  });
  const list = el("ul", { class: "files", role: "tree", "aria-label": "Changed files" });
  if (state.columns.fileView === "tree") {
    renderFolder(tree(files), 0, list);
  } else {
    for (const file of files) list.append(fileRow(file, file.newPath, 0));
  }
  return el(
    "section",
    { class: "files-pane" },
    el(
      "div",
      { class: "pane-header" },
      el("span", {}, `${files.length} ${files.length === 1 ? "file" : "files"} changed`),
      el(
        "span",
        { class: "stats" },
        el("span", { class: "added" }, `+${added}`),
        el("span", { class: "deleted" }, `−${deleted}`),
      ),
      el("span", { class: "spacer" }),
      viewToggle,
    ),
    files.length > 0 ? list : el("p", { class: "empty" }, "No files changed"),
  );
}

function person(name: string, email: string, date: number): HTMLElement {
  return el(
    "span",
    {},
    el("span", { class: "person", title: email }, name),
    " ",
    el("span", { class: "email" }, `<${email}>`),
    el(
      "span",
      { class: "when", title: FULL_DATE.format(new Date(date * 1000)) },
      ` · ${DATE_FORMAT.format(new Date(date * 1000))} (${relative(date)})`,
    ),
  );
}

function hashLink(hash: string): HTMLElement {
  const link = el("a", { href: "#", class: "hash-link", title: `Show ${hash}` }, short(hash));
  link.addEventListener("click", (event) => {
    event.preventDefault();
    select(hash, false);
  });
  return link;
}

function renderDetails(): HTMLElement {
  const details = state.details;
  const graph = state.graph!;
  const commit = graph.commits.find((c) => c.hash === state.open);
  const close = button("close-details", "close", "Close (Escape)");
  close.addEventListener("click", () => select(undefined, false));
  const [from, to] = state.compare ? compared() : [];
  const title = from && to
    ? el(
      "span",
      {},
      "Changes from ",
      el("code", {}, compareLabel(from)),
      " ",
      icon("arrow-right"),
      " ",
      el("code", {}, compareLabel(to)),
    )
    : state.open === UNCOMMITTED
    ? el("span", {}, "Uncommitted Changes")
    : commit?.stash
    ? el("span", {}, "Stash ", el("code", {}, commit.stash.selector))
    : el("span", {}, "Commit ", el("code", {}, short(state.open!)));
  const container = el(
    "div",
    { class: "details", role: "region", "aria-label": "Commit details" },
    el(
      "div",
      { class: "details-header" },
      title,
      el("span", { class: "spacer" }),
      state.compare ? undefined : el("span", { class: "hint" }, "Ctrl/Cmd+click another commit to compare"),
      close,
    ),
  );
  if (!details || details.loading) {
    container.append(el("div", { class: "details-body loading" }, icon("loading"), " Loading…"));
    return container;
  }
  if (details.error) {
    container.append(el("div", { class: "details-body error" }, icon("error"), ` ${details.error}`));
    return container;
  }
  const body = el("div", { class: "details-body" });
  if (details.details && !state.compare) {
    const d = details.details;
    const message = el("div", { class: "message" });
    message.innerHTML = details.message ?? "";
    const meta = el(
      "dl",
      { class: "meta" },
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", { class: "selectable" }, d.hash)),
      el("dt", {}, d.parents.length > 1 ? "Parents" : "Parent"),
      el(
        "dd",
        {},
        ...(d.parents.length ? d.parents.flatMap((parent, i) => [i > 0 ? ", " : "", hashLink(parent)]) : ["None"]),
      ),
      el("dt", {}, "Author"),
      el("dd", {}, person(d.author, d.authorEmail, d.authorDate)),
      ...(d.committer !== d.author || d.committerEmail !== d.authorEmail || d.committerDate !== d.authorDate
        ? [el("dt", {}, "Committer"), el("dd", {}, person(d.committer, d.committerEmail, d.committerDate))]
        : []),
    );
    body.append(el("section", { class: "summary-pane" }, message, meta));
  }
  body.append(renderFiles(details.files ?? []));
  container.append(body);
  return container;
}

const compareLabel = (hash: string) => (hash === UNCOMMITTED ? "Working Tree" : short(hash));

function rerenderDetails(): void {
  rows.querySelector(".details-row .details")?.replaceWith(renderDetails());
}

/**
 * Opens a commit's details, or closes them with `undefined`. With `compare`
 * it is the second commit of a comparison with the one already open, as a
 * Ctrl/Cmd+click makes it.
 */
function select(hash: string | undefined, compare: boolean): void {
  const graph = state.graph;
  if (!graph) return;
  if (compare && state.open && hash && hash !== state.open) {
    state.compare = hash === state.compare ? undefined : hash;
  } else {
    if (hash === state.open && !state.compare) hash = undefined;
    state.open = hash;
    state.compare = undefined;
  }
  state.details = state.open ? { hash: state.open, loading: true } : undefined;
  renderOpen();
  if (!state.open) return;
  request();
  const row = rows.querySelector<HTMLElement>(`tr.commit[data-hash="${CSS.escape(state.open)}"]`);
  row?.focus({ preventScroll: true });
  // Keep the open row and as much of its details as fit in view.
  const details = rows.querySelector<HTMLElement>(".details-row");
  if (row && details) {
    const top = row.offsetTop + table.offsetTop - head.offsetHeight;
    const bottom = details.offsetTop + table.offsetTop + details.offsetHeight;
    if (top < scroller.scrollTop || bottom > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = Math.max(0, Math.min(top - ROW * 2, bottom - scroller.clientHeight + ROW));
    }
  }
}

/**
 * The two commits compared, older first, as a diff reads: the list is newest
 * first, and the uncommitted changes, always first, are only ever the newer side.
 */
function compared(): [string, string] {
  const [open, other] = [state.open!, state.compare!];
  const index = (hash: string) => state.graph!.commits.findIndex((c) => c.hash === hash);
  return index(open) > index(other) ? [open, other] : [other, open];
}

/** Asks for what the open details show: one commit's, or the open one compared with another. */
function request(): void {
  const graph = state.graph!;
  const open = state.open!;
  if (state.compare) {
    const [from, to] = compared();
    post({ type: "compare", from, to });
  } else {
    const stash = graph.commits.find((c) => c.hash === open)?.stash;
    post({ type: "details", hash: open, stash: stash && { base: stash.base, untracked: stash.untracked } });
  }
}

// ---------------------------------------------------------------- changes

/** Commits (by hash) and files (by hash and path) folded shut; a new path starts with all open. */
const folded = new Set<string>();

/** What a file's diff is opened with, the same as a commit's file list sends. */
const entryOf = ({ lines: _lines, omitted: _omitted, ...file }: PatchEntry): FileEntry => file;

/**
 * A diff's lines with the line numbers each side gives them, read off the
 * hunk headers: what `git log -p` prints, laid out as the diff editor would.
 */
function hunkLines(lines: string[]): HTMLElement {
  const body = el("div", { class: "hunks" });
  body.style.setProperty("--lines", String(lines.length));
  let before = 0;
  let after = 0;
  for (const line of lines) {
    let kind = "context";
    let left = "";
    let right = "";
    if (line.startsWith("@@")) {
      const found = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (found) [before, after] = [Number(found[1]), Number(found[2])];
      kind = "hunk";
    } else if (line[0] === "+") {
      kind = "add";
      right = String(after++);
    } else if (line[0] === "-") {
      kind = "del";
      left = String(before++);
    } else if (line[0] === "\\") {
      kind = "meta";
    } else {
      left = String(before++);
      right = String(after++);
    }
    body.append(el(
      "div",
      { class: `line ${kind}` },
      el("span", { class: "ln" }, left),
      el("span", { class: "ln" }, right),
      el("span", { class: "code" }, kind === "hunk" || kind === "meta" ? line : line.slice(1)),
    ));
  }
  return body;
}

/** What the host answered for a file through difftastic or delta. */
type Rendered =
  | { viewer: "difftastic"; view: DifftView; error?: undefined }
  | { viewer: "delta"; ansi: string; error?: undefined }
  | { viewer: DiffViewer; error: string };

/** Answers by file (`key` and path), kept so folding a file or a later page does not run the tool again. */
const rendered = new Map<string, Rendered>();
/** The body each asked-for file is drawn into, replaced when its answer comes. */
const viewerBodies = new Map<string, { body: HTMLElement; file: PatchEntry; openDiff: () => void }>();
const asked = new Set<string>();

/**
 * Asks for a file only as it comes near the screen: each answer is a process
 * on the host, and a page of history is dozens of files.
 */
const nearScreen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const body = entry.target as HTMLElement;
    nearScreen.unobserve(body);
    const id = body.dataset.render!;
    const shown = viewerBodies.get(id);
    if (!shown || asked.has(id) || rendered.has(id)) continue;
    asked.add(id);
    post({ type: "render", id, file: shown.file, columns: columnsFor(body) });
  }
}, { rootMargin: "600px" });

/** How many characters of the editor font fit across `node`, for delta's `--width`. */
function columnsFor(node: HTMLElement): number {
  const probe = el("span", { class: "measure" }, "0".repeat(100));
  node.append(probe);
  const width = probe.getBoundingClientRect().width / 100;
  probe.remove();
  return width > 0 ? Math.floor((node.clientWidth - 24) / width) : 120;
}

function difftBody(view: DifftView, openDiff: () => void): HTMLElement {
  const body = el("div", { class: "hunks difft" });
  const side = (line: DifftView["hunks"][number][number]["left"], kind: "del" | "add") => {
    if (!line) return [el("span", { class: "ln" }), el("span", { class: "code empty" })];
    const changed = line.runs.some(([, highlight]) => highlight);
    const code = el("span", { class: `code${changed ? ` ${kind}` : ""}` });
    for (const [text, highlight] of line.runs) {
      code.append(highlight ? el("span", { class: `novel hl-${highlight}` }, text) : text);
    }
    return [el("span", { class: "ln" }, String(line.n)), code];
  };
  view.hunks.forEach((hunk, i) => {
    if (i > 0) body.append(el("div", { class: "difft-gap", "aria-hidden": "true" }, "⋯"));
    for (const row of hunk) {
      body.append(el("div", { class: "drow" }, ...side(row.left, "del"), ...side(row.right, "add")));
    }
  });
  if (view.hunks.length === 0) {
    body.append(
      el(
        "p",
        { class: "patch-note" },
        `difftastic found no change to the ${view.language} syntax: only formatting or whitespace differs.`,
      ),
    );
  }
  if (view.omitted > 0) {
    const rest = el("button", { class: "text-button" }, `${view.omitted} more rows — Open Changes`);
    rest.addEventListener("click", openDiff);
    body.append(el("div", { class: "patch-note" }, rest));
  }
  return body;
}

/** Styles go through the CSSOM: the page's CSP refuses `style` attributes. */
function styled(text: string, style: AnsiStyle): Node {
  if (Object.values(style).every((value) => value === undefined)) return document.createTextNode(text);
  const span = el("span", {}, text);
  const fg = style.inverse ? style.bg ?? "var(--vscode-editor-background)" : style.fg;
  const bg = style.inverse ? style.fg ?? "var(--vscode-editor-foreground)" : style.bg;
  if (fg) span.style.color = fg;
  if (bg) span.style.background = bg;
  if (style.bold) span.style.fontWeight = "bold";
  if (style.dim) span.style.opacity = "0.6";
  if (style.italic) span.style.fontStyle = "italic";
  if (style.underline) span.style.textDecoration = "underline";
  return span;
}

function deltaBody(ansi: string): HTMLElement {
  const body = el("div", { class: "hunks delta" });
  for (const line of ansiLines(ansi)) {
    body.append(
      el("div", { class: "aline" }, ...line.map(([text, style]) => styled(text, style)), line.length ? undefined : " "),
    );
  }
  return body;
}

/**
 * A file's diff through the chosen viewer: its answer once there is one, and
 * git's diff until then -- or for good, with the reason, when the tool failed.
 */
function viewerBody(id: string, file: PatchEntry, openDiff: () => void): HTMLElement {
  const answer = rendered.get(id);
  if (answer && "view" in answer) return difftBody(answer.view, openDiff);
  if (answer && "ansi" in answer) return deltaBody(answer.ansi);
  const body = el("div", { class: "viewer-pending", "data-render": id });
  if (answer?.error) body.append(el("div", { class: "viewer-error" }, icon("warning"), el("span", {}, answer.error)));
  body.append(hunkLines(file.lines));
  viewerBodies.set(id, { body, file, openDiff });
  if (!answer) nearScreen.observe(body);
  return body;
}

function filePatch(key: string, files: PatchEntry[], index: number): HTMLElement {
  const file = files[index];
  const id = `${key}\n${file.newPath}`;
  const open = !folded.has(id);
  const openDiff = () => post({ type: "open", files: files.map(entryOf), index });
  const diffButton = button("", "diff", "Open Changes");
  diffButton.removeAttribute("id");
  diffButton.addEventListener("click", (event) => {
    event.stopPropagation();
    openDiff();
  });
  const header = el(
    "div",
    {
      class: `patch-file-header type-${file.type}`,
      role: "button",
      tabindex: "0",
      "aria-expanded": String(open),
      title: `${TYPE_TITLES[file.type]}: ${file.newPath}`,
      "data-vscode-context": context({
        webviewSection: "file",
        path: file.newPath,
        oldPath: file.oldPath,
        type: file.type,
        from: file.from,
        to: file.to,
        polyDeleted: file.type === "D",
      }),
    },
    icon(open ? "chevron-down" : "chevron-right"),
    el("span", { class: "badge" }, file.type),
    el("span", { class: "file-name" }, file.newPath),
    file.type === "R" ? el("span", { class: "renamed-from", title: file.oldPath }, `← ${file.oldPath}`) : undefined,
    file.additions === null
      ? el("span", { class: "stats binary" }, "binary")
      : el(
        "span",
        { class: "stats" },
        el("span", { class: "added" }, `+${file.additions}`),
        el("span", { class: "deleted" }, `−${file.deletions}`),
      ),
    diffButton,
  );
  const node = el("div", { class: "patch-file" }, header);
  const toggle = () => {
    if (folded.has(id)) folded.delete(id);
    else folded.add(id);
    node.replaceWith(filePatch(key, files, index));
  };
  header.addEventListener("click", toggle);
  header.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  });
  if (!open) return node;
  // A binary file has nothing either tool could show; git's note says what there is.
  const viewer = state.diffViewer !== "builtin" && file.additions !== null && file.lines.length > 0;
  if (viewer) {
    node.append(viewerBody(id, file, openDiff));
  } else if (file.lines.length > 0) {
    node.append(hunkLines(file.lines));
  } else {
    node.append(el(
      "p",
      { class: "patch-note" },
      file.additions === null ? "Binary file" : file.type === "R" ? "Renamed, content unchanged" : "Mode changed only",
    ));
  }
  if (file.omitted > 0 && !(viewer && rendered.get(id)?.viewer === "difftastic")) {
    const rest = el("button", { class: "text-button" }, `${file.omitted} more lines — Open Changes`);
    rest.addEventListener("click", openDiff);
    node.append(el("div", { class: "patch-note git-cut" }, rest));
  }
  return node;
}

/** One commit, or the uncommitted changes, with each of its files' diffs under it. */
function patchSection(
  key: string,
  title: Node,
  meta: Node[],
  menu: Record<string, unknown>,
  files: PatchEntry[],
): HTMLElement {
  const open = !folded.has(key);
  const header = el(
    "div",
    {
      class: "patch-commit-header",
      role: "button",
      tabindex: "0",
      "aria-expanded": String(open),
      "data-vscode-context": context(menu),
    },
    icon(open ? "chevron-down" : "chevron-right"),
    title,
    el("span", { class: "spacer" }),
    ...meta,
  );
  const section = el("section", { class: "patch-commit" }, header);
  drawn.set(section, JSON.stringify(menu));
  const toggle = () => {
    if (folded.has(key)) folded.delete(key);
    else folded.add(key);
    section.replaceWith(patchSection(key, title, meta, menu, files));
  };
  header.addEventListener("click", (event) => {
    if (!(event.target as HTMLElement).closest("a, .selectable")) toggle();
  });
  header.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  });
  if (open) files.forEach((_, index) => section.append(filePatch(key, files, index)));
  return section;
}

// Only HEAD's history is read here, so every commit is one HEAD reaches.
const commitMenu = (commit: PatchCommit, head: string) => ({
  webviewSection: "commit",
  hash: commit.hash,
  subject: commit.subject,
  parents: commit.parents,
  polyMerge: commit.parents.length > 1,
  polyRoot: commit.parents.length === 0,
  polyHead: commit.hash === head,
  polyAncestor: true,
});

function commitPatches(commit: PatchCommit, subject: string, menu: Record<string, unknown>): HTMLElement {
  const date = new Date(commit.date * 1000);
  const title = el("span", { class: "subject" });
  title.innerHTML = subject;
  return patchSection(
    commit.hash,
    title,
    [
      el("span", { class: "person", title: `${commit.author} <${commit.email}>` }, commit.author),
      el(
        "span",
        { class: "when", title: `${FULL_DATE.format(date)} (${relative(commit.date)})` },
        DATE_FORMAT.format(date),
      ),
      el("code", { class: "selectable", title: commit.hash }, short(commit.hash)),
    ],
    menu,
    commit.files.map((file) => ({ ...file, from: commit.parents[0] ?? "", to: commit.hash })),
  );
}

let morePatches: IntersectionObserver | undefined;

/** The Changes tab, all of it, or with `from` only the commits after those already drawn. */
function renderChanges(from = 0): void {
  const patches = state.patches;
  morePatches?.disconnect();
  changesFooter.replaceChildren();
  // A commit's diff never changes, so a refresh draws only the commits new to the list.
  const kept = new Map<string, Element>();
  if (from === 0) {
    for (const section of changesList.querySelectorAll(":scope > .patch-commit")) {
      kept.set(drawn.get(section)!, section);
    }
    changesList.replaceChildren();
  }
  if (!patches) {
    changesList.append(el("div", { class: "notice" }, icon("loading"), el("span", {}, "Loading…")));
    return;
  }
  if (patches.error) {
    changesList.append(el("div", { class: "notice error" }, icon("error"), el("span", {}, patches.error)));
    return;
  }
  if (from === 0 && patches.uncommitted.length > 0) {
    changesList.append(patchSection(
      UNCOMMITTED,
      el("span", { class: "subject uncommitted" }, "Uncommitted Changes"),
      [],
      { webviewSection: "uncommitted" },
      patches.uncommitted.map((file) => ({ ...file, from: file.type === "A" ? "" : "HEAD", to: UNCOMMITTED })),
    ));
  }
  for (let i = from; i < patches.commits.length; i++) {
    const commit = patches.commits[i];
    const menu = commitMenu(commit, patches.head);
    changesList.append(
      kept.get(JSON.stringify(menu)) ?? commitPatches(commit, patches.subjects[i] ?? "", menu),
    );
  }
  for (const [id, { body }] of viewerBodies) {
    if (!body.isConnected) viewerBodies.delete(id);
  }
  if (patches.commits.length === 0 && patches.uncommitted.length === 0) {
    changesList.append(el(
      "div",
      { class: "notice" },
      icon("info"),
      el("span", {}, state.scope ? `No commits change ${state.scope.path}.` : "No commits yet."),
    ));
  }
  if (!patches.more) return;
  const load = el("button", { class: "text-button" }, "Load More Commits");
  load.addEventListener("click", () => requestMorePatches());
  changesFooter.append(load);
  morePatches = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) requestMorePatches();
  }, { root: changes, rootMargin: "400px" });
  morePatches.observe(changesFooter);
}

function requestMorePatches(): void {
  if (state.waitingForPatches) return;
  state.waitingForPatches = true;
  changesFooter.replaceChildren(el("span", { class: "loading-more" }, icon("loading"), " Loading more commits…"));
  post({ type: "morePatches" });
}

function showTab(tab: Tab): void {
  if (tab === state.tab) return;
  state.tab = tab;
  closePopover();
  post({ type: "tab", tab });
  arrange();
  if (tab === "changes") renderChanges();
}

graphTab.addEventListener("click", () => showTab("graph"));
changesTab.addEventListener("click", () => showTab("changes"));
pickButton.addEventListener("click", () => post({ type: "pickPath" }));
followButton.addEventListener("click", () => post({ type: "follow", on: !state.follow }));

// ---------------------------------------------------------------- find

function findMatches(): void {
  const graph = state.graph;
  const { query, caseSensitive, regex } = state.find;
  state.find.matches = [];
  findInput.classList.remove("invalid");
  if (graph && query) {
    let test: (text: string) => boolean;
    try {
      const pattern = new RegExp(
        regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        caseSensitive ? "" : "i",
      );
      test = (text) => pattern.test(text);
    } catch {
      findInput.classList.add("invalid");
      test = () => false;
    }
    graph.commits.forEach((commit, index) => {
      if (commit.hash === UNCOMMITTED) return;
      const fields = [
        commit.subject,
        commit.author,
        commit.email,
        ...commit.heads,
        ...commit.remotes.map((r) => r.name),
        ...commit.tags.map((t) => t.name),
      ];
      if (fields.some(test) || commit.hash.toLowerCase().startsWith(query.toLowerCase())) {
        state.find.matches.push(index);
      }
    });
  }
  if (state.find.current >= state.find.matches.length) state.find.current = state.find.matches.length - 1;
  if (state.find.current < 0 && state.find.matches.length > 0) state.find.current = 0;
  showMatches(false);
}

function showMatches(scroll: boolean): void {
  const { matches, current, query } = state.find;
  const current_ = matches[current];
  const matched = new Set(matches);
  for (const row of rows.querySelectorAll<HTMLElement>("tr.commit")) {
    const index = Number(row.dataset.index);
    row.classList.toggle("match", matched.has(index));
    row.classList.toggle("current-match", index === current_);
  }
  findCount.textContent = !query ? "" : matches.length === 0 ? "No results" : `${current + 1} of ${matches.length}`;
  findCount.classList.toggle("none", Boolean(query) && matches.length === 0);
  if (scroll && current_ !== undefined) {
    rows.querySelector<HTMLElement>(`tr.commit[data-index="${current_}"]`)?.scrollIntoView({ block: "center" });
  }
}

function step(direction: 1 | -1): void {
  const count = state.find.matches.length;
  if (count === 0) return;
  state.find.current = (state.find.current + direction + count) % count;
  showMatches(true);
}

findInput.addEventListener("input", () => {
  state.find.query = findInput.value;
  state.find.current = 0;
  findMatches();
  showMatches(true);
});
findInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  } else if (event.key === "Escape") {
    // Only the find box's: the open details stay open.
    event.stopPropagation();
    findInput.value = "";
    state.find.query = "";
    findMatches();
    findInput.blur();
  }
});
for (const [toggle, key] of [[caseToggle, "caseSensitive"], [regexToggle, "regex"]] as const) {
  toggle.addEventListener("click", () => {
    state.find[key] = !state.find[key];
    toggle.classList.toggle("on", state.find[key]);
    toggle.setAttribute("aria-pressed", String(state.find[key]));
    findMatches();
  });
}
findPrevious.addEventListener("click", () => step(-1));
findNext.addEventListener("click", () => step(1));

// ---------------------------------------------------------------- toolbar

function renderToolbar(): void {
  repoSelect.replaceChildren(
    ...state.repos.map((repo) =>
      el("option", { value: repo, selected: repo === state.repo ? "" : undefined }, repo.split(/[/\\]/).pop() ?? repo)
    ),
  );
  repoSelect.title = state.repo ?? "";
  repoSelect.hidden = state.repos.length <= 1;
  const view = state.view;
  const chosen = view?.branches ?? [];
  const name = (branch: string) => branch.replace(/^remotes\//, "");
  branchButton.replaceChildren(
    icon("git-branch"),
    el(
      "span",
      { class: "label" },
      chosen.length === 0 ? "All Branches" : chosen.length === 1 ? name(chosen[0]) : `${chosen.length} Branches`,
    ),
    icon("chevron-down"),
  );
  const scope = state.scope;
  scopeLabel.hidden = !scope;
  if (scope) {
    scopeLabel.replaceChildren(
      icon(scope.folder ? "folder" : "file"),
      el("span", { class: "label", title: scope.path }, scope.path),
      scopeClear,
    );
  }
  remoteToggle.checked = view?.showRemoteBranches ?? true;
  const hasRemotes = state.remotes.length > 0;
  fetchButton.hidden = !hasRemotes || !state.git;
  remotesButton.hidden = !state.git;
  document.body.setAttribute(
    "data-vscode-context",
    context({
      repo: state.repo,
      polyRemotes: hasRemotes,
      polyDiffTool: state.diffTool,
      polyGit: state.git,
    }),
  );
}

repoSelect.addEventListener("change", () => post({ type: "repo", repo: repoSelect.value }));
remoteToggle.addEventListener(
  "change",
  () => state.view && post({ type: "view", view: { ...state.view, showRemoteBranches: remoteToggle.checked } }),
);
fetchButton.addEventListener("click", () => post({ type: "fetch" }));
remotesButton.addEventListener("click", () => post({ type: "remotes" }));
refreshButton.addEventListener("click", () => post({ type: "refresh" }));
scopeClear.addEventListener("click", () => post({ type: "scope" }));

function openPopover(anchor: HTMLElement, content: HTMLElement): void {
  if (!popover.hidden && popover.dataset.for === anchor.id) {
    closePopover();
    return;
  }
  popover.replaceChildren(content);
  popover.dataset.for = anchor.id;
  popover.hidden = false;
  const box = anchor.getBoundingClientRect();
  popover.style.top = `${box.bottom + 4}px`;
  popover.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - popover.offsetWidth - 4))}px`;
  anchor.setAttribute("aria-expanded", "true");
  content.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
}

function closePopover(): void {
  if (popover.hidden) return;
  document.getElementById(popover.dataset.for ?? "")?.setAttribute("aria-expanded", "false");
  popover.hidden = true;
}

document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  if (
    !popover.hidden && !popover.contains(target)
    && !document.getElementById(popover.dataset.for ?? "")?.contains(target)
  ) closePopover();
});

branchButton.addEventListener("click", () => {
  const graph = state.graph;
  const view = state.view;
  if (!graph || !view) return;
  const filter = el("input", {
    type: "text",
    placeholder: "Filter branches",
    class: "popover-filter",
    spellcheck: "false",
    "aria-label": "Filter branches",
  });
  const list = el("ul", { class: "choices", role: "listbox", "aria-multiselectable": "true" });
  const chosen = new Set(view.branches);
  const apply = () => post({ type: "view", view: { ...view, branches: [...chosen] } });
  const option = (label: string, checked: boolean, onChange: (on: boolean) => void, iconName?: string) => {
    const box = el("input", { type: "checkbox" });
    box.checked = checked;
    box.addEventListener("change", () => onChange(box.checked));
    return el(
      "li",
      { role: "option", "data-label": label.toLowerCase() },
      el("label", {}, box, iconName ? icon(iconName) : undefined, el("span", {}, label)),
    );
  };
  list.append(option("Show All", chosen.size === 0, (on) => {
    if (on) {
      chosen.clear();
      apply();
      closePopover();
    }
  }));
  for (const branch of graph.branches) {
    const remote = branch.startsWith("remotes/");
    list.append(option(remote ? branch.slice("remotes/".length) : branch, chosen.has(branch), (on) => {
      if (on) chosen.add(branch);
      else chosen.delete(branch);
      apply();
    }, remote ? "cloud" : "git-branch"));
  }
  filter.addEventListener("input", () => {
    const text = filter.value.toLowerCase();
    for (const item of list.querySelectorAll<HTMLElement>("li")) {
      item.hidden = !(item.dataset.label ?? "").includes(text);
    }
  });
  openPopover(branchButton, el("div", { class: "branch-popover" }, filter, list));
});

optionsButton.addEventListener("click", () => {
  const view = state.view;
  if (!view) return;
  const update = (change: Partial<ViewOptions>) => post({ type: "view", view: { ...view, ...change } });
  const check = (label: string, checked: boolean, onChange: (on: boolean) => void) => {
    const box = el("input", { type: "checkbox" });
    box.checked = checked;
    box.addEventListener("change", () => onChange(box.checked));
    return el("label", { class: "option" }, box, el("span", {}, label));
  };
  const order = (label: string, value: ViewOptions["order"]) => {
    const radio = el("input", { type: "radio", name: "order" });
    radio.checked = view.order === value;
    radio.addEventListener("change", () => update({ order: value }));
    return el("label", { class: "option" }, radio, el("span", {}, label));
  };
  openPopover(
    optionsButton,
    el(
      "div",
      { class: "options-popover" },
      el("div", { class: "popover-title" }, "Show"),
      check("Tags", view.showTags, (on) => update({ showTags: on })),
      check("Stashes", view.showStashes, (on) => update({ showStashes: on })),
      check("Uncommitted Changes", view.showUncommitted, (on) => update({ showUncommitted: on })),
      check("Only First Parents", view.firstParent, (on) => update({ firstParent: on })),
      check("Merge Commits Muted", state.columns.muteMerges, (on) => {
        state.columns.muteMerges = on;
        post({ type: "columns", columns: state.columns });
        renderRows();
      }),
      el("div", { class: "popover-title" }, "Order"),
      order("Commit Date", "date"),
      order("Author Date", "author-date"),
      order("Topological", "topo"),
    ),
  );
});

// ---------------------------------------------------------------- table events

rows.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest(".details-row") || target.closest("a")) return;
  const row = target.closest<HTMLElement>("tr.commit");
  if (row) select(row.dataset.hash, event.ctrlKey || event.metaKey);
});
rows.addEventListener("dblclick", (event) => {
  const label = (event.target as HTMLElement).closest<HTMLElement>(".ref.branch:not(.current)");
  if (label?.dataset.branch && state.git) post({ type: "checkout", branch: label.dataset.branch });
});

document.addEventListener("keydown", (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && key === "r") {
    event.preventDefault();
    post({ type: "refresh" });
    return;
  }
  // The rest move about the graph, which the Changes tab does not show.
  if (state.tab !== "graph") {
    if (event.key === "Escape") closePopover();
    return;
  }
  if (mod && key === "f") {
    event.preventDefault();
    findInput.focus();
    findInput.select();
  } else if (mod && key === "h") {
    event.preventDefault();
    const head = state.graph?.head;
    if (head) rows.querySelector<HTMLElement>(`tr.commit[data-hash="${head}"]`)?.scrollIntoView({ block: "center" });
  } else if (mod && key === "s") {
    // Each press moves to the next stash, as Git Graph's shortcut does.
    event.preventDefault();
    const stashes = [...rows.querySelectorAll<HTMLElement>("tr.stash-row")];
    if (stashes.length === 0) return;
    const after = stashes.find((row) => row.offsetTop > scroller.scrollTop + scroller.clientHeight / 2) ?? stashes[0];
    after.scrollIntoView({ block: "center" });
  } else if (event.key === "Escape") {
    if (!popover.hidden) closePopover();
    else if (state.open) select(undefined, false);
  } else if (
    (event.key === "ArrowDown" || event.key === "ArrowUp") && state.open
    && !(event.target as HTMLElement).closest("input, select, .files, .popover")
  ) {
    event.preventDefault();
    const commits = state.graph!.commits;
    const at = commits.findIndex((c) => c.hash === state.open);
    const next = commits[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) select(next.hash, false);
  }
});

let more: IntersectionObserver | undefined;
function renderFooter(): void {
  footer.replaceChildren();
  more?.disconnect();
  const graph = state.graph;
  if (!graph?.more) return;
  const load = el("button", { class: "text-button" }, "Load More Commits");
  load.addEventListener("click", () => requestMore());
  footer.append(load);
  // Git Graph loads more on its own once the end comes into view.
  more = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) requestMore();
  }, { root: scroller, rootMargin: "200px" });
  more.observe(footer);
}
function requestMore(): void {
  if (state.waitingForMore) return;
  state.waitingForMore = true;
  footer.replaceChildren(el("span", { class: "loading-more" }, icon("loading"), " Loading more commits…"));
  post({ type: "more" });
}

let shownNotice: { text: string; error: boolean } | undefined;

function showNotice(text: string | undefined, error = false): void {
  shownNotice = text === undefined ? undefined : { text, error };
  arrange();
}

/**
 * Which tab shows, and the toolbar for it: the branch filter, find and the
 * view options only shape the graph. The Changes tab draws its own empty
 * state, so it shows only the notices that are errors.
 */
function arrange(): void {
  const onGraph = state.tab === "graph";
  const shown = shownNotice && (onGraph || shownNotice.error) ? shownNotice : undefined;
  notice.hidden = !shown;
  notice.classList.toggle("error", shown?.error ?? false);
  notice.replaceChildren(...shown ? [icon(shown.error ? "error" : "info"), el("span", {}, shown.text)] : []);
  scroller.hidden = !onGraph || (shown !== undefined && !state.graph?.commits.length);
  changes.hidden = onGraph || shown !== undefined;
  for (const node of [branchButton, remoteLabel, findBox, optionsButton]) node.hidden = !onGraph;
  // A pathspec is what `poly git` cannot read, so none of this shows without git.
  for (const node of [tabs, pickButton, followButton]) node.hidden = !state.git;
  for (const [node, tab] of [[graphTab, "graph"], [changesTab, "changes"]] as const) {
    node.classList.toggle("selected", state.tab === tab);
    node.setAttribute("aria-selected", String(state.tab === tab));
  }
  followButton.classList.toggle("on", state.follow);
  followButton.setAttribute("aria-pressed", String(state.follow));
}

// ---------------------------------------------------------------- messages

function forgetRendered(which: (id: string) => boolean): void {
  for (const id of [...rendered.keys(), ...asked]) {
    if (which(id)) {
      rendered.delete(id);
      asked.delete(id);
    }
  }
}

window.addEventListener("message", (event: MessageEvent) => {
  const message = event.data as { type: string; [key: string]: unknown };
  switch (message.type) {
    case "busy":
      progress.hidden = !message.on;
      return;
    case "repos":
      state.repos = message.repos as string[];
      renderToolbar();
      return;
    case "error":
      progress.hidden = true;
      state.waitingForMore = false;
      showNotice(message.message as string, true);
      return;
    case "graph": {
      progress.hidden = true;
      state.waitingForMore = false;
      const scope = message.scope as Scope | undefined;
      // A new path is a new list: what was open and where it was scrolled to
      // belong to the old one.
      const changedRepo = message.repo !== state.repo || scope?.path !== state.scope?.path;
      state.scope = scope;
      state.repos = message.repos as string[];
      state.repo = message.repo as string | undefined;
      if (!state.repo) {
        state.graph = undefined;
        renderToolbar();
        rows.replaceChildren();
        showNotice("No Git repository is open in this window. Open a folder that has one, or run git init.");
        return;
      }
      state.view = message.view as ViewOptions;
      state.graph = message.graph as Graph;
      state.subjects = message.subjects as string[];
      state.remotes = message.remotes as Remote[];
      state.diffTool = message.diffTool as boolean;
      state.git = message.git as boolean;
      state.tab = message.tab as Tab;
      state.follow = message.follow as boolean;
      if (changedRepo) {
        state.patches = undefined;
        state.waitingForPatches = false;
        folded.clear();
        changes.scrollTop = 0;
        if (state.tab === "changes") renderChanges();
      }
      if (message.columns) state.columns = { ...state.columns, ...message.columns as Partial<Columns> };
      state.layout = layout(state.graph.commits, state.view.firstParent, state.graph.head);
      if (changedRepo || !state.graph.commits.some((c) => c.hash === state.open)) {
        state.open = undefined;
        state.compare = undefined;
        state.details = undefined;
      }
      if (changedRepo) scroller.scrollTop = 0;
      renderToolbar();
      renderHeader();
      renderRows();
      showNotice(
        state.graph.commits.length === 0
          ? state.scope ? `No commits change ${state.scope.path}.` : "No commits yet."
          : state.git
          ? undefined
          : "Read-only: git was not found, so poly reads this history and nothing here can change it. Install git, or point git.path at it, then reload the window.",
      );
      renderFooter();
      findMatches();
      // A refresh keeps an open commit open, its details shown until they are
      // read again: a checkout changes the uncommitted changes, an amend the files.
      if (state.compare && !state.graph.commits.some((c) => c.hash === state.compare)) {
        state.compare = undefined;
        state.details = { hash: state.open!, loading: true };
        rerenderDetails();
      }
      if (state.open) request();
      return;
    }
    case "patches": {
      const skip = message.skip as number;
      state.waitingForPatches = false;
      if (message.error) {
        state.patches = {
          head: "",
          uncommitted: [],
          commits: [],
          subjects: [],
          more: false,
          error: message.error as string,
        };
        renderChanges();
        return;
      }
      state.diffViewer = message.diffViewer as DiffViewer;
      // A commit's diff never changes; the uncommitted one does with every save.
      if (skip === 0) forgetRendered((id) => id.startsWith(`${UNCOMMITTED}\n`));
      const page = {
        head: message.head as string,
        uncommitted: message.uncommitted as FilePatch[],
        commits: message.commits as PatchCommit[],
        subjects: message.subjects as string[],
        more: message.more as boolean,
      };
      // A later page adds to what is drawn; the first, as after a refresh, replaces it.
      const kept = skip > 0 && state.patches && !state.patches.error ? state.patches : undefined;
      if (kept) {
        const from = kept.commits.length;
        kept.commits.push(...page.commits);
        kept.subjects.push(...page.subjects);
        kept.more = page.more;
        renderChanges(from);
      } else {
        state.patches = page;
        renderChanges();
      }
      return;
    }
    case "follow":
      state.follow = message.on as boolean;
      arrange();
      return;
    case "diffViewer":
      state.diffViewer = message.viewer as DiffViewer;
      forgetRendered(() => true);
      changesList.replaceChildren();
      if (state.tab === "changes" && state.patches) renderChanges();
      return;
    case "rendered": {
      const id = message.id as string;
      asked.delete(id);
      // An answer from a viewer since switched away from is not this view's.
      if (message.viewer !== state.diffViewer) return;
      rendered.set(id, message as unknown as Rendered);
      const shown = viewerBodies.get(id);
      viewerBodies.delete(id);
      if (shown?.body.isConnected) {
        shown.body.replaceWith(viewerBody(id, shown.file, shown.openDiff));
        // difftastic reads the whole file, so git's cut-off note no longer applies.
        if (message.viewer === "difftastic" && !message.error) {
          shown.body.parentElement?.querySelector(":scope > .git-cut")?.remove();
        }
      }
      return;
    }
    case "details":
    case "compare": {
      // Replies to requests since overtaken are dropped.
      const current = message.type === "compare"
        ? state.compare !== undefined && [state.open, state.compare].includes(message.from as string)
          && [state.open, state.compare].includes(message.to as string)
        : state.compare === undefined && message.hash === state.open;
      if (!current) return;
      state.details = {
        hash: state.open!,
        details: message.details as CommitDetails | undefined,
        files: message.files as FileEntry[] | undefined,
        message: message.message as string | undefined,
        error: message.error as string | undefined,
      };
      rerenderDetails();
      return;
    }
    case "toggleColumn": {
      const column = message.column as Column;
      state.columns.hidden = state.columns.hidden.includes(column)
        ? state.columns.hidden.filter((c) => c !== column)
        : [...state.columns.hidden, column];
      post({ type: "columns", columns: state.columns });
      renderHeader();
      renderRows();
      return;
    }
  }
});

post({ type: "ready" });
