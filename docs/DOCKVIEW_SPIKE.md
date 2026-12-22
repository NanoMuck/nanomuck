# Dockview spike (phase 2.0)

Date: 2026-11-25. Branch `feature/ui-redesign`. Read with `docs/UI_DESIGN_V2.md`: section 1 is the layout model this spike tests, section 6 the risk row it answers ("dockview: veto splits, one group per region, popout in Tauri"). No product code was changed.

Installed and exercised: `dockview-react`, `dockview-core` and `dockview` 8.5.1 (`app/package.json` pins `dockview-react` exactly), React 19.3.0, `@xterm/xterm` 6, Playwright 1.56.1 with its Chromium (build 1194). Dockview 8 is much larger than the 1.x to 4.x releases most online examples describe: it has edge groups, a shell around the grid, built-in modules and new drag hooks. Every API name below was read from the installed `.d.ts` files first and then run.

**Question.** Can dockview carry the four-region layout (Left, Centre with up to two columns, Right, Bottom; one group per region; no splits; collapse to a 36 px rail; presets), and what must the app add?

**Answer.** Yes, if the three side regions are dockview *edge groups* (`api.addEdgeGroup`) and the centre is the grid. Three things stay app code: the width budget (dockview lets the layout overflow), Expand for side regions (`maximizeGroup` throws on an edge group) and popout hygiene. One risk is not settled by Chromium and is decided by the first Windows build: HTML5 drag-and-drop under Tauri (section 5). Recommendation: extend `TileWorkspace` in place (section 6).

## 1. Result per behaviour

| # | Behaviour | Result | Mechanism in 8.5.1 |
|---|---|---|---|
| 1 | Dropping a tab on a group edge never creates a group | Works | `onWillShowOverlay` and `onWillDrop` with `preventDefault()` when `kind === "edge"` or (`kind === "content"` and `position !== "center"`); `onWillDragGroup`; options `dndEdges: false`, `disableFloatingGroups: true`, `getTabContextMenuItems`. Needs a second rule, home region (3.2), or regions empty out. |
| 2 | Four groups created in code and locked | Works; `locked` is not the lock | `addEdgeGroup` x3 plus the grid's own group. `group.locked` only refuses drops into a group; the veto in row 1 is what stops groups being added. |
| 3 | `onlyWhenVisible` against `always` | Both keep the React component mounted | They differ in the DOM only: `always` keeps a hidden panel attached and laid out, `onlyWhenVisible` detaches it (3.3). |
| 4 | Popout windows | Works in Chromium; Tauri not verified | `addPopoutGroup(panel, { popoutUrl, position, onDidOpen, onWillClose })`; needs a same-origin `popout.html`; theme attributes must be mirrored (3.4, section 5). |
| 5 | Collapse to a 36 px rail and restore | Works | Edge-group `group.api.collapse()`, `expand()`, `isCollapsed()`, `onDidCollapsedChange`, `setSize`, `setHeaderPosition`; rail thickness = tab-strip thickness (3.5). |
| 6 | `toJSON` / `fromJSON` with locked groups | Works, five caveats | `locked`, edge sizes, collapsed and hidden flags round-trip; `clear()` keeps edge groups; panels remount (3.6). |
| 7 | Centre with up to two columns, the second only by "Split right" | Works | `panel.api.moveTo({ group, position: "right" })` is the only creator; per-column `setConstraints`; an empty column removes itself (3.1). |

Also measured because the model rests on them: Expand (`maximizeGroup`), a real xterm in a region, hiding a region (`setEdgeGroupVisible`), tab semantics for screen readers, and a prototype of the width-budget policy (3.7).

## 2. Method

- Harness outside the repo, nothing committed from it: `C:/sbw/ui-build/spike/` (`src/main.js` mounts the real `DockviewReact` with the real React and xterm; `spike.spec.mjs` drives it with Playwright; `run.sh [grep]` builds with vite and runs; `results.json` holds the numbers quoted here). Static server on port 8901, private profile under `C:/sbw/ui-build/env/spike/`.
- Drags are real mouse gestures (`page.mouse`), so HTML5 drag-and-drop and, with `dndStrategy: "pointer"`, pointer drags are exercised end to end. Every veto result has a control run without the veto in which groups *are* created, so a pass is not a harness artefact.
- Chromium headless only. Nothing was run inside Tauri's WebView2 (section 5).
- The harness builds each layout two ways: `edge` (three `addEdgeGroup` plus the grid) and `grid` (four ordinary grid groups placed with `direction`), to show what edge groups buy.

## 3. Findings

### 3.1 The region model on edge groups (items 2 and 7)

Build order that was run: the first panel creates the centre group, then the three edge groups, then panels go into the edge groups by group id.

```ts
api.addPanel({ id: "doc1", component: "tile", title: "main.v", minimumWidth: 360, minimumHeight: 240 });
const left = api.addEdgeGroup("left", { id: "region-left", initialSize: 280, minimumSize: 200, collapsedSize: 36 });
api.addPanel({ id: "explorer", component: "tile", title: "Explorer", position: { referenceGroup: left.id, direction: "within" } });
// right: initialSize 380, minimumSize 320. bottom: initialSize 240, minimumSize 120.
```

- Geometry matches the spec: the left and right groups run the full window height, the bottom group sits under the middle column only (840 of 1500 px at 280/380 sides), the centre is the rest.
- `api.groups` lists all four. `group.api.location.type` is `"grid"` for the centre and `"edge"` for the others; `api.getEdgeGroup(pos)` returns the group API. Derive a region from that (edge position, else centre); do not keep a table keyed by group id, because column groups come and go.
- Edge groups come with the tab strip on their outer side (`getHeaderPosition()` is `"left"`, `"right"`, `"bottom"`, so vertical tabs for left and right). The mockups need a horizontal strip when open: `setHeaderPosition("top")`.
- An edge group cannot be split by dragging: in the unvetoed control every drop on the edge of the left, right or bottom group landed as a `center` drop (a move into that region, 5 of 5 targets, group count stayed 4). Only the centre could be split (4 of 4 edges made a fifth group). In the `grid` variant every group could be split (9 of 9 targets), so edge groups are also the safer base.
- **Second column.** `splitRight` in the harness is `panel.api.moveTo({ group: panel.group, position: "right" })` when there is one column, and `moveTo({ group: otherColumn })` when there are two. Result: 840 px of centre becomes 420 + 420; a third column cannot be made by the command, and dragging to the right edge of column 2 was refused by the veto (group count unchanged).
- A column removes itself when its last panel leaves (close or move): 5 groups back to 4. If column 1's only panel moves to column 2, column 1 is removed and column 2 is the whole centre.
- A column created by `moveTo` has no minimum size. At 1252 px the new column was 232 px wide and at 1100 px it was 100 px. After `group.api.setConstraints({ minimumWidth: 360, minimumHeight: 240 })` on every grid group both stay 360 and the layout overflows instead, which the budget policy (3.7) must prevent.
- **The centre disappears when its last document closes** (edge mode: 0 grid groups remain; with and without `noPanelsOverlay: "emptyGroup"`). A later `addPanel` with no `position` then lands in the *active edge group* (Explorer's region in the run). So: always pass `referenceGroup`, and when the last grid group is removed call `api.addGroup()`; that creates a grid group filling the middle area (840x700), which persists while empty, and documents can be added into it.
- Closing the last panel of an edge region keeps the group and collapses it to its rail; adding a panel again does not expand it (the app must call `expand()`).

### 3.2 Vetoing splits and moves (items 1 and 2)

```ts
const regionOf = (g: DockviewGroupPanel) => (["left", "right", "bottom"] as const).find(p => api.getEdgeGroup(p)?.id === g.id) ?? "centre";
const deny = (e: DockviewWillShowOverlayLocationEvent | DockviewWillDropEvent) => {
  if (e.kind === "edge" || (e.kind === "content" && e.position !== "center")) return true;  // a split
  const from = e.getData()?.groupId;                                                          // a move between regions
  return !!from && !!e.group && regionOf(api.getGroup(from) as DockviewGroupPanel) !== regionOf(e.group);
};
api.onWillShowOverlay(e => { if (deny(e)) e.preventDefault(); });   // no overlay is drawn, so no drop is offered
api.onWillDrop(e => { if (deny(e)) e.preventDefault(); });          // last line of defence (pointer strategy, odd paths)
api.onWillDragGroup(e => e.nativeEvent.preventDefault());           // a whole group cannot be dragged elsewhere
// options: dndEdges: false, disableFloatingGroups: true, getTabContextMenuItems: () => ["close"]
```

(The harness used the same predicate with the region looked up by group id; the edge-position lookup above is what to build, written as a sketch and not type-checked. The `kind` values are `tab`, `header_space`, `content` and `edge`; `position` is `top`, `bottom`, `left`, `right` or `center`.)

Evidence:

- **Control (no veto).** Dropping on the centre's four edges created a fifth group each time; Shift+drag of a tab created a floating group; a seeded random drag run changed the group count in both directions.
- **Hooks only.** All four centre edges refused (group count 4, no overlay drawn); moving a tab into another region and reordering tabs still worked.
- **`dndEdges: false` alone** removes the window-edge split: in the control the top window edge created a fifth group, with the option it did not. The left, right and bottom window edges are occupied by edge groups, so only the top edge existed.
- **Fuzz.** 36 seeded random drags from tabs and from group header space to random points over the whole window, in three configurations (edge mode with HTML5 drags, grid mode, edge mode with `dndStrategy: "pointer"`). With hooks, `dndEdges: false`, `disableFloatingGroups` and the home-region rule the group count stayed 4 at every step, no group left the grid/edge locations and every panel stayed in its home region, in all three. Without the home-region rule the same fuzz *empties regions*: the centre group vanished in edge mode, and the grid/pointer run ended with a single group. The rule matters as much as the split veto; "Move to" stays a menu command (`panel.api.moveTo({ group })`, which works on any group, locked or not).
- **`disableFloatingGroups: true`** stops Shift+drag from floating a tab (group count 4). The tab context menu is opt-in: without `getTabContextMenuItems` there is none; with `() => ["close"]` it lists only Close. The built-in item names include `float` and `popout`, so never list them.
- **`group.locked` is not the lock.** `true` refuses drops *into* the group (tab strip and centre) but still allows splitting it from its edges (the centre split made a fifth group). `"no-drop-target"` refuses all drops into the group, yet a tab dropped at the window's top edge still created a group until `dndEdges: false` was set. Neither flag blocks `moveTo`. Keep `locked` false and use the veto. (Read from the d.ts, confirmed by the runs.)
- **`dropPositionResolver`** takes an object with `resolve(args)`, not a function; passing a function made every drop target throw `resolver.resolve is not a function`. It is not needed; see section 4.

### 3.3 Renderers: `always` against `onlyWhenVisible` (item 3)

In 8.5.1 with dockview-react the component of a panel is mounted when the panel is created and is not unmounted by either renderer: across tab switches, region collapse and expand, a window resize and a popout round trip the logs show one `mount` and no `unmount` per panel (panel state such as a click counter, and an xterm buffer, survived). The renderer only decides what happens to the DOM.

| Situation | `always` | `onlyWhenVisible` (the default) |
|---|---|---|
| Tab not selected | DOM attached in `.dv-render-overlay`, `visibility: hidden`, size kept (840x664); no zero-size resize event | DOM detached (`querySelector` finds nothing); the observer reports 0x0 |
| Tab selected again | nothing to do | re-attached; the resize observer fires with the real size |
| Region collapsed to its rail | content stays attached and `visibility` is not hidden: 0x0 at the window's top-left for an xterm pane, 16x16 for a test pane with 8 px padding (nothing hit-tested on the xterm one) | content attached but inside `display: none` (`.dv-content-container`), 0x0 |
| Region expanded | real size again, state kept | same |

xterm 6 with `FitAddon` (the product's terminal library) in the bottom region, 60 lines of output, a fit guard that skips elements under 40 px: hidden by a tab switch, collapsed, expanded and resized, the 61-line scrollback and the first line were intact at every later check in both modes; `fit()` re-ran on show and on expand (100 columns at 840 px, 39 columns at 340 px) and the guard skipped the 0x0 moments. Nothing was disposed.

Consequences: use `onlyWhenVisible` for viewers and documents (hidden ones are not laid out and cost nothing per resize); `always` is safe for the terminal only if its fit skips small sizes (a 0x0 or 16x16 box is real) and if the region's CSS clips overflow; either way a panel's resize handling must treat 0x0 as "hidden, do not fit". `panel.api.setRenderer()` switches a panel at runtime.

### 3.4 Popout windows (item 4)

Verified in Chromium (Playwright, headless), for panels in the centre and in a side region:

- `await api.addPopoutGroup(panel, { popoutUrl: "/popout.html", position: { left, top, width, height } })` resolves `true` and opens a window at that URL. The page must exist at a same-origin path (ship `app/public/popout.html`; it can be an empty page); the default is `/popout.html`.
- The panel DOM moves into the popup document; the React component stays mounted in the main window. A click in the popup updated React state, and the state survived the move out and back (one `mount`, no `unmount`). The five portal primitives (`ui/Menu`, `Modal`, `Popover`, `Toast`, `Tooltip` call `createPortal`; Menu portals into the main `document.body`, `app/src/ui/Menu.tsx:117`) would therefore open in the main window, not the popup. That was read from the code, not run.
- **Stylesheets are copied, `<html>` attributes are not.** In the popup `data-theme` was `null` and a token defined under `:root[data-theme="dark"]` fell back (blue instead of green). Fix, verified: in `onDidOpen({ window })` copy `data-theme`, `lang`, `class` from the main `documentElement`, copy again on the popup's `load`, keep a `MutationObserver` on the main `documentElement` and disconnect it in `onWillClose`. Flipping the main theme to light then changed the popup. Do not disconnect on `pagehide`: it fires when the popup document navigates to `popout.html` (an earlier harness did, and the later change was lost).
- Closing the popup window returns the panel to the group it came from, a grid group or an edge region; no stray group (events `addGroup`, `popout-added`, `removeGroup`, `popout-removed`). `panel.api.moveTo({ group })` while popped out docks it and dockview closes the window.
- `toJSON()` contains `popoutGroups` while a window is open: delete that key before saving, so a launch never reopens windows.
- Popping out the *only* panel of an edge region (Explorer) resolves `false` and opens nothing. A region with two or more panels works.
- `onDidAddPopoutGroup`, `onDidRemovePopoutGroup`, `onDidOpenPopoutWindowFail` (reasons `url-refused`, `blocked`) and `popoutRestorationPromise` exist and are the hooks for fallbacks.

### 3.5 Rails and sizes (item 5)

- `api.getEdgeGroup(pos).collapse()` took the left and right regions from 280 and 380 to 35 px wide and the bottom region from 240 to 35 px high (the bottom rail spans the middle column only); `expand()` restored 280, 380 and 240 exactly; `onDidCollapsedChange` fired once per change. Collapsing all three gave the centre 1430x905 of 1500x940.
- **Rail thickness is the measured tab-strip thickness**, 35 px by default. The `collapsedSize: 36` option lost to the measurement, and setting `--dv-tabs-and-actions-container-height` on the dockview root changed nothing because dockview sets that variable again on `.dv-groupview`. With `.dv-groupview { --dv-tabs-and-actions-container-height: 36px; }` the left rail measured 36x940 and the bottom rail 36 px high.
- A rail wants vertical tabs for left and right (the default there) and a horizontal strip when open. The sequence that worked, and the one to use because it does not depend on dockview remembering a size:

```ts
const rail = (pos: "left" | "right" | "bottom") => { const a = api.getEdgeGroup(pos)!; a.setHeaderPosition(pos); a.collapse(); };
const open = (pos: "left" | "right" | "bottom", size: number) => {
  const a = api.getEdgeGroup(pos)!; a.expand(); a.setHeaderPosition("top"); a.setSize(pos === "bottom" ? { height: size } : { width: size });
};
```

- `setSize` clamps to the group's minimum (60 became 200) and to the space left (3000 became 1080 at 1500 px wide). It is remembered while collapsed (420 set while collapsed was applied on expand). One run came back at 320 instead of 380 after a header-position switch followed by an expand by tab click, so keep each region's size in app state and re-apply it.
- Clicking a tab on a collapsed rail expands that region by itself, bypassing any app policy: listen to `onDidCollapsedChange` and re-run the budget.
- The default rail shows vertical tab labels with their close buttons; the icon-and-mark rail of the mockups is a custom `tabComponent` (not built here). The product CSS must style `.dv-groupview-edge` and `.dv-groupview-header-vertical`.
- `api.setEdgeGroupVisible(pos, false)` hides a region (height 0, the centre grows to the full 940), keeps its panels mounted, and serialises as `visible: false` with the size kept. That is the "hidden" of the Write preset; `true` restores 240.

### 3.6 `toJSON` and `fromJSON` (item 6)

Layout: centre column 1, a second column, left collapsed, right set to 420, all four original groups locked, 7 panels.

- Shape: top-level keys `grid`, `panels`, `activeGroup`, `edgeGroups` (and `popoutGroups` when a window is open). About 1.6 kB. Each edge group serialises `size` (the expanded size, kept while collapsed), `visible`, `collapsed`, `minimumSize`, `collapsedSize` and a `group` with `id`, `views`, `activeView`, `locked`, `headerPosition`. Panels carry their `renderer`.
- `locked` round-trips on grid and edge groups (4 of 4; the later column stayed unlocked). Group ids, the active panel and the collapsed state were restored; `clear()` then `fromJSON()` gave a layout that is deep-equal to the saved one (the JSON strings differ only in key order).
- **Panels remount.** After the round trip every panel component was created again (14 mounts for 7 panels): React state is lost on `fromJSON`. Keep terminal buffers and similar state outside the React tree or accept the reset, as `TileWorkspace` does today.
- **`api.clear()` does not remove edge groups.** All three were still registered afterwards, so a rebuild must `removeEdgeGroup(pos)` for each first (`addEdgeGroup` on an occupied position throws `edge group already exists`); `fromJSON` after `clear()` worked.
- **Sizes from another window size are not made to fit.** A layout saved at 1500x940 and loaded at 1100x720 gave a second column of 285 px; at 800x600 it gave 100 px and the widths summed to 915 px in an 800 px window. Run the budget policy (3.7) after every `fromJSON`.
- A saved layout whose `views` names a panel missing from `panels` loaded without an error (5 groups); a panel the saved layout does not know is added with `position: { referenceGroup: "region-right", direction: "within" }`, as `TileWorkspace` already reconciles. Reconcile after every load.

### 3.7 The width budget is app code; Expand; Dockview does not enforce either

- **Constraints are soft.** With the right region at 380 and the left set to 3000, the left stopped at 1080, the right shrank to 320 and the middle column was left at 100 px (the bottom group's width) while the centre group still reports 360. At 760 px with two columns the groups kept 280 + 360 + 100 + 380 and overflowed; the page does not scroll, it clips. Dockview never shrinks a region toward its minimum or collapses it for you.
- **Prototype policy that worked** (`spike.fit` in the harness, run on every window resize): collapse the least recently used expanded side region until the minimums fit (side minimums 200 and 320, rail 36, centre 360 per column), then give each open side its preferred size clipped to what is left, then the bottom its height if the centre keeps 240. Measured with two centre columns:

| Window width | Left | Centre columns | Right | Sum | Fits |
|---|---|---|---|---|---|
| 1500 | 280 | 420 + 420 | 380 | 1500 | yes |
| 1252 | 212 | 360 + 360 | 320 | 1252 | yes |
| 1100 | rail (35) | 361 + 360 | 344 | 1100 | yes |
| 900 | rail | 415 + 415 | rail | 900 | yes |
| 760 | rail | 360 + 360 | rail | 790 | **no** |
| 1500 again | 280 | 420 + 420 | 380 | 1500 | yes (restored) |

  Below about 790 px two columns cannot fit even with both rails, so the policy must also merge column 2 into column 1 (the spec's "one centre column" below about 892 px); how the user gets column 2 back is a design decision, not a dockview limit.
- **Expand for the centre**: `api.maximizeGroup(panel)` and `exitMaximizedGroup()` work and restore exactly (`onDidMaximizedGroupChange` fires); with two columns the other column becomes 0 wide. The edge regions stay where they are.
- **Expand for a side or bottom panel**: `maximizeGroup` throws `Invalid grid element` for any edge-group panel (3 of 3 tried). Workaround that worked and restored the exact previous sizes: snapshot the regions, collapse the other two to rails, `setSize` the target to the most the window allows (744 px at 1500 wide with two columns: window - 36 - 2 x 360), restore from the snapshot on Esc. That leaves the centre at its minimum; a true full-bleed expand would need an app-owned overlay, which was not tried.

### 3.8 Accessibility and keyboard (what ships)

Out of the box the tab strips carry `role="tablist"`, `role="tab"` with `aria-selected`, `aria-controls`, `aria-label` and `tabindex`, the content `role="tabpanel"`, and two `aria-live` regions. Options exist (read, not run): `keyboardNavigation` (off by default; its Ctrl+M two-phase dock move would collide with the spec's Expand shortcut, so leave it off or remap `keymap`), `announcements`, `getAnnouncement`, `messages`, `overflow` and `disableTabsOverflowList` for the chevron menu, `pinnedTabs` (pins a tab to the front of its strip; the spec's preview-tab behaviour stays app logic). No console error was logged in any run.

## 4. What does not work, or is not there

1. `group.locked` does not stop group creation (3.2).
2. `maximizeGroup` throws on edge groups (3.7).
3. `api.clear()` leaves edge groups in place (3.6); a popout of the only panel of an edge region returns `false` (3.4).
4. Dockview does not enforce the width budget; the centre minimum is not honoured against the side regions, and `fromJSON` does not refit a layout from another window size (3.1, 3.6, 3.7).
5. `dropPositionResolver` works only as an object with `resolve()`. Run as `{ resolve: () => ({ position: "center" }) }` together with `dndEdges: false`, every content edge offered only the centre overlay ("add as a tab"), none of 9 targeted drops created a group, a 36-drag fuzz never exceeded 4 groups, and moves into other regions still worked. It is an alternative to the two hooks with clearer feedback (a zone is always drawn); it does not cover the home-region rule, and whether it also covers the window-edge target without `dndEdges: false` was not separated. The recommended setup uses the hooks.
6. The built-in module list in the bundle is FloatingGroup, PopoutWindow, Watermark, EdgeGroup, RootDropTarget, HeaderActions, LiveRegion, AdvancedDnD, TabGroupChips and ContextMenu. `autoHideEdgeGroups`, `dockToEdgeGroups` and `dndCompass` are documented in the options but come from modules this install does not register, so they do nothing here (read from the bundle, not run). The rail therefore has no peek or pin behaviour; collapse and expand are the whole feature.
7. Not exercised: tab overflow and the 96 px tab minimum, `onDidAddGroup` as an extra guard (the vetoes held without it), `keyboardNavigation`, tab icons and marks in a custom `tabComponent`, the light and high-contrast themes inside a popout (only attribute copying was checked).

## 5. Not verified inside Tauri's WebView2

Everything above ran in Chromium. The installed beta, port 8765 and the managed WSL distribution were not touched, and no Tauri build was made. What is open, in order of consequence:

1. **HTML5 drag-and-drop on Windows (decides tab dragging, and so row 1's usefulness).** `src-tauri/tauri.conf.json` does not set `dragDropEnabled`, so it is on; the Tauri 2 configuration reference says it must be off for HTML5 drag-and-drop to work in the page on Windows (stated from that reference; the Tauri crate sources are not on this PC, so the text was not re-read here), and the app calls no Tauri drag-drop API (nothing in `app/src` does). It is therefore possible that tab dragging does not work in the installed beta today; that was not checked. Two fixes, to try on the first Windows build: `"dragDropEnabled": false` on the window, or `dndStrategy: "pointer"` (verified in Chromium: same veto results with pointer events; cross-window drags and the native drag image are lost, which popouts do not need). A tab drag in the installed beta by the owner answers the "today" question.
2. **`window.open("/popout.html")`.** Whether Tauri 2.11 on WebView2 allows the call, what kind of window it makes, and that the page loads from the app origin under the app CSP. The capability file grants `main` only, so a popup has no IPC; panels still work because their code runs in the main window (shown in Chromium), but anything that reads the global `document` or `window` acts on the main window (the portal primitives in 3.4, shortcuts bound to `window`).
3. **Window lifecycle on Windows.** Closing a popup with its title-bar button (shown in Chromium through `popup.close()`), closing the main window with popups open, DPI and multi-monitor placement, focus return.
4. **xterm and Monaco inside a popout.** Not run even in Chromium. Limit Pop out to viewers (waveform, layout, evidence) until both are tried.

Pop out stays behind its "experimental" label in the panel menu and the palette until items 1 to 3 pass on a real build; if they fail, drop it as `docs/UI_DESIGN_V2.md` section 6 says. Nothing else in the region model depends on it.

## 6. Recommendation: extend `TileWorkspace` in place

Not a thin wrapper (a wrapper cannot remove dockview's free tiling), not a replacement (the tab strips, drag handling, serialisation, screen-reader roles and popouts are what dockview is for). Keep the public surface that `App.tsx` (21 `WorkspaceTile` call sites), the palette and `TileWorkspace.test.tsx` use (`TileWorkspace`, `WorkspaceTile`, `WorkspaceHandle`), and rewrite the engine behind it on edge groups:

1. `TileProps.region` (`left | centre | right | bottom`) replaces `side` and `group`; `renderer` becomes a per-panel prop (default `onlyWhenVisible`).
2. A small pure module, `app/src/layout/regions.ts`: `regionOf(group)`, `isDropAllowed(kind, position, from, to)`, and `planBudget({ width, height, columns, want, preferred, lru })` returning which side regions are rails and every size, with the table in 3.7 as its test vectors. No dockview import, so it is unit-tested without the mock.
3. `TileWorkspace` builds the regions as in 3.1, installs the hooks of 3.2, re-creates the centre with `addGroup()` when the last grid group goes (3.1), applies `setConstraints` to every column, runs the budget on `ResizeObserver`, on `onDidCollapsedChange` and after every `fromJSON`, and keeps each region's size, collapsed flag and least-recently-used order in its own state (3.5).
4. Persistence v2 is an envelope the app owns: `{ v: 2, dockview: toJSON() without popoutGroups, regions: { size, collapsed, activeTab }, lru }` under `nanomuck.layout.v2:<project>:<preset>`; the v1 key is ignored (new layout, one toast). Reconcile panels after load; never trust sizes from another window size.
5. Presets only call `setActive`, `collapse`/`expand`, `setSize` and `setEdgeGroupVisible`.
6. Expand: `maximizeGroup` for the centre, the snapshot-and-collapse routine of 3.7 for side and bottom panels.
7. Tests to update when this lands: `TileWorkspace.test.tsx` mocks `dockview-react` and needs `addEdgeGroup`, `getEdgeGroup` and the new events; the e2e selectors `.dv-tab` and `.dv-active-tab` exist on edge-group tabs (checked), `[data-workspace-panel]` is the product's own attribute, and `.dv-default-tab-action` (the tab close button) was not checked there. Keep `dockview-react` pinned exactly and rerun the spike harness before any upgrade.

Order of work for phase 2: items 1 and 2 (pure, no UI change), then 3 behind the existing default layout, then rails and the budget, then persistence and presets, then Expand, with the WebView2 check of section 5 scheduled with the first Windows build rather than at the end.

## 7. Reproduce

`C:/sbw/ui-build/spike/run.sh` builds the page with the installed vite and runs the whole Playwright spec (17 tests, all passing in the final run, 5.4 minutes); `run.sh item1c` runs one by name. Results land in `C:/sbw/ui-build/spike/results.json`. The harness lives outside the repository on purpose; if it is wanted in the repository, a reduced copy of the veto and fuzz tests (3.2) belongs in `app/e2e/` with the layout work.
