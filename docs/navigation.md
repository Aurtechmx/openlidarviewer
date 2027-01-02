# Navigation

Besides orbiting a point cloud from outside, you can walk or fly through it. This page lists every mode, key and view control.

## Modes

Switch with the Orbit | Walk | Fly | Pan control at the bottom centre, or with the number keys. Frame all is in the dock, and the `R` key does the same. Embed mode (`?embed=1`) and `?ui=minimal` have no dock, so Frame all sits beside the mode control there.

| Mode | Best for |
|---|---|
| Orbit (`1`) | Inspecting an object, structure, or area from the outside |
| Walk (`2`) | Interiors, buildings, corridors, rooms, street-level scans |
| Fly (`3`) | Drone LiDAR, terrain, forests, large facilities, wide-area scans |
| Pan (`4` or `G`) | Sliding the view across a scan: the hand tool grabs the scene and drags it 1:1 |

Orbit is the default. Drag to orbit, right-drag to pan, scroll to zoom, and double-click a point to focus on it. In Pan, a drag grabs the scene and the grabbed point stays under the pointer; scrolling still zooms, and a one-finger touch drag pans too. Walk is first-person: WASD moves on the horizontal plane so you keep your height, and Space and C change height when you want to. Fly is free 6-DOF flight, where WASD follows the look direction so you go wherever you point.

## Controls

| Input | Action |
|---|---|
| W / A / S / D | Move through the scan |
| Mouse | Look around |
| Shift | Move faster (sprint) |
| Space | Move up |
| C / Ctrl | Move down |
| Esc | Release the cursor |
| R | Reset / re-frame the view |
| F | Focus on the point at the centre of the view |
| 1 / 2 / 3 / 4 | Orbit / Walk / Fly / Pan mode |
| G | Toggle the Pan (hand) tool from any mode |
| H | Show or hide the navigation panel |
| Arrow keys | Turn the view in Orbit, and move like W A S D in Walk and Fly |
| Middle-drag | Temporary grab: pan the view in any mode, release to continue |
| Double-click | Fly to the clicked point |

## Tools, panels, and shortcuts

| Input | Action |
|---|---|
| `?` | Open the searchable keyboard-shortcut sheet |
| Cmd-K / Ctrl-K | Open the command palette: every tool, mode, theme, and export, and Open from URL… and Open public dataset… once the start screen is gone |
| `M` | Measure tool |
| `I` | Inspect tool |
| `E` | Live probe (desktop): click a point to pin it in Inspect |
| Ctrl/Cmd-C (while Inspect holds a point) | Copy the point card, unless text is selected |
| `A` | Annotate tool |
| `V` | Save the current camera view |
| `B` | Show or hide the reference plane |
| `L` | Lasso volume tool |
| `T` / `O` / `P` | Camera presets: Top, Oblique, Planar |
| Ctrl/Cmd-Z | Undo the last edit (annotation or classification) |
| Ctrl/Cmd-Shift-Z, Ctrl/Cmd-Y | Redo |
| Delete / Backspace | Remove the selected annotation |
| Backspace, Ctrl/Cmd-Z (while measuring) | Remove the last point; with none placed, take back the last save or vertex move |
| Esc (while measuring) | Clear an open shape first; a second Esc leaves Measure |
| Hold Space (while a tool is active) | Temporarily hand the mouse back to camera navigation: rotate, pan, and zoom, then release to resume the tool. Move view on the active-tool pill does the same without a key, on a touch screen too |
| Right-click the scan | Context menu: focus the pivot on the point under the cursor, frame the scan, or jump to a standard view |

Bare-key shortcuts are ignored while you type in a text field.

## Views and projection

The Navigation button in the navigation bar (or `H`) opens a panel with the key legend and the Camera and Views rows. More, in the navigation bar, holds the axis views.

- Camera presets: Top, Iso, Oblique and Planar jump the camera to a named pose. Iso has no key.
- Axis views, under More: Top, Bottom, Front, Back, Left and Right look straight at one face of the scan, fitted to the visible bounds with a margin at each screen edge. More opens only when you click it, and the command palette lists the same six views.
- Ortho switches between perspective and a flat orthographic projection. Measurements use the 3D points either way. Scroll zoom in an orthographic view keeps the point under the cursor fixed.
- Plan looks straight down in parallel projection with the hand tool on the drag. Turning it off puts back the projection and navigation mode you had. Plan switches on once the camera has landed top-down. If the camera cannot reach top-down, Plan turns off and says "Plan view did not finish. Try Plan again."

## View cube

The view cube in the top-right corner turns with the camera. Each of its six faces, twelve edges and eight corners turns the camera to look from that direction, around the current pivot and at the current distance. A face also sets Plan view the way the axis-view buttons do, and an edge or corner turns Plan view off.

On a Z-up scan with a known coordinate system, the side faces read N, E, S and W. N is grid north, the direction of the map's Y axis, which is not true north. The N face's tooltip states where true north lies from grid north at the scan centre, or why no figure is given. A scan with a local or unknown coordinate system gets Front, Back, Left and Right instead.

From the keyboard, Tab enters the cube as one stop. The arrow keys move through all 26 views in a fixed order, Home and End jump to the first and last, and Enter or Space turns the camera. A view too thin to click at the current angle still takes focus: the cube outlines it and shows its name beside it.

The cube starts off on a desktop and on a phone-width screen, and is on once a scan opens on a tablet. Toggle compass in the command palette, or `?viewcube=1` and `?viewcube=0` in the address, switches it.

## Focus mode

Focus in the header, or Focus Mode in the command palette, closes both side rails and hides the header links so the scan has the window. The navigation bar, the view cube, the dock and the state strip stay. Exit focus or Esc brings each rail back as it was. Phones do not offer Focus mode.

## Mouse-look (pointer lock)

In Walk and Fly, click the scan to capture the cursor; the mouse then steers the view. A "click to look around" prompt stays up until the cursor is captured. Press `Esc` to release it.

## Speed

Movement speed scales with the size of the loaded scan, so the camera moves faster over a kilometre-wide survey than through a small room. A speed slider in the navigation bar tunes it further, and Shift sprints.

## Smooth camera

Frame and double-click focus glide the camera rather than snapping. Movement speed is the same at any frame rate, on a 30 fps or a 144 fps display.

## Up axis

Navigation follows the up axis of the active scan. LAS, LAZ, E57, XYZ, PCD, PTX, PTS and PNTS files are Z-up, and so is a PLY or OBJ with a coordinate system. A glTF or GLB file is Y-up. For a PLY or OBJ with no coordinate system the axis is read from its points, and you can change it under Coordinate system. "Up" stays up and the horizon stays level.
