import { describe, expect, it } from 'vitest';
import { describeRestore } from './confirmations';

describe('describeRestore', () => {
    it('names the directory of a single archive', () => {
        const { description } = describeRestore('web01', '/restore', ['root.pxar']);
        expect(description).toContain('The archive root is written into /restore.');
    });

    it('names a directory for each of several archives', () => {
        const { description } = describeRestore('web01', '/restore', ['root.pxar', 'etc.pxar']);
        expect(description).toContain('root into /restore/root, etc into /restore/etc');
    });
});
