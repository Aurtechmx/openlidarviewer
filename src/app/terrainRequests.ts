/**
 * terrainRequests.ts
 *
 * One order for every terrain analysis the user asks for, whichever control
 * asked. A ticket is taken at the click; a request is accepted once it is known
 * to be possible. The accepted request with the newest ticket is the current
 * one: accepting it cancels the one before, and an older ticket is refused.
 */

/** Why a request's signal was aborted. */
type TerrainStop = 'superseded' | 'cancelled' | 'cleared';

export interface TerrainRequest {
  readonly id: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  /** The user's own cancel. */
  cancel(): void;
  stoppedBy(): TerrainStop | null;
}

export class TerrainRequests {
  private _tickets = 0;
  private _accepted = 0;
  private _live: ((why: TerrainStop) => void) | null = null;

  /** A click: its place in the order, changing nothing yet. */
  ticket(): number {
    return ++this._tickets;
  }

  /** Make the ticket's request the current one, or null when a newer one already is. */
  begin(ticket: number = this.ticket()): TerrainRequest | null {
    if (ticket <= this._accepted) return null;
    this._live?.('superseded');
    this._accepted = ticket;
    const controller = new AbortController();
    let why: TerrainStop | null = null;
    const stop = (by: TerrainStop): void => {
      if (why !== null) return;
      why = by;
      controller.abort();
    };
    this._live = stop;
    return {
      id: ticket,
      signal: controller.signal,
      isCurrent: () => this._accepted === ticket,
      cancel: () => stop('cancelled'),
      stoppedBy: () => why,
    };
  }

  /** The accepted request's id. */
  get current(): number {
    return this._accepted;
  }

  /** Stop the current request: the scan, its classes or its frame went away. */
  clear(): void {
    this._live?.('cleared');
    this._live = null;
  }
}
