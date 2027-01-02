/**
 * Every repeating timer and animation-frame site in src/ has a named owner.
 *
 * A new `setInterval(`, `requestAnimationFrame(`, or self-re-arming
 * `setTimeout(` in src/ fails this test until it is added below with the
 * owner that stops it (a disposer reachable from the app lifetime owner in
 * src/app/appLifetime.ts, a bound, or the frame scheduler). Counts are exact
 * per file, so a second site in an already-listed file also fails.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

type Kind = 'setInterval' | 'requestAnimationFrame' | 'setTimeout-rearm';
interface Site { readonly kind: Kind; readonly count: number; readonly owner: string }

const ACCEPTED: Record<string, readonly Site[]> = {
  'src/render/frameDemand.ts': [{ kind: 'setInterval', count: 1, owner: 'VisibleHeartbeat: runs only while started and visible; Viewer stops it on detachStreamingCloud/dispose' }],
  'src/app/streamingUiCoordinator.ts': [{ kind: 'setInterval', count: 1, owner: 'streaming status poll; endSession() clears it (lifetime: streaming session)' }],
  'src/ui/busyScan.ts': [{ kind: 'setTimeout-rearm', count: 1, owner: 'trail reset fade: two one-shot steps (fade out, then fade back in), dropped by a newer reset; not repeating' }],
  'src/ui/DebugOverlay.ts': [{ kind: 'setInterval', count: 1, owner: '?debug=1 refresh; stop() clears it (lifetime: viewer)' }],
  'src/ui/qualityControl.ts': [{ kind: 'setInterval', count: 1, owner: 'precision line refresh; runs only while the Performance panel is open, cleared on close and dispose' }],
  'src/ui/CommandPalette.ts': [{ kind: 'setInterval', count: 1, owner: 'refresh of the reasons on disabled rows; runs only while the palette is open, close() clears it' }],
  'src/ui/WorkflowController.ts': [{ kind: 'setInterval', count: 1, owner: 'record countdown; bounded to countdownSeconds, cancelCountdown() clears it' }],
  'src/render/frameScheduler.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'the render loop; FrameDemand.dispose() cancels it (lifetime: viewer)' }],
  'src/ui/pdfPreview/pdfPreviewPane.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'export preview redraw: one frame per scroll, zoom or resize, not repeating; dispose() cancels a pending one when the dialog closes' }],
  'src/perf/frameTelemetry.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'debug frame sampler; stop() cancels it via DebugOverlay.stop()' }],
  'src/app/workspace/workspaceShell.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot Data home refresh per batch of class-legend changes; the shell teardown cancels it' }],
  'src/app/sessionLog/sessionLogPage.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot repaint per batch of log entries; skipped once the page is disposed' }],
  'src/render/Viewer.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot: resize debounce (cancelled on dispose)' }],
  'src/ui/analyseSurfaceTiles.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot coalesced repaint; cancelled on tile teardown' }],
  'src/ui/onboarding/bootTour.ts': [{ kind: 'requestAnimationFrame', count: 2, owner: 'one-shot double-frame deferral of tour start' }],
  'src/ui/fieldSimulation/flowPulseLab.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot coalesced rainfall redraw, at most one pending frame' }],
  'src/app/fieldSimulation/fieldSimulationWorkerClient.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot yield to the next frame before a job runs on the page, when no worker is available' }],
  'src/ui/ColorbarOverlay.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot coalesced hover-marker redraw, at most one pending frame' }],
  'src/ui/MeasurePanel.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot coalesced profile-chart redraw on resize, at most one pending frame; the observer that queues it is disconnected when the row is rebuilt' }],
  'src/app/profileWorkbenchSection.ts': [{ kind: 'requestAnimationFrame', count: 2, owner: 'one-shot deferred run' }],
  'src/render/snapshot.ts': [{ kind: 'requestAnimationFrame', count: 2, owner: 'one-shot frame awaits: the capture present loop and the copy' }],
  'src/render/drawSignal.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot frame await' }],
  'src/perf/navDriver.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one frame per trajectory step; bounded by the trajectory, ?benchmark=nav only' }],
  'src/ui/panelChrome.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot deferred write of the dock clearance, only when the dock height changes; superseded by the next change and cancelled by the wireDockClearance disposer' }, { kind: 'setTimeout-rearm', count: 1, owner: 'toast countdown: one 500 ms step at a time while a toast is up, waiting while a dialog holds it; the next toast, a dismissal and a card taking its place clear it' }],
  'src/ui/stateStrip.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot deferred write of the measured strip height, only when the strip height changes; superseded by the next change' }],
  'src/ui/fieldSimulation/labGridPaint.ts': [{ kind: 'requestAnimationFrame', count: 3, owner: 'route/path draw-in bounded to its duration and cancelled by the grid; one-shot resize redraw cancelled by the onWidthChange disposer; both reached from the lab dispose' }],
  'src/ui/fieldSimulation/flowParticles.ts': [{ kind: 'requestAnimationFrame', count: 2, owner: 'flow-particle loop: runs only while on screen, visible, unpaused and motion allowed; FlowParticles.dispose() cancels it from the lab dispose' }],
  'src/app/deployCheck.ts': [{ kind: 'setInterval', count: 1, owner: 'new-deploy check tick every 5 minutes, fetching only while the tab is visible; cleared on the first new version found and by dispose() (lifetime: page)' }],
  'src/app/sessionSourceGate.ts': [{ kind: 'setInterval', count: 1, owner: 'source check on the load toast: shows the line after 400 ms and takes it back when the toast is free; cleared when the check ends or is cancelled' }],
  'src/app/groundComparisonWatch.ts': [{ kind: 'setInterval', count: 1, owner: 'input check of a drawn ground comparison; runs only while one is drawn, cleared when it is turned off, dropped or its dock is released' }],
  'src/ui/ProjectCard.ts': [{ kind: 'setTimeout-rearm', count: 1, owner: 'fade hand-off poll; bounded by FADE_WAIT_CEILING_MS' }],
  'src/ui/ClipPanel.ts': [{ kind: 'setTimeout-rearm', count: 1, owner: 'held clip step button repeat: runs only while a finger is down on it; pointerup, pointercancel, pointerleave and the click clear it' }],
  'src/ui/pressGuard.ts': [{ kind: 'setTimeout-rearm', count: 1, owner: 'one-shot end of a press: at most 5 s after it began, 100 ms after its release; the click, a cancelled press and the next press clear it' }],
  'src/render/clip/clipHandles.ts': [{ kind: 'requestAnimationFrame', count: 1, owner: 'one-shot coalesced live update per frame during a face-handle drag, at most one pending frame; the drag end cancels it' }],
};

const ROOT = join(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(name) && !/\.(test|d)\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** Drop comment-only lines so prose about timers does not count. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}

function scan(text: string): Map<Kind, number> {
  const src = code(text);
  const found = new Map<Kind, number>();
  const add = (k: Kind, n: number): void => { if (n) found.set(k, (found.get(k) ?? 0) + n); };
  add('setInterval', (src.match(/\bsetInterval\(/g) ?? []).length);
  add('requestAnimationFrame', (src.match(/\brequestAnimationFrame\(/g) ?? []).length);
  // setTimeout(name, …) inside the body of the function or const `name`.
  let rearm = 0;
  for (const m of src.matchAll(/(?:function\s+(\w+)\s*\(|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::\s*[\w<>| ]+)?\s*=>)/g)) {
    const name = m[1] ?? m[2];
    const body = src.slice(m.index! + m[0].length, m.index! + m[0].length + 2000);
    const end = body.search(/\n(?:\s{0,4})\}/);
    const scope = end >= 0 ? body.slice(0, end) : body;
    if (new RegExp(`setTimeout\\(\\s*${name}\\b`).test(scope)) rearm++;
  }
  add('setTimeout-rearm', rearm);
  return found;
}

describe('timer ownership', () => {
  const files = walk(join(ROOT, 'src'));
  const actual = new Map<string, Map<Kind, number>>();
  for (const f of files) {
    const found = scan(readFileSync(f, 'utf8'));
    if (found.size) actual.set(relative(ROOT, f).split('\\').join('/'), found);
  }

  it('every repeating timer / rAF site in src/ is listed with an owner', () => {
    const unowned: string[] = [];
    for (const [file, kinds] of actual) {
      for (const [kind, n] of kinds) {
        const listed = ACCEPTED[file]?.find((s) => s.kind === kind)?.count ?? 0;
        if (n !== listed) unowned.push(`${file}: ${n} ${kind} site(s), ${listed} listed`);
      }
    }
    expect(unowned).toEqual([]);
  });

  it('every listed site still exists', () => {
    const stale: string[] = [];
    for (const [file, sites] of Object.entries(ACCEPTED)) {
      for (const s of sites) {
        if (!s.owner.trim()) stale.push(`${file}: ${s.kind} has no owner`);
        if ((actual.get(file)?.get(s.kind) ?? 0) !== s.count) stale.push(`${file}: ${s.kind}`);
      }
    }
    expect(stale).toEqual([]);
  });
});
