# KinGraph

A high-performance, fully client-side GEDCOM family tree viewer. Handles files with
10,000+ individuals at 60 fps. No backend — your family data never leaves your machine.

## Quick start

```bash
npm install
npm run gen:data   # generates public/samples/sample-50.ged and sample-5000.ged
npm run dev        # open the printed URL, drop a .ged file or click a sample button
```

```bash
npm test           # vitest: parser adapter, traversal utilities, pedigree-collapse detector, text export
npm run build      # type-check + production build

npx tsx scripts/smoke.mts     # pipeline perf/sanity check on the 5k sample (no browser)
node scripts/e2e-check.mjs    # headless-Chrome smoke test (needs `npm run dev` running)
```

## Architecture

```
src/
  gedcom/
    parse.ts            GEDCOM → graph adapter (read-gedcom raw tree → Person/Family maps)
    names.ts            display-name rules (East Asian names are surname-first, no space)
    gedcom.worker.ts    Web Worker: parsing runs off the main thread
  graph/
    traversal.ts        parents/children/spouses/siblings, ancestor & descendant BFS,
                        blood-relative sets, spouse family-of-origin sets
    collapse.ts         pedigree-collapse detector (path counting over the ancestor DAG)
    relationship.ts     kinship labels ("2nd cousin once removed", "great-aunt", …)
  layout/
    layout.ts           custom generational layout (no dagre/ELK)
  render/
    renderer.ts         PixiJS (WebGL) renderer: LOD pooling, rbush culling, d3-zoom camera
    CanvasStage.tsx     thin React wrapper around the renderer
  store.ts              Zustand app state
  export/
    textExport.ts       LLM-oriented text export: scope selection + formatter
  ui/                   React overlay panels (search, details, summary, landing, export)
scripts/
  generate-gedcom.mjs   deterministic synthetic test data with cousin marriages
```

### Names

`src/gedcom/names.ts` owns name display. Western names are written given-first
("John Smith"); names containing Han, kana or Hangul characters are written
surname-first with no space, as Chinese, Japanese and Korean convention has it
("王小明"). The rule is applied once when the parser builds `Person.name`, so search,
the details panel, the summary and the text export all agree; the card renderer
uses the same helper to put an East Asian name on a single line and to build its
avatar characters (surname then given) instead of Western initials.

### Data model: a graph, not a tree

GEDCOM `INDI`/`FAM` records are parsed into two maps:

- `Person { id, name, sex, birth, death, facts, citations, childOfFamilies[], spouseOfFamilies[] }`
- `Family { id, partners[], children[] }`
- `Source { id, title, author, publisher, text }` — top-level `SOUR` records, referenced
  by citations on persons and facts

All traversal (ancestors, descendants, siblings, in-laws) is graph walking over these
links. Nothing assumes a single root or a strict tree: the same person may be reachable
by multiple paths (pedigree collapse), and expansion moves sideways through marriages.

The parser adapter works against `read-gedcom`'s raw node tree (`tag/pointer/value/children`)
rather than its high-level selection API, which keeps it stable and easily testable. It
accepts GEDCOM 5.5.1 and 7.0 files (encoding detection — UTF-8/UTF-16/ANSEL — is handled
by `read-gedcom`).

### Rendering pipeline

- **WebGL, not DOM**: every person is drawn by PixiJS. React only renders the overlay UI.
- **Viewport culling**: node positions live in an `rbush` R-tree, rebuilt only when the
  layout changes. Each camera change queries the index for nodes intersecting a padded
  viewport (35% margin); while panning inside the padded region nothing is recomputed —
  pan/zoom is purely a stage transform.
- **Level-of-detail** by zoom scale, with count-based degradation so a dense viewport
  can never allocate thousands of text objects:
  - far: colored dots (sex-colored sprites off one shared texture, batched)
  - mid: rectangles with surname only
  - near: full cards (name, birth–death years, photo placeholder, chips)
- **Pooling**: all visuals are pooled per LOD tier; entering/leaving the viewport
  assigns/releases pooled objects instead of allocating.
- **Hit-testing** is a point query against the same R-tree (< 1 ms), with sub-rect
  checks for the "+" expand chip and the "appears elsewhere" chip.
- **Transitions**: layout changes tween node positions over 200 ms; the camera tweens
  when jumping to search results or duplicate occurrences.

### Layout algorithm (custom, no dagre/ELK)

1. BFS from the focus person assigns generation ranks (ancestors negative, descendants
   positive, spouses share their partner's rank). First-visit BFS gives each person the
   *minimum* generation distance, which resolves the conflicting ranks a DAG can produce
   under pedigree collapse; edges simply span multiple rows.
2. Within each row, spouses are chained into couple blocks so partners stay adjacent,
   with a junction dot between partners and child edges dropping from the junction.
   Within a block men are placed left of women (unrecorded sex sorts between the two,
   and same-rank partners keep the order the file records). A chain is built from
   spouse adjacency, so it is oriented by flipping it whole rather than by sorting its
   members — a man with two wives stays between them instead of being pulled to an
   edge. The same rule picks which parent's ancestors go left, so the paternal line
   runs left of the maternal one even in files that list `WIFE` before `HUSB`.
3. Block order per row is refined with 3 barycenter sweeps (down then up), then block
   x-coordinates are relaxed toward the mean of their neighbors under order- and
   gap-preserving constraints — this keeps nuclear families together and reduces
   crossings without O(n³) exact methods.
4. Each expanded in-law lineage is laid out as its own **band** with the same row grid,
   then packed horizontally next to the spouse that anchors it (pushed sideways until it
   clears other bands).

### Spouse-relative expansion

By default the canvas shows the focus person's blood relatives (everyone descended from
any of their ancestors) plus their spouses. A spouse card carries a subtle **+** chip
whenever any of their close family is hidden — parents, children from another marriage,
or another partner. Clicking it lays out that spouse's own blood family (ancestors,
siblings, nieces/nephews, cousins, and all their descendants), plus the spouse's other
partners, as a new band. Expansion is recursive — spouses inside an expanded band get
their own "+" — and clicking **–** collapses the band again.

### Single-line descent (male line / female line)

Two view modes reduce the chart to one line of descent from the focus: **Male line**
follows sons of sons, **Female line** daughters of daughters. Descent is *through*
the chosen sex, not merely descendants who happen to be that sex — a man's daughter's
son is off the male line, because the generation that links him to the chart is
hidden. The focus anchors the line whatever their own sex.

A checkbox next to the mode picker toggles the line members' spouses — labelled
**Wives** on the male line, **Husbands** on the female line. With it off, the chart
is only the line itself; descent lines still connect every generation, since a child
hangs off whichever partner is shown. Nothing is expandable in these modes: the chart
is exactly the line, and revealing a hidden relative would contradict the mode
(the same is true of Ancestors below).

### Ancestors (pedigree chart)

The **Ancestors** mode shows the focus's whole ancestor cone — every recorded parent,
grandparent and beyond — plus the focus's own spouse(s) and children, and nothing
else. No siblings, aunts, uncles, cousins, nephews, children-in-law or grandchildren.
Ancestor couples come in whole: both partners of a child-of family are parents, so no
separate spouse pass is needed above the focus, and an ancestor's *other* marriages
stay out. Branch order is the pedigree order already used by the layout (father's line
left, mother's right), and duplicated ancestors still get their pedigree-collapse
"×N" chips — a cousin marriage is exactly what this chart is good at showing.

### Export text for AI

**Export text** in the top bar (for the focus person) or **Export for AI…** in the
details panel (for the selected person) opens a dialog that writes a slice of the
tree as plain text shaped for pasting into an LLM as context. The dialog has a live
preview with a people count and a rough token estimate, plus copy and download.

Scope is chosen around one root person:

- generations of ancestors and of descendants, each 0–10 or all;
- spouses/partners of everyone included (one step: a spouse's own relatives are not
  pulled in);
- the root's siblings;
- extended family: siblings of the root and of every included ancestor (aunts,
  uncles, great-aunts…) and their descendants, followed down to the same generation
  floor as the root's own descendants — so at 0 descendant generations this reaches
  cousins, at 1 also nieces, nephews and cousins' children.

Presets cover the common cases (immediate family, close family, all ancestors, all
descendants). Formatting switches control kinship labels ("2nd cousin once removed"),
facts and notes, sources, places, full GEDCOM dates versus years, and record IDs.

With sources on, every fact that carries a `SOUR` citation gets a "(sources: [S1] p. 4)"
suffix, person-level citations become a "Sources:" line, and the extract ends with a
"Sources cited" list giving each cited record's title, author, publisher and text.
Inline citations with no record are quoted in place. The parser keeps top-level `SOUR`
records and citations on individuals and their events for this; families' citations
are not read.

The text opens with a short legend the model can rely on, then lists each person once
under a generation heading (`## Generation -1 (parents' generation)`), with birth,
death, parents, spouse (with marriage date), children per marriage, and facts. Relatives
that exist in the file but fall outside the chosen scope are named with
"(not in extract)", so the model knows the tree continues rather than guessing.
Record IDs in brackets keep same-named people distinct. Selection and formatting live
in `src/export/textExport.ts` and are covered by unit tests; kinship labels are skipped
automatically above 3,000 people to keep the preview instant.

Details that keep the model from misreading the data:

- **Dates are normalized** by `src/gedcom/dates.ts`: "ABT 1875", "about 1875" and
  "大約1875年" all become "about 1875"; "12 FEB 1900", "12 February 1900" and
  "1900-02-12" become "12 Feb 1900"; Republic of China years ("民國六十年") are
  converted. The header lifespan keeps qualifiers ("1935–bef. 2026", "d. 2018/2024")
  instead of flattening them to bare years. A value that is not a recognizable date is
  quoted verbatim, marked "(unrecognized date)", and listed under **Data notes** at the
  end, together with custom events that have no TYPE.
- **Parents are grouped as couples** joined by "+", one group per child-of family, with
  the GEDCOM `PEDI` link type (adopted, foster, sealing) in parentheses when the file
  records one; the same marker follows the child on the parents' "Children" line.
- **Death has three states**: a date/place, "date not recorded" (a death event with no
  details), or "not recorded" (no death event at all).
- **Shared notes**: a `NOTE` record attached to more than three exported people is
  boilerplate and is listed once under **Shared notes** with its count; rarer notes are
  inlined, including notes on individual events. Custom events are labelled by their
  `TYPE`.
- **Navigation** (the "Pedigree summary & index" switch): an ahnentafel list of the
  root's direct ancestors in the extract and an alphabetical name index with IDs and
  generations.

### Export a GEDCOM subset

**Export GEDCOM** in the top bar (for the focus person) or **Export GEDCOM…** in the
details panel saves part of the tree as a new `.ged` file. People are chosen two ways:

- **Relatives of** the root, with the same presets and scope controls as the text
  export (generations of ancestors/descendants, spouses, siblings, extended family);
- **Pick people**: search by name or ID and add people one at a time, or with all their
  ancestors (+↑), all their descendants (+↓) or their spouses (+⚭). Editing any row in
  the relatives list switches to pick mode starting from that selection.

The export is lossless for everyone included: it works on the original file's text (the
store keeps the loaded file as a `Blob`), not on the parsed graph, so each INDI record is
copied line for line — custom tags, notes, media, LDS data and all. A family is kept when
one of its partners is included or at least two of its children are; links to excluded
people or dropped families (FAMC, FAMS, HUSB, WIFE, CHIL, ASSO…) are removed with their
sub-lines; SOUR, NOTE, OBJE, REPO, SUBM and other records come along when anything kept
refers to them. The header is kept with `CHAR` set to UTF-8, since that is what is
written. Logic lives in `src/export/gedcomExport.ts`, with tests alongside.

### Pedigree collapse

`detectPedigreeCollapse` counts distinct ancestral paths from the focus to each ancestor
with a topological DP over the child→parent DAG (O(V+E), counts capped). The layout then
uses a hybrid strategy:

- Because layout places *persons* (not tree slots), duplicates merge into a single node
  by default, with multiple descent lines converging on it and a "×N" chip.
- If the converging lines would span a huge horizontal distance (> 2,400 world units),
  the person is split: the primary node stays with the largest cluster of children and
  ghost duplicates (dimmed, "↗ ×N" chip) are placed near the far clusters. Clicking a
  chip animates the camera to the next occurrence.

## Performance targets & how they're met

| Target | Approach |
| --- | --- |
| Parse 10 MB GEDCOM < 2 s | Web Worker, single-pass adapter over the raw record tree |
| 60 fps pan/zoom with 10k candidates | stage-transform-only pan/zoom, padded-rect culling, pooled sprites off shared textures, count-capped LOD |
| Layout < 250 ms for 10k people | linear BFS ranking + bounded barycenter/relaxation sweeps |
| Click hit-test < 5 ms | rbush point query + constant-time chip checks |

## Test data

`npm run gen:data` writes two deterministic files to `public/samples/`:

- `sample-50.ged` — ~50 people, 4 generations, at least one first-cousin marriage; quick dev iteration.
- `sample-5000.ged` — ~5,000 people over 9 generations with several deliberate cousin
  marriages (guaranteed pedigree collapse) and in-marrying spouses that come with their
  own families of origin, so spouse expansion always has something to reveal.
