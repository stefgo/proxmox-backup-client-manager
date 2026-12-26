import { describe, expect, it } from 'vitest';
import { appendLiveLog, LIVE_LOG_CUT } from './liveLog';

describe('appendLiveLog', () => {
    it('starts and continues a log', () => {
        expect(appendLiveLog(undefined, 'a')).toEqual(['a']);
        expect(appendLiveLog(['a'], 'b')).toEqual(['a', 'b']);
    });

    it('drops the oldest frames beyond the limit and says so once', () => {
        const cut = appendLiveLog(['aa', 'bb'], 'cc', 4);
        expect(cut).toEqual([LIVE_LOG_CUT, 'bb', 'cc']);
        expect(appendLiveLog(cut, 'dd', 4)).toEqual([LIVE_LOG_CUT, 'cc', 'dd']);
    });

    it('keeps saying so when a later frame fits', () => {
        expect(appendLiveLog([LIVE_LOG_CUT, 'a'], 'b', 4)).toEqual([LIVE_LOG_CUT, 'a', 'b']);
    });

    it('keeps the newest frame even when it is over the limit by itself', () => {
        expect(appendLiveLog(['a'], 'bbbbbb', 4)).toEqual([LIVE_LOG_CUT, 'bbbbbb']);
    });
});
