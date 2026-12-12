# Design notes

Why OpenLiDARViewer behaves the way it does. Each decision below ties to a user need and the trade-off it accepts.

## Local-first, no upload

Files are read and rendered in the browser, and nothing is sent to a server. Scan data is often sensitive (private sites, client work) and large, so an upload would be slow and would put that data at risk; reading locally removes both problems. The cost is that the point cloud can't travel inside a shared session file. A session carries the analysis without the scan, so a recipient has to open it alongside the same scan.

## Trust signals

Measurements, terrain surfaces and derived classes each carry a visible trust signal, and the app declines to present a confident number the data can't support. Survey work needs to know how far to trust a value as well as the value itself. The cost is more on screen than a bare number, and some results are flagged as caution or refused outright: a measurement with an endpoint in empty space reads red, and filled-in ground is marked apart from measured ground.

## Instant analysis on drop

When a scan opens, the most relevant analysis is offered as one button, and with a second scan a before/after comparison is offered, so the user does not have to hunt for the right tool. The heavy work waits for that click instead of starting automatically, so opening a large file stays fast.

## One next step per panel

Each panel has one bright button for the usual next step, and work that has an order is drawn as a track of dots that shows what is done and what comes next. The cost is that the other actions are quieter and take a second look to find. Amber is kept for notices and for choices that discard work, so a caution does not read as the next step. The rules are in [ux/PRINCIPLES.md](ux/PRINCIPLES.md).

## One way to open a session

A saved `.olvsession` opens the same way whether it's dragged onto the window, picked through Open, or loaded from the Measurements panel. To route it, the app inspects every opened file (scan or session) first; the check costs almost nothing.

## Cited and reproducible

Quality thresholds and capture-provenance bounds reference published literature, and an analysis can be saved and reopened to the same state, because field and survey results often have to be defended. Some assessments therefore read as conservative: the grade errs toward what the data can prove.
