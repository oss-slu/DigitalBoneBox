// Rendering validation for the Scene Editor - Issue #470.
// Checks that scenes are drawn the way they are saved: image order, image
// orientation, and image rotation, scaling and cropping. The visual review
// and the defects found are in docs/rendering-validation/README.md.
import { annotationPoints, displayedAnnotation, isPointerLineFor, labelEndIndex, objectsAt, renderScene, storeAnnotationGeometry, textBox } from "../js/sceneCanvas.js";

function image(id, overrides = {}) {
    return { id, src: `/api/images/${id}.jpg`, x: 0, y: 0, width: 200, height: 100, ...overrides };
}

const drawnImageIds = (svg) =>
    [...svg.querySelectorAll(".scene-image-object")].map((node) => node.getAttribute("href").replace(/^\/api\/images\/|\.jpg$/g, ""));

// Two overlapping images with a colored region linked to the bottom one.
function overlappingScene() {
    const back = image("back", { x: 0, y: 0, width: 200, height: 200 });
    const front = image("front", { x: 100, y: 100, width: 200, height: 200 });
    return {
        images: [back, front],
        annotations: [
            {
                type: "polygon",
                points: [[120, 120], [180, 120], [180, 180], [120, 180]],
                sourceImageId: "back",
                sourceImageFrame: { x: 0, y: 0, width: 200, height: 200 },
            },
        ],
    };
}

describe("Issue 472: image ordering", () => {
    it("draws images in the order of scene.images, first at the back", () => {
        const scene = { images: [image("a"), image("b"), image("c")], annotations: [] };
        const { svg } = renderScene(scene);

        expect(drawnImageIds(svg)).toEqual(["a", "b", "c"]);
        const indexes = [...svg.querySelectorAll(".scene-image-object")].map((node) => node.getAttribute("data-scene-image-index"));
        expect(indexes).toEqual(["0", "1", "2"]);
    });

    it("draws the new order after images are reordered", () => {
        const scene = { images: [image("a"), image("b"), image("c")], annotations: [] };
        scene.images.reverse();

        expect(drawnImageIds(renderScene(scene).svg)).toEqual(["c", "b", "a"]);
    });

    it("draws a linked annotation just above its own image, and a hand-drawn one above every image", () => {
        const scene = overlappingScene();
        scene.annotations.push({ type: "polygon", points: [[10, 10], [20, 10], [20, 20]] });
        const { svg } = renderScene(scene);
        const drawn = [...svg.querySelectorAll(".scene-image-object, [data-scene-annotation-index]:not(.scene-annotation-hit)")]
            .map((node) => (node.classList.contains("scene-image-object") ? `image ${node.getAttribute("data-scene-image-index")}` : `annotation ${node.getAttribute("data-scene-annotation-index")}`));

        expect(drawn).toEqual(["image 0", "annotation 0", "image 1", "annotation 1"]);
    });

    it("picks overlapping images in the same order they are drawn (topmost first)", () => {
        const scene = overlappingScene();
        scene.annotations = [];

        expect(objectsAt(scene, [150, 150])).toEqual([
            { kind: "image", index: 1 },
            { kind: "image", index: 0 },
        ]);
        scene.images.reverse();
        expect(objectsAt(scene, [150, 150])).toEqual([
            { kind: "image", index: 1 },
            { kind: "image", index: 0 },
        ]);
        expect(drawnImageIds(renderScene(scene).svg)).toEqual(["front", "back"]);
    });
});

describe("Issue 535: annotations stack with their source image", () => {
    const FRAME_200 = { x: 0, y: 0, width: 200, height: 200 };
    const onBack = (annotation) => ({ ...annotation, sourceImageId: "back", sourceImageFrame: FRAME_200 });
    const region = onBack({ type: "polygon", points: [[120, 120], [180, 120], [180, 180], [120, 180]], source: { type: "legacy-colored-region" } });
    const label = onBack({ type: "text", text: "Pubis", x: 130, y: 140, fontSize: 10, source: { type: "legacy-label" } });
    const pointer = onBack({ type: "line", x1: 120, y1: 150, x2: 190, y2: 150, source: { type: "legacy-pointer-line" } });
    const scene = (annotations, images = [image("back", { width: 200, height: 200 }), image("front", { x: 100, y: 100, width: 200, height: 200 })]) =>
        ({ images, annotations });
    /** The ids of the images and the indexes of the annotations, in the order they are drawn (back to front). */
    const drawOrder = (svg) => [...svg.querySelectorAll(".scene-image-object, [data-scene-annotation-index]:not(.scene-annotation-hit)")]
        .map((node) => (node.classList.contains("scene-image-object")
            ? node.getAttribute("href").replace(/^\/api\/images\/|\.jpg$/g, "")
            : Number(node.getAttribute("data-scene-annotation-index"))));

    it.each([["highlight", region], ["label", label], ["pointer line", pointer]])(
        "draws a back image's %s under the front image",
        (_, annotation) => {
            const { svg } = renderScene(scene([annotation]));

            expect(drawOrder(svg)).toEqual(["back", 0, "front"]);
        },
    );

    it.each([["highlight", region], ["label", label], ["pointer line", pointer]])(
        "picks the front image, not the back image's %s, where the front image covers it",
        (_, annotation) => {
            const hits = objectsAt(scene([annotation]), [145, 145]);

            expect(hits[0]).toEqual({ kind: "image", index: 1 });
            expect(hits).toContainEqual({ kind: "annotation", index: 0 });
        },
    );

    it("still picks a back image's annotation where no image covers it", () => {
        const visible = onBack({ type: "polygon", points: [[20, 20], [80, 20], [80, 80], [20, 80]] });

        expect(objectsAt(scene([visible]), [50, 50])[0]).toEqual({ kind: "annotation", index: 0 });
    });

    it("moves an image's annotations with it when the images are reordered", () => {
        const before = scene([region, label, pointer]);
        const after = { ...before, images: [...before.images].reverse() };

        expect(drawOrder(renderScene(after).svg)).toEqual(["front", "back", 0, 1, 2]);
        expect(objectsAt(after, [145, 145]).slice(0, 2)).toEqual([{ kind: "annotation", index: 2 }, { kind: "annotation", index: 1 }]);
    });

    it("keeps each image's annotations in their own list order", () => {
        const { svg } = renderScene(scene([pointer, region, label]));

        expect(drawOrder(svg)).toEqual(["back", 0, 1, 2, "front"]);
    });

    it("keeps hand-drawn annotations, and ones whose image was removed, above every image", () => {
        const handDrawn = { type: "polygon", points: [[120, 120], [180, 120], [180, 180]] };
        const orphan = { ...region, sourceImageId: "gone" };
        const drawn = renderScene(scene([handDrawn, region, orphan]));

        expect(drawOrder(drawn.svg)).toEqual(["back", 1, "front", 0, 2]);
        expect(drawn.unlinked).toBe(1);
    });

    it("draws a scene without overlapping images the same way as before", () => {
        const single = scene([region, label, pointer], [image("back", { width: 200, height: 200 })]);
        const { svg } = renderScene(single);

        expect(drawOrder(svg)).toEqual(["back", 0, 1, 2]);
        expect(objectsAt(single, [145, 145])[0]).toEqual({ kind: "annotation", index: 2 });
        expect(svg.querySelectorAll(".scene-layer-annotations polygon, .scene-layer-annotations text, .scene-layer-annotations polyline")).toHaveLength(3);
    });
});

describe("Issue 471: image orientation", () => {
    const drawn = (overrides) => renderScene({ images: [image("a", overrides)], annotations: [] }).svg.querySelector(".scene-image-object");

    it("draws an image with no rotation or flip exactly as the file is", () => {
        const node = drawn({ rotation: 0 });

        expect(node.hasAttribute("transform")).toBe(false);
        expect(node.getAttribute("preserveAspectRatio")).toBe("none");
        expect([node.getAttribute("width"), node.getAttribute("height")]).toEqual(["200", "100"]);
    });

    it("draws a saved rotation and flip about the image's center", () => {
        // 200x100 at (0, 0): the center is (100, 50).
        expect(drawn({ rotation: 90 }).getAttribute("transform")).toBe("rotate(90 100 50)");
        expect(drawn({ flipX: true }).getAttribute("transform")).toBe("translate(100 50) scale(-1 1) translate(-100 -50)");
        expect(drawn({ flipY: true }).getAttribute("transform")).toBe("translate(100 50) scale(1 -1) translate(-100 -50)");
    });

    it("flips first and then rotates, so a flipped image turns the same way as an unflipped one", () => {
        // SVG applies the right-most transform first.
        expect(drawn({ rotation: 90, flipX: true }).getAttribute("transform"))
            .toBe("rotate(90 100 50) translate(100 50) scale(-1 1) translate(-100 -50)");
    });
});

describe("Issue 473: image rotation, scaling, and cropping", () => {
    const outline = (svg) => svg.querySelector(".scene-selection-outline, .scene-crop-outline")
        .getAttribute("points").split(" ").map((point) => point.split(",").map(Number));
    const handle = (svg, corner) => {
        const node = svg.querySelector(`[data-corner="${corner}"]`);
        return [Number(node.getAttribute("x")) + 5, Number(node.getAttribute("y")) + 5];
    };
    const distance = ([ax, ay], [bx, by]) => Math.hypot(bx - ax, by - ay);
    const expectPoints = (actual, expected) => {
        expect(actual).toHaveLength(expected.length);
        actual.forEach(([x, y], index) => {
            expect(x).toBeCloseTo(expected[index][0]);
            expect(y).toBeCloseTo(expected[index][1]);
        });
    };

    it("keeps an image's proportions at every rotation", () => {
        for (const rotation of [0, 15, 45, 90, 180, 270, -30]) {
            const { svg } = renderScene({ images: [image("a", { rotation })], annotations: [] }, { selectedIndex: 0 });
            const [tl, tr, br] = outline(svg);

            expect(distance(tl, tr)).toBeCloseTo(200);
            expect(distance(tr, br)).toBeCloseTo(100);
        }
    });

    it("clips a cropped image to its crop area and rotates the crop with the image", () => {
        const { svg } = renderScene({
            images: [image("a", { x: 100, y: 100, rotation: 90, cropX: 20, cropY: 10, cropWidth: 100, cropHeight: 50 })],
            annotations: [],
        });
        const node = svg.querySelector(".scene-image-object");
        const clip = svg.querySelector(`${node.getAttribute("clip-path").slice(4, -1)} rect`);

        expect(node.parentNode.getAttribute("transform")).toBe("rotate(90 200 150)");
        expect(["x", "y", "width", "height"].map((name) => Number(clip.getAttribute(name)))).toEqual([120, 110, 100, 50]);
        expect([node.getAttribute("width"), node.getAttribute("height")]).toEqual(["200", "100"]);
    });

    it("outlines the part of a flipped, cropped image that is actually shown", () => {
        // The left quarter of the file is kept. Flipped horizontally, it is
        // drawn on the right: x 150 to 200.
        const scene = { images: [image("a", { flipX: true, cropX: 0, cropY: 0, cropWidth: 50, cropHeight: 100 })], annotations: [] };
        const { svg } = renderScene(scene, { selectedIndex: 0 });

        expectPoints(outline(svg), [[200, 0], [150, 0], [150, 100], [200, 100]]);
        expect(objectsAt(scene, [175, 50])).toEqual([{ kind: "image", index: 0 }]);
        expect(objectsAt(scene, [25, 50])).toEqual([]);
    });

    it("puts each handle on the corner it moves when the image is flipped", () => {
        const scene = { images: [image("a", { flipX: true, flipY: true })], annotations: [] };
        const { svg } = renderScene(scene, { selectedIndex: 0 });

        // The image's own top-left corner is drawn at the bottom right.
        expectPoints([handle(svg, "nw")], [[200, 100]]);
        expectPoints([handle(svg, "se")], [[0, 0]]);
    });

    it("outlines the draft crop where it is drawn while a flipped image's crop is edited", () => {
        const scene = { images: [image("a", { flipY: true, cropX: 0, cropY: 0, cropWidth: 200, cropHeight: 40 })], annotations: [] };
        const { svg } = renderScene(scene, { selectedIndex: 0, cropMode: true });

        expectPoints(outline(svg), [[0, 100], [200, 100], [200, 60], [0, 60]]);
    });
});

// Issues #474/#475: an annotation imported with an image has to stay on the
// same spot of the bone however the image is changed. These checks don't
// re-derive the math: they read the SVG transform the image itself is drawn
// with and check that each annotation point lands where that transform puts
// the same spot of the image.
const FRAME = { x: 100, y: 100, width: 200, height: 100 };

// Every way an image can be changed, alone and combined.
const TRANSFORMS = [
    {},
    { x: 160, y: 40 },
    { width: 300, height: 150 },
    { width: 120, height: 60, x: 20, y: 300 },
    { rotation: 15 },
    { rotation: 90 },
    { rotation: 225 },
    { rotation: -30 },
    { flipX: true },
    { flipY: true },
    { flipX: true, flipY: true },
    { flipX: true, rotation: 45 },
    { flipY: true, rotation: 270, width: 400, height: 200, x: -50, y: 10 },
    { cropX: 20, cropY: 10, cropWidth: 120, cropHeight: 60, rotation: 30, flipX: true },
];
const describeTransform = (change) => JSON.stringify(change);

/** A 2D affine matrix [a, b, c, d, e, f] from an SVG transform attribute (rotate/translate/scale). */
function parseTransform(value) {
    let matrix = [1, 0, 0, 1, 0, 0];
    const multiply = ([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) => [
        a1 * a2 + c1 * b2, b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2, b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1,
    ];
    for (const [, name, args] of (value || "").matchAll(/(\w+)\(([^)]*)\)/g)) {
        const [p, q = 0, r = 0] = args.trim().split(/[\s,]+/).map(Number);
        if (name === "translate") matrix = multiply(matrix, [1, 0, 0, 1, p, q]);
        else if (name === "scale") matrix = multiply(matrix, [p, 0, 0, args.includes(" ") ? q : p, 0, 0]);
        else if (name === "rotate") {
            const radians = (p * Math.PI) / 180;
            const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
            matrix = multiply(matrix, [1, 0, 0, 1, q, r]);
            matrix = multiply(matrix, [cos, sin, -sin, cos, 0, 0]);
            matrix = multiply(matrix, [1, 0, 0, 1, -q, -r]);
        } else throw new Error(`Unexpected transform ${name}`);
    }
    return matrix;
}

/**
 * Where the image is drawn: maps a point given in the annotation's frame
 * (the image's box when it was imported) to the screen, using only the
 * image's own drawn x/y/width/height and SVG transform.
 */
function imagePointMapper(svg) {
    const node = svg.querySelector(".scene-image-object");
    const transformed = node.getAttribute("transform") ? node : node.parentNode;
    const [a, b, c, d, e, f] = parseTransform(transformed.getAttribute("transform"));
    const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => Number(node.getAttribute(name)));
    return ([px, py]) => {
        const sx = x + ((px - FRAME.x) / FRAME.width) * width;
        const sy = y + ((py - FRAME.y) / FRAME.height) * height;
        return [a * sx + c * sy + e, b * sx + d * sy + f];
    };
}

const parsePoints = (node) => node.getAttribute("points").trim().split(/\s+/).map((point) => point.split(",").map(Number));
const expectNear = (actual, expected, tolerance = 0.01) => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach(([x, y], index) => {
        expect(Math.abs(x - expected[index][0])).toBeLessThan(tolerance);
        expect(Math.abs(y - expected[index][1])).toBeLessThan(tolerance);
    });
};
const linked = (annotation) => ({ ...annotation, sourceImageId: "bone", sourceImageFrame: FRAME });
const sourceImage = (change) => ({ id: "bone", src: "/api/images/bone.jpg", ...FRAME, ...change });

describe("Issue 474: highlight alignment", () => {
    const REGION = [[120, 110], [290, 105], [280, 195], [150, 180], [200, 150]];
    const region = linked({ type: "polygon", points: REGION, source: { type: "legacy-colored-region" } });

    it.each(TRANSFORMS.map((change) => [describeTransform(change), change]))(
        "keeps a colored region on the same spot of its image: %s",
        (_, change) => {
            const { svg } = renderScene({ images: [sourceImage(change)], annotations: [region] });
            const drawn = parsePoints(svg.querySelector(".scene-layer-annotations polygon"));

            expectNear(drawn, REGION.map(imagePointMapper(svg)));
        },
    );

    it("keeps object-style ({ x, y }) region points on the same spot too", () => {
        const objectRegion = { ...region, points: REGION.map(([x, y]) => ({ x, y })) };
        const { svg } = renderScene({ images: [sourceImage({ rotation: 60, flipY: true, width: 260, height: 130 })], annotations: [objectRegion] });

        expectNear(parsePoints(svg.querySelector(".scene-layer-annotations polygon")), REGION.map(imagePointMapper(svg)));
    });

    it.each(TRANSFORMS.filter((change) => change.cropWidth).map((change) => [describeTransform(change), change]))(
        "clips a region to exactly the part of its image that is shown: %s",
        (_, change) => {
            const { svg } = renderScene({ images: [sourceImage(change)], annotations: [region] });
            const clipId = svg.querySelector(".scene-layer-annotations polygon").parentNode.getAttribute("clip-path").slice(5, -1);
            const imageClip = svg.querySelector(`#${svg.querySelector(".scene-image-object").getAttribute("clip-path").slice(5, -1)} rect`);
            const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => Number(imageClip.getAttribute(name)));
            // The image's own clip rect, drawn with the image's transform.
            const [a, b, c, d, e, f] = parseTransform(svg.querySelector(".scene-image-object").parentNode.getAttribute("transform"));
            const shown = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
                .map(([px, py]) => [a * px + c * py + e, b * px + d * py + f]);

            expectNear(parsePoints(svg.querySelector(`#${clipId} polygon`)), shown);
        },
    );

    it("gives a region the same stroke width relative to its image at any size", () => {
        const strokeWidth = (change) => {
            const { svg } = renderScene({ images: [sourceImage(change)], annotations: [{ ...region, strokeWidth: 2 }] });
            return Number(svg.querySelector(".scene-layer-annotations polygon").getAttribute("stroke-width"));
        };

        expect(strokeWidth({})).toBeCloseTo(2);
        expect(strokeWidth({ width: 400, height: 200 })).toBeCloseTo(4);
        expect(strokeWidth({ width: 100, height: 50, rotation: 90 })).toBeCloseTo(1);
    });
});

describe("Issue 475: line and label alignment", () => {
    const LINE = [[130, 120], [210, 150], [260, 185]];
    const pointer = linked({ type: "arrow", points: LINE, strokeWidth: 1.5, source: { type: "legacy-pointer-line" } });
    const label = linked({ type: "text", text: "Iliac crest", x: 120, y: 112, fontSize: 10, source: { type: "legacy-label" } });
    const drawnLabel = (svg) => svg.querySelector(".scene-layer-annotations text");

    it.each(TRANSFORMS.map((change) => [describeTransform(change), change]))(
        "keeps a pointer line's points on the same spots of its image: %s",
        (_, change) => {
            const { svg } = renderScene({ images: [sourceImage(change)], annotations: [pointer] });

            expectNear(parsePoints(svg.querySelector(".scene-layer-annotations polyline")), LINE.map(imagePointMapper(svg)));
        },
    );

    it.each(TRANSFORMS.map((change) => [describeTransform(change), change]))(
        "keeps a label centered on the same spot of its image, upright and scaled with it: %s",
        (_, change) => {
            const { svg } = renderScene({ images: [sourceImage(change)], annotations: [label] });
            const node = drawnLabel(svg);
            const width = label.text.length * label.fontSize * 0.6;
            const [expected] = [[label.x + width / 2, label.y + label.fontSize / 2]].map(imagePointMapper(svg));
            const fontSize = Number(node.getAttribute("font-size"));
            const image = sourceImage(change);

            expect(fontSize).toBeCloseTo(label.fontSize * ((image.width / FRAME.width + image.height / FRAME.height) / 2));
            expectNear([[Number(node.getAttribute("x")), Number(node.getAttribute("y")) + fontSize / 2]], [expected]);
            expect(node.getAttribute("transform")).toBeNull();
        },
    );

    it("draws a label centered in its box, so text narrower than the estimate isn't pushed left", () => {
        const { svg } = renderScene({ images: [], annotations: [{ type: "text", text: "Ilium", x: 100, y: 50, fontSize: 20 }] });
        const node = drawnLabel(svg);

        // The box is 5 characters x 0.6em x 20px = 60px wide: 100 to 160.
        expect(node.getAttribute("text-anchor")).toBe("middle");
        expect(Number(node.getAttribute("x"))).toBeCloseTo(130);
    });

    it("centers every line of a multi-line label", () => {
        const { svg } = renderScene({ images: [], annotations: [{ type: "text", text: "Greater\ntrochanter", x: 100, y: 50, fontSize: 10 }] });
        const xs = [...drawnLabel(svg).querySelectorAll("tspan")].map((tspan) => Number(tspan.getAttribute("x")));

        // The longest line, "trochanter", sets the box: 10 x 0.6 x 10 = 60px.
        expect(xs).toEqual([130, 130]);
    });

    it("puts an arrow's head on the line's last point and scales it with the line", () => {
        const { svg } = renderScene({ images: [sourceImage({ width: 400, height: 200, rotation: 90 })], annotations: [pointer] });
        const line = svg.querySelector(".scene-layer-annotations polyline");
        const marker = svg.querySelector(`${line.getAttribute("marker-end").slice(4, -1)}`);

        expect(marker).not.toBeNull();
        // Marker sizes are in units of the stroke width unless set otherwise, so the head grows with the line.
        expect(marker.getAttribute("markerUnits")).toBeNull();
        expect(Number(line.getAttribute("stroke-width"))).toBeCloseTo(3);
    });

    // Issue #538 (R4 in docs/rendering-validation/README.md): labels stay
    // upright when their image is rotated, but pointer lines turn with it, so
    // the label is moved just enough to stay on the end of its line.
    const pairedLabel = { ...label, id: "label-1", source: { type: "legacy-label", boneId: "b", annotationId: "L1" } };
    const labelBox = { x: pairedLabel.x, y: pairedLabel.y, width: pairedLabel.text.length * 6, height: 10 };
    const touching = linked({
        type: "line", x1: labelBox.x + labelBox.width, y1: labelBox.y + 5, x2: 250, y2: 160,
        source: { type: "legacy-pointer-line", boneId: "b", annotationId: "L1" },
    });
    const drawnBox = (svg) => {
        const node = drawnLabel(svg);
        const fontSize = Number(node.getAttribute("font-size"));
        const width = pairedLabel.text.length * fontSize * 0.6;
        return { x: Number(node.getAttribute("x")) - width / 2, y: Number(node.getAttribute("y")), width, height: fontSize };
    };
    const gapTo = (box, [x, y]) => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height));
    const lineGap = (change, line = touching) => {
        const { svg } = renderScene({ images: [sourceImage(change)], annotations: [pairedLabel, line] });
        const [start] = parsePoints(svg.querySelector(".scene-layer-annotations polyline"));
        return gapTo(drawnBox(svg), start);
    };

    it.each([0, 45, 90, 180, 270, -30].map((rotation) => [rotation]))(
        "keeps a pointer line touching its upright label at %i degrees",
        (rotation) => {
            const { svg } = renderScene({ images: [sourceImage({ rotation })], annotations: [pairedLabel, touching] });

            expect(lineGap({ rotation })).toBeLessThan(0.01);
            expect(drawnLabel(svg).getAttribute("transform")).toBeNull();
        },
    );

    it.each(TRANSFORMS.map((change) => [describeTransform(change), change]))(
        "keeps a pointer line touching its label after flips, resizes, crops and combinations: %s",
        (_, change) => {
            expect(lineGap(change)).toBeLessThan(0.01);
        },
    );

    it("doesn't move a label on an untransformed, moved, resized or flipped image", () => {
        for (const change of [{}, { x: 160, y: 40 }, { width: 300, height: 150 }, { flipX: true }, { flipY: true }]) {
            const alone = drawnBox(renderScene({ images: [sourceImage(change)], annotations: [pairedLabel] }).svg);
            const withLine = drawnBox(renderScene({ images: [sourceImage(change)], annotations: [pairedLabel, touching] }).svg);

            expectNear([[withLine.x, withLine.y]], [[alone.x, alone.y]]);
        }
    });

    it("preserves a one-pixel gap on an untransformed image", () => {
        const line = { ...touching, x1: touching.x1 + 1 };
        const scene = { images: [sourceImage({})], annotations: [pairedLabel, line] };
        const { svg } = renderScene(scene);
        const box = drawnBox(svg);
        expect(box).toEqual(labelBox);
        expect(lineGap({}, line)).toBeCloseTo(1);
    });

    it.each([false, true])("keeps opposite pointers attached in either order (reverse=%s)", (reverse) => {
        const left = { ...touching, x1: labelBox.x, x2: labelBox.x - 50 };
        const lines = reverse ? [left, touching] : [touching, left];
        const scene = { images: [sourceImage({ rotation: 90 })], annotations: [pairedLabel, ...lines] };
        const { svg } = renderScene(scene);
        const box = drawnBox(svg);
        const drawn = svg.querySelectorAll(".scene-layer-annotations polyline");
        expect(drawn).toHaveLength(2);
        lines.forEach((line, index) => {
            const [start, tip] = parsePoints(drawn[index]);
            expect(gapTo(box, start)).toBeLessThan(0.01);
            expectNear([tip], [[line.x2, line.y2]].map(imagePointMapper(svg)));
        });
        expect(drawnLabel(svg).getAttribute("transform")).toBeNull();
    });

    it("preserves Atlas pointer alignment through rotation and reload", async () => {
        const { buildLegacyImages } = require("../../boneset-api/legacyImport");
        const { buildLegacyAnnotations } = require("../../boneset-api/legacyAnnotations");
        const { images } = await buildLegacyImages("atlas");
        const { annotations } = await buildLegacyAnnotations("atlas", images, {
            include: { labels: true, regions: true }, allImagesImported: true,
        });
        const labels = annotations.filter((item) => item.type === "text");
        expect(labels.length).toBeGreaterThan(10);
        const pairs = annotations.flatMap((line) => {
            const label = labels.find((item) => isPointerLineFor(line, item));
            if (!label) return [];
            const box = textBox(label);
            const end = labelEndIndex(line, box);
            return [{ line, label, end, gap: gapTo(box, annotationPoints(line)[end]) }];
        });
        expect(pairs.length).toBeGreaterThan(10);
        for (const rotation of [0, 45, 90, 180]) {
            const scene = { images: images.map((item) => ({ ...item, rotation })), annotations };
            const svg = renderScene(scene).svg;
            const reopened = renderScene(JSON.parse(JSON.stringify(scene))).svg;
            const geometry = (root) => [...root.querySelectorAll(".scene-layer-annotations text, .scene-layer-annotations polyline")]
                .map((node) => ["x", "y", "font-size", "points"].map((attr) => node.getAttribute(attr)));
            expect(geometry(reopened)).toEqual(geometry(svg));
            for (const { label, line, end, gap } of pairs) {
                if (gap > 2) continue;
                const box = textBox(displayedAnnotation(label, scene));
                const point = annotationPoints(displayedAnnotation(line, scene))[end];
                expect(gapTo(box, point)).toBeLessThanOrEqual(gap + 0.01);
            }
        }
    });

    it("leaves a label alone for a line that never touched it, or isn't its pointer line", () => {
        const apart = { ...touching, x1: labelBox.x + labelBox.width + 30 };
        const unrelated = { ...touching, source: { type: "legacy-pointer-line", boneId: "b", annotationId: "other" } };
        const alone = drawnBox(renderScene({ images: [sourceImage({ rotation: 90 })], annotations: [pairedLabel] }).svg);

        for (const line of [apart, unrelated]) {
            const box = drawnBox(renderScene({ images: [sourceImage({ rotation: 90 })], annotations: [pairedLabel, line] }).svg);
            expectNear([[box.x, box.y]], [[alone.x, alone.y]]);
        }
    });

    it("keeps a line created for a label (labelId) touching it on a rotated image", () => {
        const created = { ...touching, labelId: "label-1", source: undefined };

        expect(lineGap({ rotation: 90 }, created)).toBeLessThan(0.01);
    });

    it("selects the label where it is drawn on a rotated image", () => {
        const scene = { images: [sourceImage({ rotation: 90 })], annotations: [pairedLabel, touching] };
        const { svg } = renderScene(scene);
        const box = drawnBox(svg);
        // Click the corner of the label farthest from where its line meets it,
        // so the label, not the line drawn over its edge, is on top there.
        const [[endX, endY]] = parsePoints(svg.querySelector(".scene-layer-annotations polyline"));
        const x = endX < box.x + box.width / 2 ? box.x + box.width - 1 : box.x + 1;
        const y = endY < box.y + box.height / 2 ? box.y + box.height - 1 : box.y + 1;

        expect(objectsAt(scene, [x, y])[0]).toEqual({ kind: "annotation", index: 0 });
    });

    it("doesn't store the move, so saving and reopening draws the label in the same place", () => {
        const scene = { images: [sourceImage({ rotation: 90 })], annotations: [{ ...pairedLabel }, touching] };
        const before = renderScene(scene).svg;
        const stored = { ...scene.annotations[0] };
        storeAnnotationGeometry(scene.annotations[0], displayedAnnotation(scene.annotations[0], scene), scene);

        expect(scene.annotations[0].x).toBeCloseTo(stored.x);
        expect(scene.annotations[0].y).toBeCloseTo(stored.y);
        const reopened = JSON.parse(JSON.stringify(scene));
        const after = renderScene(reopened).svg;
        expect(drawnBox(after)).toEqual(drawnBox(before));
        const points = (svg) => parsePoints(svg.querySelector(".scene-layer-annotations polyline"));
        expectNear(points(after), points(before));
        expect(gapTo(drawnBox(after), points(after)[0])).toBeLessThan(0.01);
    });
});
