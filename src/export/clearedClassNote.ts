/**
 * The wording every surface uses for a classification whose source classes
 * were cleared in the viewer (Clear classifications). Clearing sets every
 * point to class 1 (Unclassified), and a lasso, polygon or swap may set other
 * classes on the cleared layer afterwards, so the note states both and never
 * claims the file holds class 1 alone.
 */
export const CLEARED_CLASS_NOTE = 'source classes cleared in viewer; class 1 unless reclassified by hand since';

/**
 * The wording for source codes of unknown origin: a file written by an
 * earlier OpenLiDARViewer build said its classes were changed in the viewer
 * but not how (cleared, derived or edited by hand), or an OpenLiDARViewer
 * file streamed from disk whose record of it could not be read. Never the
 * producer's classes, never a hand edit.
 */
export const CLASS_ORIGIN_UNKNOWN_TEXT = "changed in an earlier OpenLiDARViewer build, or the file's record of it could not be read; not known to be the producer's classes";

/** The wording for derived codes made before the coordinate system of the scan was changed. Terrain does not read them. */
export const CLASS_FRAME_REPLACED_TEXT = 'derived before the coordinate system of the scan was changed; terrain does not read them until the scan is classified again';

/**
 * The wording for the producer's classes after hand edits in the viewer (this
 * session, or an earlier one the file records): no longer the producer's
 * classes as delivered.
 */
export const CLASSES_EDITED_IN_VIEWER_TEXT = "the producer's classes, edited by hand in the viewer";

/** The same wording at the start of a row or hint. */
export const CLASSES_EDITED_IN_VIEWER_LABEL = "The producer's classes, edited by hand in the viewer";

/** The sentence a load warning, the Classes panel and the Export panel show for such codes. */
export const CLASS_ORIGIN_UNKNOWN_NOTE = "Classes of unknown origin: an earlier OpenLiDARViewer build changed them and did not record how (cleared, derived or edited by hand). They are not read as the producer's classes.";
