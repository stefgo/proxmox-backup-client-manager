import { describe, expect, it } from "vitest";
import { restoreTargets } from "./restoreTargets.js";

describe("restoreTargets", () => {
    it("puts a single archive into the chosen directory", () => {
        expect(restoreTargets("/restore", ["root.pxar"])).toEqual([{ archive: "root.pxar", targetPath: "/restore" }]);
    });

    it("gives each of several archives a directory of its own", () => {
        expect(restoreTargets("/restore/", ["root.pxar", "etc.pxar"])).toEqual([
            { archive: "root.pxar", targetPath: "/restore/root" },
            { archive: "etc.pxar", targetPath: "/restore/etc" },
        ]);
        expect(restoreTargets("/", ["a.pxar", "b.pxar"]).map((t) => t.targetPath)).toEqual(["/a", "/b"]);
    });

    it("counts an archive named twice once", () => {
        expect(restoreTargets("/restore", ["root.pxar", "root.pxar"])).toEqual([
            { archive: "root.pxar", targetPath: "/restore" },
        ]);
    });
});
