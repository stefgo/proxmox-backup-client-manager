/** As much as the agent keeps of a run by default (`logCapBytes`). */
export const LIVE_LOG_MAX_CHARS = 256 * 1024;

export const LIVE_LOG_CUT = '[... earlier output omitted while the run is live ...]\n';

/**
 * Appends a frame to a running run's output and drops the oldest ones beyond the limit. A
 * restore that lists its files writes a line per file, and all of it used to stay in the
 * page. The newest frame is always kept, however large.
 */
export function appendLiveLog(
    frames: string[] | undefined,
    output: string,
    maxChars = LIVE_LOG_MAX_CHARS,
): string[] {
    const wasCut = frames?.[0] === LIVE_LOG_CUT;
    const all = [...(wasCut ? frames.slice(1) : frames ?? []), output];

    let size = all.reduce((sum, frame) => sum + frame.length, 0);
    let first = 0;
    while (size > maxChars && first < all.length - 1) size -= all[first++].length;

    return wasCut || first > 0 ? [LIVE_LOG_CUT, ...all.slice(first)] : all;
}
