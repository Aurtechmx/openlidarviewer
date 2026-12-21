# Research collaboration

OpenLiDARViewer ships with an evidence record: released numbers are meant to be
reproducible, and the validation legs are public. This page is for people
outside the project who want to test that record, or whose own work could fold
into it.

## Ways to contribute scientifically

- Reproduce a result. Run the offline suite from a clean clone
  ([REVIEWER_QUICKSTART.md](../governance/REVIEWER_QUICKSTART.md)) and say where your
  numbers differ from the reported ones. A mismatch is worth more than a match.
- Bring a dataset. Surveyed checkpoints, field-measured terrain, or a public
  cloud with a declared coordinate system let the tool be tested against ground
  truth instead of against itself. Only send data you are free to redistribute.
- Cross-check a method. Compare a DTM/DSM, contours, slope, or a measurement
  against PDAL, GDAL or another reference tool, and report both the agreement and
  the disagreement.
- Review the methodology. Read the validation reports and the method notes and
  say what is under-specified, unconvincing, or wrong.

Studies that test the viewer outside the data and assumptions the core project
already used are the most useful of all. A result that holds only on our own
fixtures tells us less than one that holds, or fails, on yours.

## What we can offer in return

Independent validation that gets folded in is credited to whoever did it, and
cited in the evidence record. If you are writing the work up, a co-authored
validation note is possible. None of this is an obligation.

## How to start

[Report a comparison](https://github.com/Aurtechmx/openlidarviewer/issues/new?template=scientific_comparison.yml) with the dataset, method, settings and results. To plan a study, [start a discussion](https://github.com/Aurtechmx/openlidarviewer/discussions). Email <info@aurtech.mx> first for anything you
would rather not post publicly.

## Citing the work

Cite the version DOI in the [release notes for the build you ran](https://github.com/Aurtechmx/openlidarviewer/releases). Check that [CITATION.cff](../../CITATION.cff) matches that version before using the citation GitHub offers. For an unpublished build, include the full commit SHA.
