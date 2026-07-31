# Corpus Audit — PyTOUGH Knowledge Base

Audit of `../knowledge_base` (read-only inspection; no files were modified).

- **Snapshot date:** 2026-07-31
- **Scope:** 92 Markdown files, 9 sections, ~665 KB on disk, 619,044 bytes of content, 15,295 lines (per `wc -l`).
- **Every file** in the corpus is a `.md` file; there are no stray or non-Markdown files.

---

## 1. Section inventory

| Section | Files | Content bytes | Content lines | Composition |
|---|---|---|---|---|
| `getting-started` | 7 | 2,648 | 155 | Short intro/how-to docs |
| `glossary` | 15 | 19,229 | 1,121 | Concept definitions (YAML frontmatter) |
| `grids` | 10 | 3,713 | 230 | Geometry/grid how-to docs |
| `listing` | 14 | 4,012 | 216 | LISTING post-processing how-tos |
| `source_code` | 10 | 556,893 | 11,740 | **Raw PyTOUGH source code** (9 of 10) + 1 real doc |
| `t2data` | 10 | 3,110 | 173 | t2data how-to docs |
| `t2grid` | 10 | 3,073 | 184 | t2grid how-to docs |
| `t2incon` | 10 | 3,150 | 162 | t2incon how-to docs |
| `workflow` | 6 | 23,216 | 1,314 | Long end-to-end guides (YAML frontmatter) |
| **Total** | **92** | **619,044** | **15,295** | |

### Size distribution

- **90% of all bytes** live in `source_code/` (556,893 of 619,044 bytes). The other 8 sections together are ~62 KB.
- `source_code/mulgrids.md` alone is 209 KB — one third of the entire corpus.
- Outside `source_code/`, most files are tiny: the typical tutorial doc is **9–38 lines**. Glossary files run 52–85 lines; workflow files run 177–247 lines.

---

## 2. Full file listing with headings

Format: `bytes | lines | H1 heading (frontmatter title in parentheses where present)`.
Rows marked **[DUPLICATE H1]**, **[NO H1]**, or **[RAW CODE]** are flagged in §3.

### `getting-started/` (7 files, 2,648 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_What_is_PyTOUGH.md` | 743 | 30 | What is PyTOUGH? |
| `002_How_PyTOUGH_Fits_into_TOUGH2.md` | 380 | 20 | How PyTOUGH Fits into a TOUGH2 Workflow |
| `003_Project_Structure.md` | 263 | 20 | Typical PyTOUGH Project Structure |
| `004_Installing_PyTOUGH.md` | 294 | 23 | Installing PyTOUGH |
| `005_First_PyTOUGH_Script.md` | 299 | 14 | Your First PyTOUGH Script |
| `006_Key_Concepts.md` | 338 | 20 | Important Concepts |
| `007_PyTOUGH_vs_TOUGH2.md` | 331 | 28 | PyTOUGH vs TOUGH2 |

### `glossary/` (15 files, 19,229 B) — all have YAML frontmatter

| File | B | L | H1 (frontmatter `title`) |
|---|---|---|---|
| `001_block.md` | 1,418 | 69 | What is a Block? (Block) |
| `002_connection.md` | 983 | 52 | What is a Connection? (Connection) |
| `003_column.md` | 918 | 53 | What is a Column? (Column) |
| `004_layer.md` | 1,469 | 78 | What is a Layer? (Layer) |
| `005_geometry.md` | 1,393 | 85 | What is Geometry? (Geometry) |
| `006_grid.md` | 1,301 | 82 | What is a Grid? (Grid) |
| `007_node.md` | 1,442 | 74 | What is a Node? (Node) |
| `008_rocktype.md` | 1,366 | 84 | What is a Rocktype? (Rocktype) |
| `009_generator.md` | 1,586 | 85 | What is a Generator? (Generator) |
| `010_Primary_Variable.md` | 1,373 | 85 | What is a Primary Variable? (Primary Variable) |
| `011_INPUT_File.md` | 1,244 | 76 | What is an INPUT File? (INPUT File) |
| `012_LISTING_File.md` | 1,091 | 76 | **What is a LISTING File?** (LISTING File) **[DUPLICATE H1]** |
| `013_INCON_File.md` | 1,248 | 75 | What is an INCON File? (INCON File) |
| `014_SAVE_File.md` | 1,082 | 71 | What is a SAVE File? (SAVE File) |
| `015_Elements.md` | 1,315 | 77 | What is an Element? (Elements) |

### `grids/` (10 files, 3,713 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_Create_a_Rectangular_Grid.md` | 865 | 45 | Create a Rectangular Grid |
| `002_Create_a_Geometry_From_File.md` | 443 | 31 | Create a Geometry from an Existing File |
| `003_Understanding_mulgrid.md` | 473 | 30 | What is a mulgrid Object? |
| `004_Understanding_Nodes_Columns_and_Layers.md` | 372 | 28 | Understanding Nodes, Columns and Layers |
| `005_Create_a_Grid_From_Geometry.md` | 310 | 20 | Create a TOUGH2 Grid from a Geometry |
| `006_Check_Grid_Quality.md` | 366 | 22 | Check Grid Quality |
| `007_Fit_Surface_Topography.md` | 247 | 12 | Fit Surface Topography |
| `008_Rotate_a_Grid.md` | 225 | 15 | Rotate a Grid |
| `009_Translate_a_Grid.md` | 156 | 9 | Translate a Grid |
| `010_Save_a_Geometry.md` | 256 | 18 | Save a Geometry |

### `listing/` (14 files, 4,012 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_What_is_a_LISTING_File.md` | 445 | 32 | **What is a LISTING File?** **[DUPLICATE H1]** |
| `002_What_is_t2listing.md` | 345 | 17 | What is a t2listing Object? |
| `003_Read_a_LISTING_File.md` | 244 | 17 | Read a LISTING File |
| `004_Understanding_Element_Tables.md` | 296 | 13 | Understanding Element Tables |
| `005_Understanding_Connection_Tables.md` | 280 | 12 | Understanding Connection Tables |
| `006_Extract_Pressure.md` | 251 | 11 | Extract Pressure |
| `007_Extract_Temperature.md` | 221 | 11 | Extract Temperature |
| `008_Extract_Flow_Rates.md` | 189 | 11 | Extract Flow Rates |
| `009_Convert_Results_to_DataFrame.md` | 324 | 15 | Convert Results to a pandas DataFrame |
| `010_Compare_Two_Simulations.md` | 276 | 15 | Compare Two Simulations |
| `011_Plot_Drawdown.md` | 230 | 18 | Plot Pressure Drawdown |
| `012_Create_PT_Diagrams.md` | 214 | 12 | Create Pressure–Temperature Diagrams |
| `013_History_Files.md` | 265 | 12 | History Files |
| `014_Common_LISTING_Errors.md` | 432 | 20 | Common LISTING File Errors |

### `source_code/` (10 files, 556,893 B)

| File | B | L | Nature |
|---|---|---|---|
| `API_INDEX.md` | 702 | 74 | Real documentation (API index) |
| `fixed_format_file.md` | 7,472 | 177 | **[RAW CODE]** `fixed_format_file.py` source |
| `geometry.md` | 13,835 | 338 | **[RAW CODE]** `geometry.py` source |
| `IAPWS97.md` | 19,951 | 502 | **[RAW CODE]** `IAPWS97.py` source |
| `mulgrids.md` | 209,226 | 4,311 | **[RAW CODE]** `mulgrids.py` source |
| `t2data.md` | 126,288 | 2,593 | **[RAW CODE]** `t2data.py` source |
| `t2grids.md` | 61,969 | 1,234 | **[RAW CODE]** `t2grids.py` source |
| `t2incons.md` | 13,835 | 288 | **[RAW CODE]** `t2incons.py` source |
| `t2listing.md` | 87,969 | 1,865 | **[RAW CODE]** `t2listing.py` source |
| `t2thermo.md` | 15,240 | 358 | **[RAW CODE]** `t2thermo.py` source |

The nine **[RAW CODE]** files contain verbatim PyTOUGH library source (module docstrings, imports, `def`/`class` bodies, comments) stored with a `.md` extension. They have **no Markdown headings**; a handful of `#` lines are Python comments (e.g. `# check Python version:`), not headings.

### `t2data/` (10 files, 3,110 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_What_is_t2data.md` | 440 | 38 | What is a t2data Object? |
| `002_Create_a_t2data_Object.md` | 325 | 16 | Create a t2data Object |
| `003_Read_an_INPUT_File.md` | 276 | 17 | Read an Existing INPUT File |
| `004_Write_an_INPUT_File.md` | 239 | 26 | Write an INPUT File |
| `005_Understanding_Simulation_Parameters.md` | 312 | 12 | Simulation Parameters |
| `006_Adding_Generators.md` | 281 | 13 | Generators |
| `007_Understanding_Time_Stepping.md` | 257 | 11 | Time Stepping |
| `008_Assigning_Initial_Conditions.md` | 223 | 10 | Initial Conditions |
| `009_Output_Control.md` | 270 | 10 | Output Control |
| `010_Common_INPUT_File_Mistakes.md` | 487 | 20 | Common INPUT File Mistakes |

### `t2grid/` (10 files, 3,073 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_What_is_a_t2grid.md` | 536 | 37 | What is a t2grid? |
| `002_Create_a_t2grid_From_a_mulgrid.md` | 433 | 37 | Create a t2grid from a Geometry |
| `003_Understanding_Blocks.md` | 339 | 19 | Understanding Blocks |
| `004_Understanding_Rocktypes.md` | 295 | 14 | What is a Rocktype? |
| `005_Assigning_Rocktypes.md` | 247 | 20 | Assigning Rocktypes |
| `006_Understanding_Connections.md` | 315 | 10 | Understanding Connections |
| `007_Block_Volumes.md` | 202 | 10 | Block Volumes |
| `008_Block_Neighbours.md` | 232 | 10 | Block Neighbours |
| `009_Checking_the_Grid.md` | 284 | 9 | Checking a TOUGH2 Grid |
| `010_Exporting_the_Grid.md` | 190 | 18 | Exporting a TOUGH2 Grid |

### `t2incon/` (10 files, 3,150 B)

| File | B | L | H1 |
|---|---|---|---|
| `001_What_is_t2incon.md` | 413 | 33 | What is a t2incon Object? |
| `002_Create_Initial_Conditions.md` | 264 | 22 | Create Initial Conditions |
| `003_Read_INCON_File.md` | 260 | 17 | Read an Existing INCON File |
| `004_Write_INCON_File.md` | 177 | 12 | Write an INCON File |
| `005_Assign_Pressure.md` | 292 | 10 | Assign Pressure |
| `006_Assign_Temperature.md` | 295 | 10 | Assign Temperature |
| `007_Assign_Saturation.md` | 284 | 10 | Assign Saturation |
| `008_Convert_SAVE_to_INCON.md` | 380 | 16 | Convert SAVE to INCON |
| `009_Block_Initial_Conditions.md` | 327 | 12 | Initial Conditions for Individual Blocks |
| `010_Common_INCON_Mistakes.md` | 458 | 20 | Common INCON Mistakes |

### `workflow/` (6 files, 23,216 B) — all have YAML frontmatter

| File | B | L | H1 (frontmatter `title`) |
|---|---|---|---|
| `001_Create_Your_First_Model.md` | 4,432 | 240 | Create Your First PyTOUGH Model (Create Your First PyTOUGH Model) |
| `002_Read_an_existing_INPUT_file_and_modify.md` | 3,429 | 182 | Read and Modify an Existing INPUT File |
| `003_adding_production_well.md` | 4,123 | 229 | Add a Production Well |
| `004_adding_Injection_well.md` | 4,032 | 239 | Add an Injection Well |
| `005_running_a_simulation.md` | 4,089 | 247 | Run a TOUGH2 or AUTOUGH2 Simulation |
| `006_read_listing_file.md` | 3,111 | 177 | Read a TOUGH2 LISTING File |

---

## 3. Suspicious files and anomalies

1. **`source_code/` is raw Python source, not documentation.** Nine of ten files are verbatim library code in `.md` clothing (confirmed by reading headers — module docstrings, LGPL notices, `from __future__ import`, NumPy imports). Only `API_INDEX.md` is a real doc. Consequences for the RAG:
   - 90% of corpus bytes; embedding these will dominate ingestion cost and token usage.
   - No headings to cite; chunking must fall back to code structure (top-level `class`/`def`).
   - They *can* be the highest-fidelity authority for API questions, but mixing raw code into a doc-retrieval store risks noise. **Recommendation: ingest as an optional `authority_level=source_code` collection, excluded by default.**
2. **Duplicate H1: `What is a LISTING File?`** — `glossary/012_LISTING_File.md` (76 L) and `listing/001_What_is_a_LISTING_File.md` (32 L) carry the same title and overlapping content (same variable lists, same INPUT→LISTING→PyTOUGH workflow). Retrieval will surface both; citations must distinguish them by file.
3. **Glossary vs tutorial near-duplicates.** The same concept is defined in `glossary/` and re-explained in a how-to section:
   - Block: `glossary/001_block.md` ↔ `t2grid/003_Understanding_Blocks.md`
   - Rocktype: `glossary/008_rocktype.md` ↔ `t2grid/004_Understanding_Rocktypes.md`
   - Connection: `glossary/002_connection.md` ↔ `t2grid/006_Understanding_Connections.md`
   - Node/Column/Layer: `glossary/007_node.md`, `glossary/003_column.md`, `glossary/004_layer.md` ↔ `grids/004_Understanding_Nodes_Columns_and_Layers.md`
   - File types (INPUT/LISTING/INCON/SAVE): `glossary/011–014` ↔ `t2data/010`, `listing/001`, `t2incon/001`
   These are complementary (definition vs. usage), not duplicates, but dedup logic should never collapse them.
4. **Inconsistent heading levels in `workflow/`.** Files begin `## Problem` then continue with H1-level `# Goal`, `# Prerequisites`, `# Overview`, `# Step N`. (`workflow/001` line 23: `## Problem`, line 29: `# Goal`.) Heading-tree extraction must tolerate heading levels that skip or go backwards (e.g. treat `# Step N` after `## Problem` as a child of the document, not of `Problem`).
5. **CRLF line endings everywhere.** `file` reports all files as `ASCII/UTF-8 text, with CRLF line terminators`. Parsers must strip `\r` (normalize to `\n`) before matching headings or hashing chunk content, or chunk IDs will drift.
6. **YAML frontmatter only in `glossary/` and `workflow/`.** 21 of 92 files have `---` frontmatter; the other 71 start directly with the H1. Frontmatter keys differ: glossary uses `title, category, difficulty, related, tags`; workflow adds `estimated_time` and `objects`. No other section carries machine-readable metadata — `title` must be parsed from the H1 there.
7. **No version metadata anywhere.** No file records a PyTOUGH version. The audit snapshot date is the only versionable fact unless the installed library is matched later.
8. **`file` misdetects several docs as "Python script, … executable".** Cosmetic only (heuristics trigger on script-looking content), but confirms the corpus was authored with a mix of doc and code content and passed through `file`-friendly tools on Windows.

---

## 4. Proposed metadata schema

One record per chunk. Proposed for ChromaDB documents + metadata.

```jsonc
{
  "chunk_id":      "string", // stable: sha256("<source_file>#<heading_path>")[:16]
  "source_file":   "string", // repo-relative path, e.g. "t2data/003_Read_an_INPUT_File.md"
  "title":         "string", // frontmatter `title` if present, else first H1
  "heading_path":  "string", // H1 > H2 [> H3] trail to the chunk, e.g. "Read an Existing INPUT File > Purpose"
  "section":       "string", // top-level directory: getting-started|glossary|grids|listing|source_code|t2data|t2grid|t2incon|workflow
  "authority_level":"string",// source_code|workflow|tutorial|glossary  (see below)
  "version":       "string", // corpus snapshot, e.g. "2026-07-31"; no PyTOUGH version in corpus
  "content":       "string"  // raw markdown text of the chunk (CRLF normalized)
}
```

### Field rules

- **`source_file`** — relative path from `knowledge_base/`; used as the citation shown to the user. Never the absolute host path.
- **`title`** — prefer frontmatter `title` (present in `glossary/`, `workflow/`); otherwise use the first `# ` heading. This avoids the "LISTING File" vs "What is a LISTING File?" mismatch between frontmatter and H1.
- **`heading_path`** — `H1 > H2 > H3` joined with `>`; for `source_code` chunks use the enclosing `class`/`def` name as the pseudo-heading (e.g. `mulgrids > class mulgrid`).
- **`chunk_id`** — hash of `source_file + "#" + heading_path` so IDs survive edits to body text but change when the location changes. Compute on normalized (LF) text.
- **`authority_level`** — ranked trust: `source_code` (verbatim library code; highest fidelity) > `workflow` (step-by-step guides) > `tutorial` (`getting-started`, `grids`, `listing`, `t2data`, `t2grid`, `t2incon`) > `glossary` (short conceptual definitions). Used for retrieval weighting and for the not-verified rule.
- **`version`** — the corpus carries no PyTOUGH version; set to the snapshot date and treat as a data-quality caveat, not an authority signal.
- **`content`** — normalized LF, frontmatter stripped, chunk body only.

### Proposed chunking rule

Split each document at `##` headings (sections are 9–85 lines in tutorials, so a single `##` section is already a good retrieval unit). For `source_code/`, split at top-level `class`/`def` instead. Store `heading_path` so every chunk knows its document trail.

### Example records

```
chunk_id:      a1b2c3d4e5f60718
source_file:   t2data/003_Read_an_INPUT_File.md
title:         Read an Existing INPUT File
heading_path:  Read an Existing INPUT File > Purpose
section:       t2data
authority_level: tutorial
version:       2026-07-31
content:       "PyTOUGH reads existing TOUGH2 INPUT files into a t2data object for editing and inspection."
```

```
chunk_id:      9f8e7d6c5b4a3921
source_file:   source_code/t2data.md
title:         t2data (raw source)
heading_path:  t2data > class t2data
section:       source_code
authority_level: source_code
version:       2026-07-31
content:       "<verbatim Python source of the t2data class>"
```
