import { describe, expect, it } from "vitest";
import { gradeText, shouldUseVision } from "@/lib/pdf/quality";

/**
 * The strings below are shortened but structurally faithful samples of what pdfjs
 * actually extracts from the two PDFs in `knowledge-base/` — a clean Sphinx page and a
 * damaged page from the scanned TOUGH2 manual. If the thresholds ever drift so that
 * these swap verdicts, ingestion silently gets worse, which is exactly what these
 * tests exist to catch.
 */

const CLEAN_SPHINX_PAGE = `PyTOUGH Documentation, Release 1.6.6

1.2.2 MULgraph geometry files

For this reason, a separate geometry file can be used to store the geometrical
information about the model. The geometry file contains the positions of the
column vertices, the columns themselves, and the layer structure of the model.

rename_blocks(blockmap = {}, fix_blocknames = True)

Renames blocks in the grid according to the specified block mapping. If
fix_blocknames is True, the block names are also converted to a standard form
before the mapping is applied. This is useful when importing grids that were
created by other software packages with different naming conventions.`;

const DAMAGED_SCAN_PAGE = `T   ABLE OF CONTENTS  LIST   OF   FIGURES  LIST   OF   TABLES  ........... ........
............ ...... ....... ........  Table 1. Table 2. Table 3. Table 4. Table 5.
T   ough2   U  s  er   ' s   G  u  i  d  e ,   V  e  r  s  i  o  n   2 . 0
.. . ... .. ..... .. . .. ... . 1  2  3  4  5  6  7  8  9`;

describe("gradeText", () => {
  it("passes a clean born-digital page", () => {
    const quality = gradeText(CLEAN_SPHINX_PAGE, false);
    expect(quality.verdict).toBe("good");
    expect(quality.reasons).toEqual([]);
  });

  it("rejects a damaged OCR page from the scanned manual", () => {
    const quality = gradeText(DAMAGED_SCAN_PAGE, false);
    expect(quality.verdict).toBe("bad");
    expect(quality.reasons.length).toBeGreaterThanOrEqual(2);
  });

  it("treats a near-empty page as bad regardless of other signals", () => {
    const quality = gradeText("Figure 3.2", false);
    expect(quality.verdict).toBe("bad");
  });

  it("flags an image-bearing page that carries little text", () => {
    // Long enough to clear the minimum-character gate, so the image signal is what
    // decides — this is the figure-page case, not the empty-page case.
    const caption = "Figure 5. Schematic of the vertical fracture model used in problem 3. ".repeat(4);
    const quality = gradeText(caption, true);
    expect(quality.verdict).not.toBe("good");
    expect(quality.reasons.join(" ")).toContain("image-bearing");
  });

  it("does not penalise legitimate short domain tokens", () => {
    const text = `The EOS module computes 3d flow in the x, y and z directions using
      the dx, dy and dz spacings supplied by the grid. Each of these values is read
      from the MESHMAKER section of the input file and applied to every block in
      the model domain before the simulation begins its first time step.`;
    expect(gradeText(text, false).verdict).toBe("good");
  });
});

describe("shouldUseVision", () => {
  it("always re-reads a bad page", () => {
    expect(shouldUseVision(gradeText(DAMAGED_SCAN_PAGE, false), false)).toBe(true);
  });

  it("re-reads a suspect page only when suspect pages are opted in", () => {
    const suspect = gradeText("Figure 5. " + "x ".repeat(400), true);
    expect(suspect.verdict).toBe("suspect");
    expect(shouldUseVision(suspect, false)).toBe(false);
    expect(shouldUseVision(suspect, true)).toBe(true);
  });

  it("never spends budget on a good page", () => {
    expect(shouldUseVision(gradeText(CLEAN_SPHINX_PAGE, false), true)).toBe(false);
  });
});
