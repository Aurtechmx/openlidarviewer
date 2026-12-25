// The application stylesheet, split from one 9,004-line src/style.css into
// ordered section files for navigation. This is a PURE, order-preserving
// partition: the imports below run top-to-bottom in the same order the sections
// appeared in the original file, and Vite concatenates imported CSS in import
// order, so the cascade is byte-for-byte unchanged. tests/styleCssPartition.test.ts
// proves that concatenating these files reproduces the original exactly, so no
// rule may be reordered, merged, or dropped by editing this list out of order.
//
// Keep this list in cascade order. A later file's rules beat an earlier file's
// at equal specificity, exactly as later rules did in the single sheet.

import './01-tokens.css'; // Design tokens: brand palette, spacing scale, radii, motion, type scale (:root).
import './02-overlays-chrome.css'; // Top-edge chrome and overlays: workflow-recorder badge, command palette, header theme toggle, full-screen toggle.
import './03-theme-rails.css'; // Field and High contrast interface palettes. They override the base tokens, so they stay in place right after 01.
import './10-stage.css'; // Stage container and canvas overlay.
import './20-topbar.css'; // Top bar: brand mark and lock glyph.
import './30-empty-state.css'; // Empty state: hero, splash, workflow rail, sample and tour, catalog panel, open-from-URL.
import './40-inspector.css'; // Inspector panel: streaming layout, collapsible sections, per-layer CRS badges, Visuals Studio, filters, rendering controls.
import './45-dock-and-panels.css'; // Tool dock and backend indicator, developer performance overlay, streaming COPC panel, progress toast.
import './50-navigation-bar.css'; // Navigation bar: mode-switcher triangle, speed slider, controls HUD, orthographic toggle.
import './55-micro-interactions.css'; // Micro-interactions: keyboard focus, entrance motion, health pulse, version mark.
import './56-inspector-panels.css'; // Inspector sub-panels: export buttons, saved views, provenance and CRS, profile card, session stats, project-ready summary.
import './57-busy-scan.css'; // Busy scan: the shared waiting indicator for long operations.
import './60-measure-inspect.css'; // Measure tool overlay and Inspect tool marker with its floating info card.
import './65-mobile-touch.css'; // Mobile and touch: safe-area insets, the file-picker button, phone layout.
import './70-measurement-panels.css'; // Measurement toolkit and toolbar: annotation markers, inline editor, hint bar, kind picker, icon controls, tooltip, panel stack.
import './72-panel-rails.css'; // Left and right panel rails: one-tap collapse, scroll hygiene, scrollbar styling.
import './73-desktop-workspace.css'; // Desktop left-rail workspace: Data/Work/Analyse/Output mode tabs over one-at-a-time mode hosts.
import './74-inspector-profile.css'; // Inspector active rail and profile deliverable: resize grip, profile chart, photometric witness, sampler, station table.
import './76-classification.css'; // Classification legend and manual classification-edit panel.
import './78-shortcuts-recorder-tour.css'; // Keyboard shortcut sheet, workflow-recorder settings popup, onboarding tour overlay.
import './79-annotations-panel.css'; // Annotations panel.
import './80-modal-system.css'; // Help overlay, reusable accessible modal, result-focus surface, styled confirm dialog, live-probe readout.
import './80b-sheet-preview.css'; // Export dialogs' page preview: settings beside the PDF on a desktop, Settings and Preview tabs on a phone.
import './83-mobile.css'; // Mobile collapsible side panels, desktop additions, and mobile and error-handling styles.
import './86-dataset-intel-analyse.css'; // Dataset Intelligence card, Get-Started stepper, Analyse panel.
import './89-data-fitness.css'; // Data Fitness scorecard.
import './90-converter-export.css'; // Batch format converter, in-project Export/Convert panel, clip-box panel.
import './92-terrain-verdict.css'; // Terrain assessment verdict, supporting metrics, recommended workflow, terrain products, surface-model tiles.
import './94-scan-type.css'; // Object-scan panel and segmented scan-type override.
import './95-buttons.css'; // Unified button system.
import './96-phone-sheet-story.css'; // Phone bottom-sheet, landscape-phone canvas, Dataset Story card and Export Health.
import './97-contour-studio.css'; // Contour Studio: launcher, workspace, evidence ladder, export section.
import './98-layer-health.css'; // Colorbar legend overlay and Layer Health card: spatial facts and compatibility.
import './98b-process-studio.css'; // Process Studio panel: adaptive stages, product eligibility and QA checks.
import './98c-range-workbench.css'; // Range Frame Workbench: structured-data launcher, acquisition-grid raster, legend and per-frame diagnostics.
import './98d-feature-candidates.css'; // Feature candidates: classified-scan launcher and the building/conductor candidate-review list.
import './98e-observatory.css'; // Observatory panel: section layout and the origin/basis/suggested-station chip badges.
import './98f-labs.css'; // Field Simulation Labs: colour-map legend ramps, pattern swatches, grid frame and caveat banner.
import './99-mobile-gui-refresh.css'; // Mobile GUI refresh (v0.6.x) and the landscape-phone left rail.
import './99y-tool-launcher.css'; // Tools-tab launcher: tool rows with their key chips, session counts, and the compact strip.
import './99y2-results-shelf.css'; // Results shelf: the rail-footer toggle and its grouped list of session results.
import './99y2b-focus-mode.css'; // Focus mode: the header control, and the chrome that steps aside while it is on.
import './99y3-workspace-polish.css'; // Left-rail polish: one task surface per mode, hairline sections, task title type, route transitions.
import './99y4-tablet-touch.css'; // Tablet touch targets: 44 px floor and 48 px close and Frame all on large touch screens, outside the rails, dock and dialogs.
import './99y5-active-tool.css'; // Active-tool pill: the pointer tool in use, its Finish and Cancel, and the clip chip.
import './99y6-lit-track.css'; // Step track: dots and lines, the workspace tab bar as a track, the go and beam pills, quiet buttons, chips, fact lines and wells.
import './99y6b-lit-tools.css'; // Tools tab in the step-track look: tool rows, the measure bar and list, the active-tool pill, the annotation card and list, the clip box, the inspect card.
import './99y6d-lit-data.css'; // Data tab, Classes page, Field Simulation labs and streaming panel on the step track: heading and fact lines, share bar, link rows, result card, lab stages, go pills.
import './99y6e-lit-shell.css'; // Step track look on the shell: start screen and load status, top bar and scene controls, command palette, confirm dialogs and notices, batch converter, shortcut sheet and help.
import './99y6c-lit-export.css'; // Export surfaces on the step track: the Export tab rail, the sheet dialog footers and Contour Studio, each with one beam export.
import './99y6a-lit-analyse.css'; // Analyse tab on the step track: the home rail and its branch rows, the terrain result, the classifier run track.
import './99y6f-lit-workbench.css'; // Profile Workbench on the step track: one bright button that follows the section's state, chips, quiet buttons, the figures in a well, notices with the amber dot.
import './99y6g-lit-run-card.css'; // Run card for a running analysis (emblem, title, elapsed time, stage track) and the Contours in 3D layer card.
import './99y6g-lit-shelf.css'; // Results shelf rows, the measure result card, the Clip box card, the streaming panel's quiet actions and the navigation toggle in the step-track look.
import './99y7-reading-space.css'; // Room around explanatory text: gaps between paragraphs and groups, and a readable line length for prose.
import './99y6h-terrain-inspection.css'; // Terrain inspection: the panel's lists, map and fields, its phone sheet, and the button beside the terrain result.
import './99y6h-profile-sightline.css'; // Line-of-sight panel of the Profile Workbench: its fields, status and interval list.
import './99y8-information-loss.css'; // Information loss block: the changes of a conversion per file, in the batch converter and the Export tab.
import './99y8-image-windows.css'; // Image layers drawn in windows: the row's status line and Retry, and the web address dialog.
import './99y8b-checkpoint-review.css'; // Checkpoint review: the paged checkpoint table and the panel that lists checkpoints beside the scan.
import './99y9-boundary-analysis.css'; // Analyse by boundary: plan drawing, fact list and summary tables.
import './99y9-reference-terrain.css'; // Open reference terrain: choices, facts of the file, what blocks the comparison and the figures.
import './99y9-tile-index.css'; // Tile index dialog: header rectangles, the tile table and the facts of the selected tile.
import './99y9-report-series.css'; // Report series dialog: the item list with its order buttons, the choices and the page status.
import './99y9-survey-area-search.css'; // Find surveys for this area: its form, the values it sends, the counts and the tile list.
import './99y9b-repeat-analysis.css'; // Repeat analysis: the step list, the checkpoint columns and the table of checks.
import './99y9c-survey-points.css'; // Survey points in the checkpoint dialog: the declared facts, the frame confirmation and the role controls.
import './99y9d-side-panels-together.css'; // Side panels open at the same time: the shared right edge, the docked workbench and the phone bar.
import './99z-forced-colors.css'; // Windows High Contrast / forced-colors — the final override block.
