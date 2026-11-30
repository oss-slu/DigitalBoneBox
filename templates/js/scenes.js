import { OPEN_SCENE_EVENT, SCENES_CHANGED_EVENT, SHOW_IN_VIEWER_EVENT, sceneSources, readableName } from "./sceneLinks.js";
import { renderScene, displayedAnnotation, objectsAt, storeAnnotationGeometry, textBox } from "./sceneCanvas.js";
import { describeImageView, withIntendedViews } from "./sceneImageViews.js";
import {
    DEFAULT_HIGHLIGHT_COLOR,
    DEFAULT_HIGHLIGHT_OPACITY,
    DEFAULT_LINE_COLOR,
    DEFAULT_TEXT_COLOR,
    anchorOnBox,
    clampHighlightOpacity,
    clampStrokeWidth,
    describeAnnotation,
    isPointerLineFor,
    labelEndIndex,
    moveAnnotationPoint,
    reanchorPointerLine,
    resizeText,
    toColorInputValue,
    translateAnnotation,
} from "./sceneAnnotations.js";

const SCENES_URL = "/api/scenes";

export class SceneApiError extends Error {
    constructor(status, message, body = null) {
        super(message);
        this.status = status;
        this.body = body;
    }
}

async function request(path = "", options = {}) {
    let response;
    try {
        response = await fetch(`${SCENES_URL}${path}`, {
            ...options,
            headers: { "Content-Type": "application/json", ...(options.headers || {}) },
        });
    } catch {
        throw new SceneApiError(0, "Network error");
    }

    if (response.status === 204) return null;

    let body = null;
    try {
        body = await response.json();
    } catch {
        body = null;
    }
    if (!response.ok) {
        throw new SceneApiError(response.status, (body && body.error) || `HTTP ${response.status}`, body);
    }
    return body;
}

const scenePath = (sceneId) => `/${encodeURIComponent(sceneId)}`;

export async function listScenes() {
    const body = await request();
    return body.scenes;
}

/**
 * Creates a scene: blank, or with `content` ({ name?, images, annotations,
 * importLog? }) to store a working copy as a new scene in one request.
 * @param {object} [content]
 * @returns {Promise<object>} The new scene.
 */
export function createScene(content = {}) {
    return request("", { method: "POST", body: JSON.stringify(content) });
}

export function getScene(sceneId) {
    return request(scenePath(sceneId));
}

export function renameScene(sceneId, name) {
    return request(scenePath(sceneId), { method: "PATCH", body: JSON.stringify({ name }) });
}

/**
 * Stores a scene's whole working copy in one request (Issues #451/#452). The
 * arrays are always sent together so the stored scene is one coherent state.
 * @param {string} sceneId
 * @param {{images: object[], annotations: object[], importLog?: object[], name?: string, baseUpdatedAt?: string}} content
 *   `baseUpdatedAt` is the version this copy was loaded from; the server
 *   answers 412 if the stored scene has changed since.
 * @returns {Promise<object>} The saved scene.
 */
export function saveScene(sceneId, content) {
    return request(scenePath(sceneId), { method: "PUT", body: JSON.stringify(content) });
}

/**
 * Creates an independent copy of a scene's last saved version (Issue #455).
 * @param {string} sceneId
 * @returns {Promise<object>} The new scene.
 */
export function duplicateScene(sceneId) {
    return request(`${scenePath(sceneId)}/duplicate`, { method: "POST", body: "{}" });
}

/**
 * Publishes a scene for the general bone viewer, or makes it a draft again
 * (Issues #458, #459). Only the status changes, never the scene's content.
 * @param {string} sceneId
 * @param {"draft"|"published"} status
 * @returns {Promise<object>} The scene's updated summary.
 */
export function setSceneStatus(sceneId, status) {
    return request(`${scenePath(sceneId)}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
}

/**
 * A scene's publication status. Scenes without one (saved before statuses
 * existed) are drafts, matching the server.
 * @param {object} scene
 * @returns {"draft"|"published"}
 */
export function sceneStatusOf(scene) {
    return scene && scene.status === "published" ? "published" : "draft";
}

export function deleteScene(sceneId) {
    return request(scenePath(sceneId), { method: "DELETE" });
}

/**
 * Builds the scene objects for an existing bone's images, and optionally its
 * annotations, to add to the working copy. Issues #466, #467. Nothing is
 * stored until the scene is saved (Issue #451).
 * @param {string} sceneId
 * @param {string} boneId
 * @param {string[]} [filenames] which of the bone's images to add (default: all)
 * @param {{ labels?: boolean, regions?: boolean }} [annotations] which annotations to add (default: none)
 * @param {number} [originY] where the new row of images starts
 * @returns {Promise<{ images: object[], annotations: object[], importLogEntry: object,
 *   imported: { boneId: string, name: string, count: number },
 *   importedAnnotations?: { labels: number, lines: number, regions: number }, warnings: object[] }>}
 */
export function importLegacyImages(sceneId, boneId, filenames, annotations, originY) {
    const body = { boneId };
    if (filenames) body.filenames = filenames;
    if (annotations) body.annotations = annotations;
    if (originY !== undefined) body.originY = originY;
    return request(`${scenePath(sceneId)}/import-legacy`, {
        method: "POST",
        body: JSON.stringify(body),
    });
}

/**
 * Turns an API error into a message a user can act on.
 * @param {Error} error
 * @param {"rename"|"load"|"open"|"create"|"delete"|"import"|"save"|"duplicate"} context
 */
export function describeError(error, context) {
    const status = error instanceof SceneApiError ? error.status : 0;
    switch (status) {
        case 0:
            return "Couldn't reach the server. Check your connection and try again.";
        case 400:
            if (context === "rename") return "Enter a scene name (up to 100 characters).";
            if (context === "save") return `The scene couldn't be saved: ${error.message}.`;
            return `The request was rejected: ${error.message}.`;
        case 404:
            if (context === "import" && !/scene not found/i.test(error.message)) {
                return "That item has no saved content to import.";
            }
            return "This scene is no longer available. It may have been deleted.";
        case 409:
            return "Another scene already uses that name. Choose a different name.";
        case 412:
            return "This scene was changed somewhere else after you opened it.";
        case 413:
            return "This scene is too large to save. Remove or replace a large image and try again.";
        case 422:
            return "That item has no images to import. Choose a different bone.";
        case 423:
            return "The scene is busy right now (another save is in progress). Try again in a moment.";
        case 429:
            return "Too many requests. Wait a moment and try again.";
        case 503:
            return "Scene storage is not configured; try again later or contact the project maintainer.";
        default:
            return "Something went wrong on the server. Try again.";
    }
}

// `active` is the in-browser working copy that every edit and import changes;
// nothing is stored until the user saves (Issue #451). `saved` is the last
// version the server confirmed. Unsaved changes are tracked by revision
// counters instead of comparing the two copies, which can hold megabytes of
// base64 image data. `activeToken` changes whenever a different scene (or
// none) becomes active, so a slow response can tell it no longer belongs to
// the open working copy.
const state = {
    scenes: [],
    active: null,
    saved: null,
    revision: 0,
    savedRevision: 0,
    activeToken: 0,
    saving: false,
    saveFailed: false,
    // The stored version a 412 reported, so "Overwrite" replaces exactly that.
    conflictUpdatedAt: null,
    // The open scene was deleted elsewhere; Save stores the copy as a new scene.
    missing: false,
    // The save-failure prompt. It stays up through redraws until the working
    // copy is saved or discarded, so a later edit can't hide it.
    saveAlert: null,
    openRequest: 0,
    fitToWidth: true,
    // Issue #449: how much larger than its default size the canvas is drawn.
    zoom: 1,
    busy: false,
    // Issue #440: the one selected object, `{ kind: "image" | "annotation",
    // index }` (its index in `active.images` or `active.annotations`), or null.
    selection: null,
    // Issue #441: how many objects were under the click that made the
    // selection, while that's more than one (for the "click again" hint).
    overlapCount: 0,
    cropMode: false,
    // Issue #426: the annotation tool in use ("text" | "line" | "arrow" |
    // "polygon" | "pointer"), and the shape being drawn with it.
    tool: null,
    draft: null,
    // Issue #443: undo and redo for the open scene. `present` is a copy of
    // the working copy's content as of the last recorded change; `past` and
    // `future` hold the copies before and after it. `lastKey` names the kind
    // of the last change, so a run of small edits of one kind (typing a
    // label, nudging with the arrow keys) is undone as one step.
    history: { past: [], present: null, future: [], lastKey: null },
    boneOptions: null,
    importRequest: 0,
};

/** The selected image's index, or null when no image is selected. */
function selectedImageIndex() {
    return state.selection && state.selection.kind === "image" ? state.selection.index : null;
}

/** The selected annotation's index, or null when no annotation is selected. */
function selectedAnnotationIndex() {
    return state.selection && state.selection.kind === "annotation" ? state.selection.index : null;
}

/**
 * Selects one object, replacing any other selection. Crop mode only lasts
 * while the image it was started on stays selected.
 * @param {"image"|"annotation"} kind
 * @param {number} index
 */
function select(kind, index) {
    const isSame = state.selection && state.selection.kind === kind && state.selection.index === index;
    if (!isSame) {
        state.cropMode = false;
        // Edits of another object are never grouped with these.
        state.history.lastKey = null;
    }
    state.selection = { kind, index };
    state.overlapCount = 0;
}

function deselect() {
    state.selection = null;
    state.cropMode = false;
    state.overlapCount = 0;
    state.history.lastKey = null;
}

/** Whether `object` ({ kind, index }) is the selected object. */
function isSelected(object) {
    return Boolean(state.selection) && object.kind === state.selection.kind && object.index === state.selection.index;
}

const clone = (value) => JSON.parse(JSON.stringify(value));

/** Whether the open scene has edits or imports that haven't been saved yet. */
export function hasUnsavedChanges() {
    return Boolean(state.active) && state.revision !== state.savedRevision;
}

function setActiveScene(scene) {
    state.active = scene;
    state.saved = scene ? clone(scene) : null;
    state.revision = 0;
    state.savedRevision = 0;
    // Undo never reaches into another scene, or a version that was reloaded.
    state.history = { past: [], present: scene ? contentSnapshot(scene) : null, future: [], lastKey: null };
    state.activeToken += 1;
    state.saveFailed = false;
    state.conflictUpdatedAt = null;
    state.missing = false;
    state.saveAlert = null;
    deselect();
    endLineDraw();
    state.tool = null;
    state.draft = null;
    state.zoom = 1;
}

/** The parts of a scene a save stores. */
function sceneContent(scene) {
    const content = { images: scene.images, annotations: scene.annotations };
    if (Array.isArray(scene.importLog)) content.importLog = scene.importLog;
    return content;
}

let dom = null;
// Set by startImageDrag's mouseup once a real drag (not just a click) just
// finished, so the canvas's own click handler (select/deselect toggle) knows
// to skip itself for that click - browsers fire `click` after mouseup on the
// same element regardless of how far the mouse moved in between, so without
// this a move/resize drag would immediately deselect the image it just moved.
let suppressNextClick = false;
// Removes the document-level listeners of a line or arrow being drawn, or
// null when none is (Issues #431/#433). Called through endLineDraw.
let stopLineDraw = null;

// Issues #411/#412: importing an image into a scene. The image is read as a
// base64 data: URL - that same string is both the immediate preview `src` and
// what gets saved with the scene, so there's only one representation to
// reason about (see saveScene in the API section above).
const SUPPORTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"];
const MAX_IMPORT_DIMENSION = 320;
const IMPORT_OFFSET_STEP = 24;
// Kept comfortably under the backend's MAX_IMAGE_SRC_LENGTH cap (boneset-api/scenes.js)
// once base64's ~4/3 overhead is applied - checked client-side for immediate feedback,
// but the server independently re-checks its own cap too (never trust the client alone).
const MAX_IMPORT_FILE_SIZE = 2 * 1024 * 1024;
// Mirrors the backend's MAX_SCENE_IMAGES_TOTAL_LENGTH (PR #493 review: two
// individually-valid images can still combine to blow past Vercel's 4.5MB
// request/response cap) - same "check and skip clearly before uploading"
// philosophy as the per-file checks above; the server is the real enforcement.
const MAX_SCENE_IMAGES_TOTAL_LENGTH = 3_800_000;
// Mirror IMAGE_GAP in boneset-api/legacyImport.js and MAX_IMPORT_LOG_ENTRIES
// in boneset-api/scenes.js.
const IMPORT_ROW_GAP = 40;
const MAX_IMPORT_LOG_ENTRIES = 50;

/**
 * The y position just below the working copy's images, so a bone import
 * starts on its own row instead of covering what's already there.
 * @param {object[]} images
 */
function nextImportRowY(images) {
    if (!images || images.length === 0) return 0;
    const bottom = images.reduce((max, image) => Math.max(max, (Number(image.y) || 0) + (Number(image.height) || 0)), 0);
    return bottom + IMPORT_ROW_GAP;
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Could not read file"));
        reader.readAsDataURL(file);
    });
}

function loadImageDimensions(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = () => reject(new Error("Could not read image dimensions"));
        img.src = src;
    });
}

function scaleToFit(width, height, max) {
    if (width <= max && height <= max) return { width, height };
    const scale = Math.min(max / width, max / height);
    return { width: width * scale, height: height * scale };
}

function announce(message) {
    dom.status.textContent = "";
    // Clearing first makes screen readers repeat identical consecutive messages.
    setTimeout(() => {
        dom.status.textContent = message;
    }, 50);
}

function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function setBusy(busy) {
    state.busy = busy;
    updateControls();
}

function saveStatus() {
    if (!state.active) return null;
    if (state.saving) return { state: "saving", text: "Saving…" };
    if (state.saveFailed && hasUnsavedChanges()) return { state: "failed", text: "Save failed" };
    if (hasUnsavedChanges()) return { state: "unsaved", text: "Unsaved changes" };
    return { state: "saved", text: "Saved" };
}

function handleBeforeUnload(event) {
    if (!hasUnsavedChanges() || !dom.editorView.isConnected) return;
    event.preventDefault();
    event.returnValue = "";
}

// Only listening while there's something to lose keeps the page eligible for
// the browser's back/forward cache the rest of the time.
let unloadGuardActive = false;
function syncUnloadGuard() {
    const needed = hasUnsavedChanges();
    if (needed === unloadGuardActive) return;
    unloadGuardActive = needed;
    if (needed) window.addEventListener("beforeunload", handleBeforeUnload);
    else window.removeEventListener("beforeunload", handleBeforeUnload);
}

function updateControls() {
    const locked = state.busy || state.saving;
    dom.newButton.disabled = locked;
    dom.emptyNewButton.disabled = locked;
    dom.renameButton.disabled = locked || !state.active;
    dom.deleteButton.disabled = locked || !state.active;

    dom.duplicateButton.disabled = locked || !state.active;
    updatePublishControls(locked);
    dom.saveButton.disabled = locked || !hasUnsavedChanges();
    dom.undoButton.disabled = !canUndo();
    dom.redoButton.disabled = !canRedo();
    if (dom.importToggle) {
        dom.importToggle.disabled = state.busy || !state.active;
        dom.importSubmit.disabled = state.busy || !state.boneOptions;
    }

    const status = saveStatus();
    dom.saveStatus.textContent = status ? status.text : "";
    if (status) dom.saveStatus.dataset.state = status.state;
    else delete dom.saveStatus.dataset.state;
    syncUnloadGuard();
}

/**
 * Shows the open scene's Draft/Published badge, a note on who can see it, and
 * the matching Publish/Unpublish button (Issues #458, #459). A scene can only
 * be published once its changes are saved, so what goes live is exactly what
 * the editor sees.
 * @param {boolean} locked - Another action is in progress.
 */
function updatePublishControls(locked) {
    if (!dom.publishButton) return;
    const scene = state.active;
    const status = sceneStatusOf(scene);
    const published = status === "published";
    const needsSave = !published && hasUnsavedChanges();

    dom.publishButton.textContent = published ? "Unpublish" : "Publish";
    dom.publishButton.disabled = locked || !scene || needsSave;
    dom.statusBadge.textContent = published ? "Published" : "Draft";
    dom.statusBadge.dataset.status = status;
    if (needsSave) {
        dom.statusNote.textContent = "Save your changes before publishing.";
    } else if (published) {
        dom.statusNote.textContent = "Visible to everyone in the bone viewer.";
    } else {
        dom.statusNote.textContent = "Only visible in the Scene Editor until published.";
    }
}


const MAX_UNDO_STEPS = 100;
// Revisions only ever count up, even after an undo, so a revision number
// always names one version of the content: undoing back to the saved version
// shows it as saved again, and a new edit after an undo never looks saved.
let lastRevision = 0;

/** A copy of an image for the undo history, sharing its `src` (possibly megabytes of base64, never changed in place). */
function copyImage(image) {
    const { src, ...rest } = image;
    const copy = clone(rest);
    if (src !== undefined) copy.src = src;
    return copy;
}

/** A copy of the content a save stores, with its revision, for the undo history (Issue #443). */
function contentSnapshot(scene) {
    const snapshot = {
        images: (scene.images || []).map(copyImage),
        annotations: clone(scene.annotations || []),
        revision: state.revision,
    };
    if (Array.isArray(scene.importLog)) snapshot.importLog = clone(scene.importLog);
    return snapshot;
}

/**
 * Records a change to the working copy (Issue #451), as one undo step
 * (Issue #443). Callers re-render.
 * @param {{ group?: string }} [options] - group names a kind of small,
 *   repeated edit; consecutive changes with the same group undo as one step.
 */
function markChanged({ group = null } = {}) {
    if (!state.active) return;
    const wasSaved = !hasUnsavedChanges();
    lastRevision += 1;
    state.revision = lastRevision;
    const history = state.history;
    const continuesGroup = group !== null && group === history.lastKey;
    if (!continuesGroup && history.present) {
        history.past.push(history.present);
        if (history.past.length > MAX_UNDO_STEPS) history.past.shift();
    }
    history.present = contentSnapshot(state.active);
    history.future = [];
    history.lastKey = group;
    // The overlap hint described the click before this edit.
    state.overlapCount = 0;
    if (wasSaved) announce("Unsaved changes.");
    updateControls();
}

function canUndo() {
    return Boolean(state.active) && !state.busy && !activeDrag && state.history.past.length > 0;
}

function canRedo() {
    return Boolean(state.active) && !state.busy && !activeDrag && state.history.future.length > 0;
}

/** Issue #443: puts the working copy back the way it was before the last recorded change. */
function undo() {
    if (!canUndo()) return;
    const history = state.history;
    history.future.push(history.present);
    history.present = history.past.pop();
    showHistoryStep("Undone");
}

/** Issue #443: reapplies the last undone change. */
function redo() {
    if (!canRedo()) return;
    const history = state.history;
    history.past.push(history.present);
    history.present = history.future.pop();
    showHistoryStep("Redone");
}

/**
 * Makes the working copy match `history.present`. A drawing tool in use is
 * put away first. The selected object stays selected if it still exists.
 * @param {string} verb - "Undone" or "Redone", for the announcement.
 */
function showHistoryStep(verb) {
    const scene = state.active;
    const snapshot = state.history.present;
    const selected = state.selection
        ? (state.selection.kind === "image" ? scene.images : scene.annotations)[state.selection.index]
        : null;
    const selectedKind = state.selection && state.selection.kind;
    endLineDraw();
    state.tool = null;
    state.draft = null;

    scene.images = snapshot.images.map(copyImage);
    scene.annotations = clone(snapshot.annotations);
    if (snapshot.importLog) scene.importLog = clone(snapshot.importLog);
    else delete scene.importLog;
    state.revision = snapshot.revision;

    const objects = selectedKind === "image" ? scene.images : scene.annotations;
    const index = selected && selected.id !== undefined ? objects.findIndex((object) => object && object.id === selected.id) : -1;
    if (index === -1) deselect();
    else {
        state.selection = { kind: selectedKind, index };
        state.cropMode = false;
        state.overlapCount = 0;
    }
    state.history.lastKey = null;
    updateControls();
    renderWorkspace();
    const remaining = verb === "Undone" ? state.history.past.length : state.history.future.length;
    announce(`${verb}. ${remaining === 0
        ? `Nothing more to ${verb === "Undone" ? "undo" : "redo"}.`
        : `${plural(remaining, "more change")} can be ${verb === "Undone" ? "undone" : "redone"}.`}`);
}

/** Whether a key press belongs to a text field, which has its own undo. */
function isTextEntry(target) {
    if (!target || typeof target.closest !== "function") return false;
    if (target.closest("textarea, [contenteditable=\"true\"]")) return true;
    const input = target.closest("input");
    return Boolean(input) && ["text", "search", "number", "email", "url", "tel", "password"].includes(input.type);
}

/** Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z or Ctrl+Y redoes, while the editor is open. */
function handleUndoKey(event) {
    // isConnected: an editor whose page was replaced (as tests do) stays out of the way.
    if (!dom || !dom.editorView.isConnected || dom.editorView.hidden || !state.active) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const isUndo = key === "z" && !event.shiftKey;
    const isRedo = (key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey);
    if ((!isUndo && !isRedo) || isTextEntry(event.target)) return;
    if (isUndo ? !canUndo() : !canRedo()) return;
    event.preventDefault();
    if (isUndo) undo();
    else redo();
}

/**
 * Applies a change to the open scene's working copy and marks it unsaved, for
 * editing tools outside this module (e.g. future annotation tools).
 * @param {(scene: object) => void} mutator
 */
export function updateActiveScene(mutator) {
    if (!state.active) return;
    mutator(state.active);
    markChanged();
    renderWorkspace();
}

/**
 * Asks before an action that would replace the open scene's unsaved changes
 * (Issue #451, related to #444). Nothing is discarded here: the caller only
 * replaces the working copy once its own request succeeds.
 * @returns {boolean} Whether to go ahead.
 */
function confirmDiscard() {
    if (!hasUnsavedChanges()) return true;
    return window.confirm(`Discard unsaved changes to "${state.active.name}"?`);
}

function showLibraryMessage(message, { retry = false } = {}) {
    dom.libraryMessage.hidden = false;
    dom.libraryMessageText.textContent = message;
    dom.libraryRetry.hidden = !retry;
}

function hideLibraryMessage() {
    dom.libraryMessage.hidden = true;
}

/**
 * @param {string} message
 * @param {{ retry?: Function, retryLabel?: string, secondary?: { label: string, action: Function } }} [options]
 */
function showWorkspaceError(message, { retry = null, retryLabel = "Try again", secondary = null } = {}) {
    // Only touch the DOM when something changed, so redraws (e.g. every frame
    // of a drag) don't make screen readers re-announce the alert.
    if (dom.workspaceError.hidden || dom.workspaceErrorText.textContent !== message) {
        dom.workspaceError.hidden = false;
        dom.workspaceErrorText.textContent = message;
    }
    dom.workspaceRetry.hidden = !retry;
    dom.workspaceRetry.textContent = retryLabel;
    dom.workspaceRetry.onclick = retry ? () => retry() : null;
    dom.workspaceSecondary.hidden = !secondary;
    dom.workspaceSecondary.textContent = secondary ? secondary.label : "";
    dom.workspaceSecondary.onclick = secondary ? () => secondary.action() : null;
}

/** Shows a save-failure prompt that stays up until the working copy is saved or discarded. */
function showSaveAlert(message, options) {
    state.saveAlert = { message, options };
    showWorkspaceError(message, options);
}

/**
 * Clears a one-off workspace error. While the working copy has a failed save,
 * its prompt is shown instead, so a redraw or a later edit never hides it.
 */
function hideWorkspaceError() {
    if (state.saveAlert && hasUnsavedChanges()) {
        showWorkspaceError(state.saveAlert.message, state.saveAlert.options);
        return;
    }
    state.saveAlert = null;
    dom.workspaceError.hidden = true;
    dom.workspaceRetry.onclick = null;
    dom.workspaceSecondary.onclick = null;
}

function renderLibrary() {
    dom.sceneList.replaceChildren();
    dom.libraryEmpty.hidden = state.scenes.length > 0;

    for (const scene of state.scenes) {
        const isActive = state.active && state.active.id === scene.id;
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "scene-list-item";
        button.dataset.sceneId = scene.id;
        if (isActive) button.setAttribute("aria-current", "true");

        const name = document.createElement("span");
        name.className = "scene-list-name";
        name.textContent = scene.name;

        const meta = document.createElement("span");
        meta.className = "scene-list-meta";
        meta.textContent = `${plural(scene.imageCount, "image")} · ${plural(scene.annotationCount, "annotation")}`;

        const status = document.createElement("span");
        status.className = "scene-status-badge";
        status.dataset.status = sceneStatusOf(scene);
        status.textContent = sceneStatusOf(scene) === "published" ? "Published" : "Draft";

        button.append(name, meta, status);
        if (isActive) {
            const badge = document.createElement("span");
            badge.className = "scene-list-badge";
            badge.textContent = "Open";
            button.append(badge);
        }
        button.addEventListener("click", () => openScene(scene.id));
        item.append(button);
        dom.sceneList.append(item);
    }
}

/**
 * Shows the selected-image toolbar (reorder/rotate/flip/crop/remove) only
 * while an image is actually selected: disables the reorder buttons at
 * whichever end of the stack the selection is already at, and swaps the
 * "Crop…" button for "Done"/"Reset crop" while actively editing a crop
 * (Issue #417).
 */
function updateImageToolbar() {
    const scene = state.active;
    const index = selectedImageIndex();
    const hasSelection = Boolean(scene) && index !== null && index >= 0 && index < scene.images.length;
    dom.imageToolbar.hidden = !hasSelection;
    if (!hasSelection) return;
    if (dom.imageView) dom.imageView.textContent = describeImageView(scene.images[index]);
    dom.imageBackward.disabled = index === 0;
    dom.imageForward.disabled = index === scene.images.length - 1;
    dom.imageCropStart.hidden = state.cropMode;
    dom.imageCropDone.hidden = !state.cropMode;
    dom.imageCropReset.hidden = !state.cropMode;
}

// Issue #447: handles are drawn in scene units, so on a small screen they can
// shrink below what a fingertip can hit. On touch screens the styles scale them
// by --touch-target-scale, which keeps them about TOUCH_TARGET_SIZE screen
// pixels across however large the canvas is drawn.
const TOUCH_TARGET_SIZE = 32;
const HANDLE_SIZE = 10; // sceneCanvas.js's RESIZE_HANDLE_SIZE

function setTouchTargetScale(svg) {
    const unitsPerPixel = getSceneScale(svg).x;
    const scale = Math.max(1, (TOUCH_TARGET_SIZE * unitsPerPixel) / HANDLE_SIZE);
    dom.canvas.style.setProperty("--touch-target-scale", String(round2(scale)));
}

// The scale also has to follow the SVG's drawn size when it changes without a
// re-render (rotating a tablet, resizing the window). One observer is reused
// and re-pointed at each new SVG; a window listener, added once, covers
// browsers without ResizeObserver. Neither touches scene data or selection.
let touchScaleObserver = null;

function refreshTouchTargetScale() {
    const svg = dom.canvas && dom.canvas.querySelector("svg");
    if (svg) setTouchTargetScale(svg);
}

function watchTouchTargetScale(svg) {
    if (typeof ResizeObserver === "undefined") return;
    if (!touchScaleObserver) touchScaleObserver = new ResizeObserver(refreshTouchTargetScale);
    touchScaleObserver.disconnect();
    touchScaleObserver.observe(svg);
}

// Issue #449: zoom and pan. Zooming changes only how large the scene is drawn:
// images and annotations keep their scene coordinates and are drawn together
// in one SVG, and every drag converts screen movement through the canvas's
// drawn size, so editing stays aligned at any zoom. Panning scrolls the
// canvas. Neither one changes the scene.
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;

function clampZoom(zoom) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Where a scene point is drawn on screen (the inverse of clientToScene). */
function sceneToClient(svg, [x, y]) {
    const rect = svg.getBoundingClientRect();
    const [viewX, viewY] = (svg.getAttribute("viewBox") || "0 0 0 0").split(" ").map(Number);
    const scale = getSceneScale(svg);
    return { x: (rect.left || 0) + (x - viewX) / scale.x, y: (rect.top || 0) + (y - viewY) / scale.y };
}

/**
 * Zooms to `zoom`, keeping the scene point under `anchor` (a point on screen,
 * the middle of the canvas by default) in the same place on screen.
 * @param {number} zoom
 * @param {{clientX: number, clientY: number}} [anchor]
 * @param {{announce?: boolean}} [options]
 */
function setZoom(zoom, anchor, { announce: speak = true } = {}) {
    const next = clampZoom(zoom);
    if (!state.active || Math.abs(next - state.zoom) < 0.001) return;
    const box = dom.canvas.getBoundingClientRect();
    const point = anchor || { clientX: (box.left || 0) + box.width / 2, clientY: (box.top || 0) + box.height / 2 };
    const oldSvg = dom.canvas.querySelector("svg");
    const scenePoint = oldSvg ? clientToScene(oldSvg, point) : null;

    state.zoom = next;
    renderCanvas();

    const svg = dom.canvas.querySelector("svg");
    if (svg && scenePoint) {
        const drawnAt = sceneToClient(svg, scenePoint);
        dom.canvas.scrollLeft += drawnAt.x - point.clientX;
        dom.canvas.scrollTop += drawnAt.y - point.clientY;
    }
    if (speak) announce(`Zoom ${Math.round(next * 100)}%.`);
}

/** Back to the default view: 100% zoom, scrolled to the top left. */
function resetView() {
    if (!state.active) return;
    state.zoom = 1;
    renderCanvas();
    dom.canvas.scrollLeft = 0;
    dom.canvas.scrollTop = 0;
    announce("View reset to 100%.");
}

function canPan() {
    return dom.canvas.scrollWidth > dom.canvas.clientWidth || dom.canvas.scrollHeight > dom.canvas.clientHeight;
}

function updateViewControls() {
    dom.zoomLevel.textContent = `${Math.round(state.zoom * 100)}%`;
    dom.zoomOut.disabled = state.zoom <= MIN_ZOOM;
    dom.zoomIn.disabled = state.zoom >= MAX_ZOOM;
    dom.canvas.classList.toggle("can-pan", canPan());
    updateLabelHint();
}

// Issue #539 (R5 in docs/rendering-validation): the default view fits the
// whole scene to the canvas, so on a phone labels can be drawn only 2-3 screen
// pixels tall. Labels keep their size and position in the scene (so nothing
// can overlap or move); instead, when the smallest label is drawn smaller than
// MIN_READABLE_LABEL_PX, a hint offers to zoom in until it is
// READABLE_LABEL_PX tall. Desktop and tablet layouts draw labels larger than
// that, so they don't see the hint.
const MIN_READABLE_LABEL_PX = 6;
const READABLE_LABEL_PX = 10;

/** How tall, in screen pixels, the smallest drawn label is, or null if there are none. */
function smallestLabelPx(svg) {
    const sizes = [...svg.querySelectorAll(".scene-layer-annotations text")]
        .map((node) => Number(node.getAttribute("font-size")))
        .filter((size) => size > 0);
    const { width } = svg.getBoundingClientRect();
    if (sizes.length === 0 || !width) return null;
    const viewWidth = Number((svg.getAttribute("viewBox") || "").split(" ")[2]);
    return viewWidth > 0 ? (Math.min(...sizes) * width) / viewWidth : null;
}

function updateLabelHint() {
    if (!dom.labelHint) return;
    const svg = dom.canvas.hidden ? null : dom.canvas.querySelector("svg");
    const size = svg ? smallestLabelPx(svg) : null;
    dom.labelHint.hidden = !(size !== null && size < MIN_READABLE_LABEL_PX && state.zoom < MAX_ZOOM);
}

/** Zooms in, around the middle of the canvas, until the smallest label is readable. */
function zoomToReadLabels() {
    const svg = dom.canvas.querySelector("svg");
    const size = svg ? smallestLabelPx(svg) : null;
    if (!size) return;
    setZoom(state.zoom * (READABLE_LABEL_PX / size), undefined, { announce: false });
    announce(`Zoom ${Math.round(state.zoom * 100)}%. Swipe or drag to see the rest of the scene.`);
    dom.canvas.focus();
}

// Issue #450: when the editor changes size (a resized window, a rotated phone),
// the scene is drawn again at the new size. Objects keep their scene positions
// and are drawn in one SVG, so they stay aligned; the view keeps the same part
// of the scene in the middle; and a drag in progress ends where it is, since
// its screen-to-scene scale belongs to the old size.
let viewCenter = null;

/** Notes which scene point is in the middle of the visible canvas. */
function rememberViewCenter() {
    const svg = dom.canvas.querySelector("svg");
    if (!svg || dom.canvas.hidden) {
        viewCenter = null;
        return;
    }
    const box = dom.canvas.getBoundingClientRect();
    viewCenter = clientToScene(svg, {
        clientX: (box.left || 0) + box.width / 2,
        clientY: (box.top || 0) + box.height / 2,
    });
}

let lastCanvasWidth = null;

function handleCanvasResize() {
    // Only a change of width is a new layout; the canvas also grows taller and
    // shorter with the scene as it is edited and zoomed. offsetWidth includes
    // the scrollbar, so one appearing mid-drag isn't mistaken for a resize.
    const width = dom.canvas.offsetWidth;
    if (width === lastCanvasWidth) return;
    lastCanvasWidth = width;
    if (!state.active || dom.canvas.hidden || !dom.canvas.querySelector("svg")) return;
    // Taken before a drag is finished: finishing a line or arrow adds it and
    // redraws the canvas, which replaces the SVG and can update viewCenter.
    const center = viewCenter;
    if (activeDrag) activeDrag.finish();
    const svg = dom.canvas.querySelector("svg");
    if (!svg) return;
    setTouchTargetScale(svg);
    if (center) {
        const box = dom.canvas.getBoundingClientRect();
        const drawnAt = sceneToClient(svg, center);
        dom.canvas.scrollLeft += drawnAt.x - ((box.left || 0) + box.width / 2);
        dom.canvas.scrollTop += drawnAt.y - ((box.top || 0) + box.height / 2);
    }
    updateViewControls();
    rememberViewCenter();
}

function renderCanvas() {
    const scene = state.active;
    dom.canvas.replaceChildren();
    updateImageToolbar();
    updateAnnotationControls();
    // A blank scene still shows its canvas while a tool is drawing on it.
    const isEmpty = scene.images.length === 0 && scene.annotations.length === 0 && !state.tool;
    dom.canvasEmpty.hidden = !isEmpty;
    dom.canvas.hidden = isEmpty;
    dom.fitToggle.hidden = isEmpty;
    dom.viewControls.hidden = isEmpty;
    // Issue #539: renderCanvas returns early for an empty canvas, before
    // updateViewControls runs, so the label hint is hidden here.
    if (isEmpty && dom.labelHint) dom.labelHint.hidden = true;
    dom.canvasNote.hidden = true;
    const showOverlapHint = Boolean(state.selection) && state.overlapCount > 1;
    dom.selectionHint.hidden = !showOverlapHint;
    dom.selectionHint.textContent = showOverlapHint ? overlapHint() : "";
    if (isEmpty) return;

    const { svg, unsupported, unlinked, width, height } = renderScene(scene, {
        selectedIndex: selectedImageIndex(),
        cropMode: state.cropMode,
        selectedAnnotationIndex: selectedAnnotationIndex(),
        draft: state.draft,
    });
    svg.setAttribute("aria-label", `Scene canvas for ${scene.name}`);
    // Issue #449: zooming only draws the whole scene larger or smaller.
    if (state.fitToWidth) {
        svg.style.width = `${round2(state.zoom * 100)}%`;
        svg.style.height = "auto";
    } else {
        svg.style.width = `${round2(width * state.zoom)}px`;
        svg.style.height = `${round2(height * state.zoom)}px`;
    }
    dom.canvas.append(svg);
    setTouchTargetScale(svg);
    watchTouchTargetScale(svg);
    updateViewControls();
    rememberViewCenter();

    const notes = [];
    if (unsupported > 0) {
        notes.push(`${plural(unsupported, "object")} can't be displayed yet but are still stored with this scene.`);
    }
    if (unlinked > 0) {
        // An imported annotation whose image was removed keeps its stored
        // position rather than disappearing (PR #493 review).
        notes.push(unlinked === 1
            ? "1 imported annotation no longer has its source image in this scene, so it is shown where it was imported."
            : `${unlinked} imported annotations no longer have their source image in this scene, so they are shown where they were imported.`);
    }
    if (notes.length > 0) {
        dom.canvasNote.hidden = false;
        dom.canvasNote.textContent = notes.join(" ");
    }
}

function renderWorkspace() {
    const scene = state.active;
    hideRenameForm();
    if (!scene) hideImportForm();
    hideWorkspaceError();
    dom.workspaceEmpty.hidden = Boolean(scene);
    dom.workspaceScene.hidden = !scene;
    setBusy(state.busy);
    if (!scene) return;

    dom.sceneTitle.textContent = scene.name;
    dom.sceneMeta.textContent = `${plural(scene.images.length, "image")} · ${plural(scene.annotations.length, "annotation")}`;
    renderSceneSources(scene);
    renderCanvas();
}

/**
 * Lists the bone viewer items this scene's images were imported from, each
 * with a button that opens it in the bone viewer (Issue #469). The original
 * viewer content is kept, so the user can always go back and compare.
 */
function renderSceneSources(scene) {
    if (!dom.sceneSources) return;
    dom.sceneSources.replaceChildren();
    const sources = sceneSources(scene);
    dom.sceneSources.hidden = sources.length === 0;
    if (sources.length === 0) return;

    dom.sceneSources.append("Made from: ");
    sources.forEach((boneId, index) => {
        if (index > 0) dom.sceneSources.append(", ");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "scene-source-link";
        button.textContent = readableName(boneId);
        button.setAttribute("aria-label", `View ${readableName(boneId)} in the bone viewer`);
        button.addEventListener("click", () => showInViewer(boneId));
        dom.sceneSources.append(button);
    });
}

function showInViewer(boneId) {
    if (!requestLeaveEditor()) return;
    document.dispatchEvent(new CustomEvent(SHOW_IN_VIEWER_EVENT, { detail: { boneId } }));
}

/**
 * Opens a scene from the bone viewer's "Open in the Scene Editor" link (Issue #469).
 */
function openSceneFromViewer(sceneId) {
    if (dom.editorView.hidden) enterEditor();
    void openScene(sceneId);
}

function clearActiveScene() {
    setActiveScene(null);
    state.openRequest += 1;
    dom.workspace.removeAttribute("aria-busy");
    dom.workspaceLoading.hidden = true;
    renderWorkspace();
    renderLibrary();
}

/**
 * The open scene no longer exists on the server. Without unsaved changes the
 * workspace just closes; with them, the working copy stays on screen and the
 * user chooses to save it as a new scene or discard it (Issue #456).
 * @param {string} message
 */
function handleActiveSceneMissing(message) {
    if (!hasUnsavedChanges()) {
        clearActiveScene();
        showWorkspaceError(message);
        return;
    }
    state.missing = true;
    state.saveFailed = true;
    updateControls();
    showSaveAlert(`${message} Your unsaved changes are still here.`, {
        retry: saveAsNewScene,
        retryLabel: "Save as new scene",
        secondary: { label: "Discard changes", action: discardMissingScene },
    });
}

function discardMissingScene() {
    clearActiveScene();
    announce("Changes discarded.");
    loadLibrary();
}

function updateSummary(scene) {
    const summary = state.scenes.find((s) => s.id === scene.id);
    if (!summary) return;
    summary.name = scene.name;
    summary.imageCount = scene.images.length;
    summary.annotationCount = scene.annotations.length;
    summary.updatedAt = scene.updatedAt;
}

async function loadLibrary() {
    showLibraryMessage("Loading scenes…");
    dom.libraryEmpty.hidden = true;
    try {
        state.scenes = await listScenes();
        hideLibraryMessage();
        if (state.active && !state.missing && !state.scenes.some((s) => s.id === state.active.id)) {
            handleActiveSceneMissing("The scene you had open is no longer available. It may have been deleted.");
        }
        renderLibrary();
    } catch (error) {
        state.scenes = [];
        renderLibrary();
        dom.libraryEmpty.hidden = true;
        showLibraryMessage(describeError(error, "load"), { retry: true });
        announce(describeError(error, "load"));
    }
}

/**
 * @param {string} sceneId
 * @param {{ force?: boolean }} [options] `force` reloads the saved version
 *   without asking, even if this scene is already open (used after the user
 *   chose to discard their copy in a save conflict).
 */
async function openScene(sceneId, { force = false } = {}) {
    if (!force && state.active && state.active.id === sceneId) return;
    if (!force && !confirmDiscard()) return;

    const requestId = ++state.openRequest;
    if (force) state.saveAlert = null;
    hideWorkspaceError();
    dom.workspace.setAttribute("aria-busy", "true");
    dom.workspaceLoading.hidden = false;
    announce("Opening scene…");

    try {
        const scene = await getScene(sceneId);
        if (requestId !== state.openRequest) return;
        setActiveScene(scene);
        renderWorkspace();
        renderLibrary();
        announce(`Opened ${scene.name}.`);
        dom.sceneTitle.focus();
    } catch (error) {
        if (requestId !== state.openRequest) return;
        const message = describeError(error, "open");
        if (error.status === 404) {
            clearActiveScene();
            await loadLibrary();
        }
        showWorkspaceError(message, error.status === 404 ? {} : { retry: () => openScene(sceneId) });
        announce(message);
    } finally {
        if (requestId === state.openRequest) {
            dom.workspace.removeAttribute("aria-busy");
            dom.workspaceLoading.hidden = true;
        }
    }
}

/**
 * Publishes the open scene, or makes it a draft again (Issues #458, #459).
 * Publishing doesn't touch the working copy, so any unsaved edits (only
 * possible when unpublishing) stay unsaved.
 */
async function handlePublishToggle() {
    if (!state.active || state.busy || state.saving) return;
    const { id, name } = state.active;
    const publishing = sceneStatusOf(state.active) === "draft";
    if (publishing && hasUnsavedChanges()) return;

    setBusy(true);
    hideWorkspaceError();
    try {
        const summary = await setSceneStatus(id, publishing ? "published" : "draft");
        if (state.active && state.active.id === id) {
            for (const scene of [state.active, state.saved]) {
                if (!scene) continue;
                scene.status = summary.status;
                if (summary.publishedAt) scene.publishedAt = summary.publishedAt;
                else delete scene.publishedAt;
            }
        }
        const listed = state.scenes.find((s) => s.id === id);
        if (listed) {
            listed.status = summary.status;
            listed.publishedAt = summary.publishedAt;
        }
        setBusy(false);
        renderWorkspace();
        renderLibrary();
        announce(publishing
            ? `Published ${name}. It's now visible in the bone viewer.`
            : `${name} is a draft again and is hidden from the bone viewer.`);
        dom.publishButton.focus();
    } catch (error) {
        setBusy(false);
        const message = describeError(error, "publish");
        if (error.status === 404) {
            handleActiveSceneMissing(message);
            await loadLibrary();
        } else {
            showWorkspaceError(message, { retry: handlePublishToggle });
        }
        announce(message);
    }
}


async function handleCreate() {
    if (state.busy || state.saving) return;
    if (!confirmDiscard()) return;
    setBusy(true);
    hideWorkspaceError();
    announce("Creating scene…");
    try {
        const scene = await createScene();
        state.openRequest += 1;
        setActiveScene(scene);
        await loadLibrary();
        setBusy(false);
        renderWorkspace();
        renderLibrary();
        announce(`Created ${scene.name}.`);
        dom.sceneTitle.focus();
    } catch (error) {
        setBusy(false);
        const message = describeError(error, "create");
        showWorkspaceError(message, { retry: handleCreate });
        announce(message);
    }
}

function showRenameForm() {
    if (!state.active) return;
    dom.renameForm.hidden = false;
    dom.titleRow.hidden = true;
    dom.renameInput.value = state.active.name;
    dom.renameError.hidden = true;
    dom.renameError.textContent = "";
    dom.renameInput.removeAttribute("aria-invalid");
    dom.renameInput.focus();
    dom.renameInput.select();
}

function hideRenameForm() {
    dom.renameForm.hidden = true;
    dom.titleRow.hidden = false;
}

function showRenameError(message) {
    dom.renameError.hidden = false;
    dom.renameError.textContent = message;
    dom.renameInput.setAttribute("aria-invalid", "true");
    dom.renameInput.focus();
}

/** Whether two scenes have the same saved content (not just the same name). */
function sameContent(a, b) {
    return JSON.stringify(sceneContent(a)) === JSON.stringify(sceneContent(b));
}

async function handleRename(event) {
    event.preventDefault();
    if (!state.active || state.busy || state.saving) return;

    const name = dom.renameInput.value.trim();
    if (!name) {
        showRenameError("Enter a scene name (up to 100 characters).");
        return;
    }
    if (name === state.active.name) {
        hideRenameForm();
        dom.renameButton.focus();
        return;
    }

    const sceneId = state.active.id;
    setBusy(true);
    dom.renameSubmit.disabled = true;
    try {
        const updated = await renameScene(sceneId, name);
        // A rename only touches the name, so unsaved content stays unsaved.
        // If nothing else changed the stored scene, the saved baseline moves
        // to the renamed version so the next save isn't mistaken for a stale
        // copy. If someone else saved in between, the baseline stays put and
        // the next save gets the usual conflict prompt.
        if (state.active && state.active.id === sceneId) {
            state.active.name = updated.name;
            state.saved.name = updated.name;
            if (sameContent(updated, state.saved)) {
                state.active.updatedAt = updated.updatedAt;
                state.saved.updatedAt = updated.updatedAt;
            }
        }
        const summary = state.scenes.find((s) => s.id === sceneId);
        if (summary) summary.name = updated.name;
        setBusy(false);
        renderWorkspace();
        renderLibrary();
        announce(`Renamed to ${updated.name}.`);
        dom.renameButton.focus();
    } catch (error) {
        setBusy(false);
        const message = describeError(error, "rename");
        if (error.status === 404) {
            hideRenameForm();
            handleActiveSceneMissing(message);
            await loadLibrary();
        } else {
            showRenameError(message);
        }
        announce(message);
    } finally {
        dom.renameSubmit.disabled = false;
    }
}

async function handleDelete() {
    if (!state.active || state.busy || state.saving) return;
    const { id, name } = state.active;
    const unsavedNote = hasUnsavedChanges() ? " Your unsaved changes will also be lost." : "";
    if (!window.confirm(`Delete "${name}"? This permanently removes the scene and can't be undone.${unsavedNote}`)) return;

    setBusy(true);
    state.saveAlert = null;
    hideWorkspaceError();
    try {
        await deleteScene(id);
        state.scenes = state.scenes.filter((s) => s.id !== id);
        setBusy(false);
        if (state.active && state.active.id === id) clearActiveScene();
        renderLibrary();
        announce(`Deleted ${name}.`);
        dom.newButton.focus();
    } catch (error) {
        setBusy(false);
        const message = error.status === 404
            ? `"${name}" was already deleted.`
            : describeError(error, "delete");
        if (error.status === 404) {
            clearActiveScene();
            await loadLibrary();
        }
        showWorkspaceError(message, error.status === 404 ? {} : { retry: handleDelete });
        announce(message);
    }
}

/**
 * Saves the open scene's working copy - every edit and import since the last
 * save - in one request (Issue #452). The server refuses it with 412 if the
 * stored scene changed after this copy was loaded, unless `overwrite` is set
 * after the user chose to replace that newer version (Issue #456).
 * @param {{ overwrite?: boolean }} [options]
 */
async function handleSave({ overwrite = false } = {}) {
    if (!state.active || state.saving || state.busy) return;
    if (state.missing) return saveAsNewScene();
    const token = state.activeToken;
    const scene = state.active;
    const sentRevision = state.revision;
    const baseUpdatedAt = overwrite && state.conflictUpdatedAt ? state.conflictUpdatedAt : state.saved.updatedAt;
    const body = { ...sceneContent(scene) };
    if (baseUpdatedAt) body.baseUpdatedAt = baseUpdatedAt;

    state.saving = true;
    state.saveFailed = false;
    state.saveAlert = null;
    hideWorkspaceError();
    updateControls();
    try {
        const updated = await saveScene(scene.id, body);
        state.saving = false;
        // Edits made while the request was in flight stay unsaved: only the
        // revision that was sent is now saved.
        if (token === state.activeToken) {
            state.saved = clone(updated);
            state.savedRevision = sentRevision;
            state.history.lastKey = null;
            state.conflictUpdatedAt = null;
            scene.name = updated.name;
            scene.updatedAt = updated.updatedAt;
            hideWorkspaceError();
        }
        updateSummary(updated);
        updateControls();
        renderLibrary();
        announce(`Saved ${updated.name}.`);
    } catch (error) {
        state.saving = false;
        if (token !== state.activeToken) {
            updateControls();
            return;
        }
        handleSaveError(error);
    }
}

function handleSaveError(error) {
    const message = describeError(error, "save");
    state.saveFailed = true;
    updateControls();
    announce(`Save failed. ${message}`);
    if (error.status === 404) {
        handleActiveSceneMissing(message);
        return;
    }
    if (error.status === 412) {
        state.conflictUpdatedAt = (error.body && error.body.updatedAt) || null;
        showSaveAlert(
            `${message} Overwrite it with your version, or reload the saved version and lose your changes.`,
            {
                retry: () => handleSave({ overwrite: true }),
                retryLabel: "Overwrite with my version",
                secondary: { label: "Reload saved version", action: () => openScene(state.active.id, { force: true }) },
            }
        );
        return;
    }
    showSaveAlert(`${message} Your changes are still here.`, { retry: () => handleSave(), retryLabel: "Retry save" });
}

/**
 * Keeps a working copy whose scene was deleted elsewhere by storing it as a
 * new scene (Issue #456), in one request so a failure can't leave an empty
 * scene behind. Keeps its name if it's still free, otherwise the server's
 * default name. On failure the working copy and both choices stay.
 */
async function saveAsNewScene() {
    if (!state.active || state.saving || state.busy) return;
    const token = state.activeToken;
    const scene = state.active;
    const revision = state.revision;
    const content = sceneContent(scene);

    state.saving = true;
    state.saveFailed = false;
    state.saveAlert = null;
    hideWorkspaceError();
    updateControls();
    announce("Saving as a new scene\u2026");
    try {
        let created;
        try {
            created = await createScene({ ...content, name: scene.name });
        } catch (error) {
            if (error.status !== 409) throw error;
            created = await createScene(content);
        }
        state.saving = false;
        if (token !== state.activeToken) {
            updateControls();
            await loadLibrary();
            return;
        }
        Object.assign(scene, {
            id: created.id,
            name: created.name,
            createdAt: created.createdAt,
            updatedAt: created.updatedAt,
            status: created.status
        });
        if (created.publishedAt) scene.publishedAt = created.publishedAt;
        else delete scene.publishedAt;
        state.saved = clone(created);
        state.savedRevision = revision;
        state.history.lastKey = null;
        state.missing = false;
        state.saveFailed = false;
        renderWorkspace();
        await loadLibrary();
        announce(`Saved as ${created.name}.`);
    } catch (error) {
        state.saving = false;
        if (token !== state.activeToken) {
            updateControls();
            return;
        }
        const message = describeError(error, "save");
        announce(`Save failed. ${message}`);
        handleActiveSceneMissing(`${message} The scene you had open was deleted.`);
    }
}

/**
 * Opens a copy of the open scene's last saved version (Issue #455). Unsaved
 * changes aren't part of the copy, so the user is asked first.
 */
async function handleDuplicate() {
    if (!state.active || state.busy || state.saving) return;
    const { id, name } = state.active;
    if (hasUnsavedChanges() && !window.confirm(
        `"${name}" has unsaved changes. The duplicate copies the last saved version, ` +
        "and your unsaved changes will be discarded when the copy opens. Continue?"
    )) return;

    setBusy(true);
    hideWorkspaceError();
    announce("Duplicating scene\u2026");
    try {
        const copy = await duplicateScene(id);
        state.openRequest += 1;
        state.saveAlert = null;
        setActiveScene(copy);
        await loadLibrary();
        setBusy(false);
        renderWorkspace();
        renderLibrary();
        announce(`Opened ${copy.name}, a copy of ${name}.`);
        dom.sceneTitle.focus();
    } catch (error) {
        setBusy(false);
        const message = describeError(error, "duplicate");
        if (error.status === 404) {
            handleActiveSceneMissing(message);
            await loadLibrary();
        } else {
            showWorkspaceError(message, { retry: handleDuplicate });
        }
        announce(message);
    }
}

/** Removes the selected image from the working copy (Issue #418). */
function handleImageRemove() {
    if (!state.active || selectedImageIndex() === null) return;
    const index = selectedImageIndex();
    if (!state.active.images[index]) return;
    state.active.images.splice(index, 1);
    deselect();
    markChanged();
    renderWorkspace();
    announce("Image removed. Save to keep the change.");
}

/**
 * Applies a field-level change to the selected image in the working copy
 * (Issues #413-417: position, resize, rotate, flip, crop). Used by the
 * toolbar buttons; a drag applies its own changes live frame-by-frame.
 * @param {object} fields - The new values to set, e.g. `{ rotation: 90 }`.
 */
function applySelectedImageUpdate(fields, { group = null } = {}) {
    if (!state.active || selectedImageIndex() === null) return;
    const image = state.active.images[selectedImageIndex()];
    if (!image) return;
    Object.assign(image, fields);
    markChanged({ group });
    renderWorkspace();
}

/**
 * Rotates the selected image by a relative amount, normalized into [0, 360)
 * (Issue #415). Stepper buttons only (±15°/±90°), not a free-drag handle.
 * @param {number} deltaDegrees
 */
function rotateSelectedImage(deltaDegrees) {
    if (!state.active || selectedImageIndex() === null) return;
    const image = state.active.images[selectedImageIndex()];
    if (!image) return;
    const current = typeof image.rotation === "number" ? image.rotation : 0;
    const next = ((current + deltaDegrees) % 360 + 360) % 360;
    applySelectedImageUpdate({ rotation: next });
}

/**
 * Toggles the selected image's flip state on one axis (Issue #416).
 * @param {"horizontal" | "vertical"} axis
 */
function flipSelectedImage(axis) {
    if (!state.active || selectedImageIndex() === null) return;
    const image = state.active.images[selectedImageIndex()];
    if (!image) return;
    const field = axis === "horizontal" ? "flipX" : "flipY";
    applySelectedImageUpdate({ [field]: !image[field] });
}

/**
 * Issue #442: keyboard use of the selected image on the canvas, matching
 * annotations - the arrow keys move it (1 scene pixel, or 10 with Shift)
 * and Delete or Backspace removes it. Not while its crop is being edited.
 * @returns {boolean} Whether the key was handled.
 */
function handleImageKey(event) {
    if (state.tool || state.cropMode || event.altKey || event.ctrlKey || event.metaKey) return false;
    const image = state.active && selectedImageIndex() !== null ? state.active.images[selectedImageIndex()] : null;
    if (!image) return false;
    if (event.key === "Delete" || event.key === "Backspace") {
        handleImageRemove();
        dom.canvas.focus();
        return true;
    }
    const step = event.shiftKey ? NUDGE_STEP_LARGE : NUDGE_STEP;
    const deltas = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!deltas[event.key]) return false;
    const [dx, dy] = deltas[event.key];
    applySelectedImageUpdate({ x: image.x + dx, y: image.y + dy }, { group: "nudge" });
    return true;
}

/**
 * Swaps the selected image with its neighbor toward the front (direction=1)
 * or back (direction=-1) of the paint order (Issue #419). No-op at either end
 * of the stack - the toolbar also disables the button there, this is just the
 * same guard for any other caller.
 * @param {1 | -1} direction
 */
function moveSelectedImage(direction) {
    if (!state.active || selectedImageIndex() === null) return;
    const images = state.active.images;
    const index = selectedImageIndex();
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= images.length) return;
    [images[index], images[targetIndex]] = [images[targetIndex], images[index]];
    state.selection.index = targetIndex;
    markChanged();
    renderWorkspace();
}

// Issues #413/#414: dragging a selected image to move it, or dragging one of
// its corner handles to resize it. Both read the SVG's current on-screen size
// vs. its viewBox to convert mouse-pixel deltas into scene units - deltas
// only, never absolute positions, so there's no dependency on the SVG's
// screen offset, only its scale. This is what makes it testable without a
// real browser: a test can set `svg.getBoundingClientRect` to a fixed value,
// the same way existing tests mock `FileReader`/`Image` for things jsdom
// can't do for real.
const MIN_IMAGE_SIZE = 10;
const DRAG_THRESHOLD = 2;
// Issue #447: a fingertip wobbles a few pixels during a tap, so a touch has to
// move further than a mouse before it counts as a drag rather than a tap.
const TOUCH_DRAG_THRESHOLD = 8;

/** How far, in screen pixels, the input that started a drag must move to drag. */
function dragThreshold(event) {
    return event.pointerType === "touch" ? TOUCH_DRAG_THRESHOLD : DRAG_THRESHOLD;
}
const CORNER_GROWTH_SIGN = {
    nw: { x: -1, y: -1 },
    ne: { x: 1, y: -1 },
    se: { x: 1, y: 1 },
    sw: { x: -1, y: 1 },
};

// Issue #446: every canvas drag goes through followDrag, which tracks the
// same kind of input the drag started with. A drag started by a pointer event
// (mouse, and later touch and pen) follows that one pointer; a drag started
// by a plain mouse event (browsers without Pointer Events, and jsdom tests)
// follows the mouse. Only one drag runs at a time.
let activeDrag = null;
// Issue #448: every pointer currently pressed on the canvas, by pointerId,
// with its kind ("mouse", "touch" or "pen"). A contextmenu event that doesn't
// name its pointer is a long press if a touch or pen is still down, and the
// keyboard's otherwise. Each pointer is removed only by its own release, so a
// rejected palm can neither replace nor clear a pen that is still held.
const heldPointers = new Map();
// Pointers whose press was rejected because another pointer was already
// editing (a palm during a pen stroke), by pointerId. The click such a pointer
// still generates must not change the selection, even after the drag has
// ended. An entry is for that one pointer's click only: it is dropped by that
// click, by the pointer's cancel, by the next accepted press, or by its own
// timer IGNORED_CLICK_WINDOW_MS after the pointer is released, so a stale one
// can't swallow a real click and the map can't grow without bound.
const ignoredPointers = new Map();
const IGNORED_CLICK_WINDOW_MS = 1000;
// A compatibility click that doesn't name its pointer is matched to the
// rejected press by where it lands (the objects under it may have been
// redrawn meanwhile), and is used up by one click.
const IGNORED_CLICK_DISTANCE = 12;

function dropIgnoredPointer(pointerId) {
    const entry = ignoredPointers.get(pointerId);
    if (!entry) return;
    clearTimeout(entry.timer);
    ignoredPointers.delete(pointerId);
}

function clearIgnoredPointers() {
    for (const pointerId of [...ignoredPointers.keys()]) dropIgnoredPointer(pointerId);
}

/** The released rejected pointer a click with no pointerId most likely came from, if any. */
function findIgnoredPointerForClick(event) {
    const now = Date.now();
    for (const [pointerId, entry] of ignoredPointers) {
        if (!entry.released || now - entry.releasedAt > IGNORED_CLICK_WINDOW_MS) continue;
        if (Math.hypot(event.clientX - entry.x, event.clientY - entry.y) > IGNORED_CLICK_DISTANCE) continue;
        return pointerId;
    }
    return undefined;
}

/**
 * Calls `onMove` for each move of the input that started the drag, and
 * `onEnd` once when it is released or cancelled. Returns a function that
 * stops the drag early without calling `onEnd`.
 * @param {PointerEvent|MouseEvent} startEvent
 * @param {(event: PointerEvent|MouseEvent) => void} onMove
 * @param {(event: PointerEvent|MouseEvent) => void} onEnd
 * @returns {() => void}
 */
function followDrag(startEvent, onMove, onEnd) {
    if (activeDrag) activeDrag.stop();
    const isPointer = startEvent.type === "pointerdown";
    const moveType = isPointer ? "pointermove" : "mousemove";
    const endTypes = isPointer ? ["pointerup", "pointercancel"] : ["mouseup"];
    const pointerId = isPointer ? startEvent.pointerId : null;
    const isSameInput = (event) => !isPointer || event.pointerId === pointerId;

    function stop() {
        document.removeEventListener(moveType, handleMove);
        for (const type of endTypes) document.removeEventListener(type, handleEnd);
        window.removeEventListener("blur", handleBlur);
        if (activeDrag === drag) activeDrag = null;
    }
    function handleMove(event) {
        if (!isSameInput(event)) return;
        // The mouse button was let go outside the window, where the page
        // never hears the release: end the drag rather than let it stick.
        if (isPointer && event.pointerType === "mouse" && event.buttons === 0) {
            handleEnd(event);
            return;
        }
        onMove(event);
    }
    function handleEnd(event) {
        if (!isSameInput(event)) return;
        stop();
        onEnd(event);
    }
    // Switching to another window mid-drag ends the drag where it is.
    function handleBlur(event) {
        stop();
        onEnd(event);
    }

   // finish() ends the drag as if it were let go now (Issue #450).
    const drag = { stop, isPointer, finish: handleBlur };
    activeDrag = drag;
    document.addEventListener(moveType, handleMove);
    for (const type of endTypes) document.addEventListener(type, handleEnd);
    window.addEventListener("blur", handleBlur);
    return stop;
}

function getSceneScale(svg) {
    const rect = svg.getBoundingClientRect();
    // Parsed from the attribute directly, not `.viewBox.baseVal` - jsdom's
    // SVG support leaves that an empty stub, and parsing the attribute string
    // works identically in a real browser too since renderScene always keeps
    // it in sync via setAttribute.
    const [, , vbWidth, vbHeight] = (svg.getAttribute("viewBox") || "0 0 0 0").split(" ").map(Number);
    return {
        x: rect.width ? vbWidth / rect.width : 1,
        y: rect.height ? vbHeight / rect.height : 1,
    };
}

/**
 * Rotates a delta *vector* (not a point - no center needed) by -degrees, to
 * convert a mouse-drag delta measured in global scene axes into the image's
 * own local (unrotated) axes. Uses the same rotation convention as
 * sceneCanvas.js's rotatePoints, just inverted and center-free.
 */
function unrotateVector(dx, dy, degrees) {
    const radians = (degrees * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}

/**
 * Issue #473: a drag delta in the image's own (unflipped) axes. The image is
 * flipped before it is rotated, so the delta is un-rotated first and then
 * un-flipped - this keeps a handle moving the corner it is drawn on.
 */
function toImageAxes(dx, dy, image) {
    const rotation = typeof image.rotation === "number" ? image.rotation : 0;
    const local = unrotateVector(dx, dy, rotation);
    return { x: image.flipX ? -local.x : local.x, y: image.flipY ? -local.y : local.y };
}

/**
 * Starts a move-or-resize drag on the currently selected image. Moving
 * updates x/y directly (translation is rotation-invariant). Resizing scales
 * from the image's own center (which stays fixed regardless of rotation,
 * matching how sceneCanvas.js already rotates images around their center) -
 * the mouse delta is un-rotated into the image's local axes first so dragging
 * a corner grows/shrinks the image along its own edges even when rotated,
 * and width/height are scaled by the same factor so it's never distorted.
 * @param {MouseEvent} event
 * @param {SVGSVGElement} svg
 * @param {string|null} corner - "nw"|"ne"|"se"|"sw" to resize, or null to move.
 */
function startImageDrag(event, svg, corner) {
    const scene = state.active;
    const index = selectedImageIndex();
    const image = scene.images[index];
    const scale = getSceneScale(svg);
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startX = image.x;
    const startY = image.y;
    const startWidth = image.width;
    const startHeight = image.height;
    const startCrop = hasCrop(image) ? currentCropRect(image) : null;
    let didDrag = false;
    const threshold = dragThreshold(event);

    function onMove(moveEvent) {
        const dxClient = moveEvent.clientX - startClientX;
        const dyClient = moveEvent.clientY - startClientY;
        if (Math.abs(dxClient) > threshold || Math.abs(dyClient) > threshold) didDrag = true;
        if (!didDrag) return;
        const globalDx = dxClient * scale.x;
        const globalDy = dyClient * scale.y;

        if (corner) {
            const sign = CORNER_GROWTH_SIGN[corner];
            const local = toImageAxes(globalDx, globalDy, image);
            const minScale = MIN_IMAGE_SIZE / Math.min(startWidth, startHeight);
            const scaleFactor = Math.max(minScale, (startWidth + sign.x * local.x) / startWidth);
            const newWidth = startWidth * scaleFactor;
            const newHeight = startHeight * scaleFactor;
            const cx = startX + startWidth / 2;
            const cy = startY + startHeight / 2;
            image.width = newWidth;
            image.height = newHeight;
            image.x = cx - newWidth / 2;
            image.y = cy - newHeight / 2;
            if (startCrop) {
                // Issue #473: the crop is in the image's own pixels, so it
                // scales with the image to keep showing the same part of the
                // bone (and to stay inside the image, which the API requires).
                image.cropX = startCrop.x * scaleFactor;
                image.cropY = startCrop.y * scaleFactor;
                image.cropWidth = Math.min(startCrop.width * scaleFactor, newWidth - image.cropX);
                image.cropHeight = Math.min(startCrop.height * scaleFactor, newHeight - image.cropY);
            }
        } else {
            image.x = startX + globalDx;
            image.y = startY + globalDy;
        }
        renderWorkspace();
    }

    function onEnd() {
        suppressNextClick = didDrag;
        if (didDrag) markChanged();
    }

    followDrag(event, onMove, onEnd);
}

// Issue #417: non-destructive cropping. The crop rect lives in the image's
// own local box space (0..width, 0..height); absent fields mean "fully
// visible" everywhere this is read, matching sceneCanvas.js's cropRectFor.
const MIN_CROP_SIZE = 10;

function hasCrop(image) {
    return [image.cropX, image.cropY, image.cropWidth, image.cropHeight]
        .every((value) => typeof value === "number" && Number.isFinite(value));
}

function currentCropRect(image) {
    return hasCrop(image)
        ? { x: image.cropX, y: image.cropY, width: image.cropWidth, height: image.cropHeight }
        : { x: 0, y: 0, width: image.width, height: image.height };
}

/**
 * Computes a new crop rect from a corner drag, anchored at the OPPOSITE
 * corner of the crop rect itself - unlike resize's center anchor, this is
 * the standard crop-tool behavior, since there's no reason a crop needs to
 * stay centered. Clamped to stay within the image's own local box and never
 * shrink below MIN_CROP_SIZE.
 * @param {"nw"|"ne"|"se"|"sw"} corner
 * @param {{x: number, y: number, width: number, height: number}} start - crop rect at drag-start.
 * @param {{x: number, y: number}} localDelta - mouse delta in the image's own axes (toImageAxes).
 * @param {number} imageWidth
 * @param {number} imageHeight
 */
function computeCropRect(corner, start, localDelta, imageWidth, imageHeight) {
    const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
    let { x, y, width, height } = start;

    if (corner === "se" || corner === "ne") {
        width = clamp(start.width + localDelta.x, MIN_CROP_SIZE, imageWidth - start.x);
    } else {
        const rightEdge = start.x + start.width;
        x = clamp(start.x + localDelta.x, 0, rightEdge - MIN_CROP_SIZE);
        width = rightEdge - x;
    }

    if (corner === "se" || corner === "sw") {
        height = clamp(start.height + localDelta.y, MIN_CROP_SIZE, imageHeight - start.y);
    } else {
        const bottomEdge = start.y + start.height;
        y = clamp(start.y + localDelta.y, 0, bottomEdge - MIN_CROP_SIZE);
        height = bottomEdge - y;
    }

    return { x, y, width, height };
}

/**
 * Starts a crop-rect drag on the selected image's currently-grabbed corner
 * handle (Issue #417) - the same scale/un-rotate approach as startImageDrag.
 * @param {MouseEvent} event
 * @param {SVGSVGElement} svg
 * @param {"nw"|"ne"|"se"|"sw"} corner
 */
function startCropDrag(event, svg, corner) {
    const scene = state.active;
    const index = selectedImageIndex();
    const image = scene.images[index];
    const scale = getSceneScale(svg);
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startCrop = currentCropRect(image);
    let didDrag = false;
    const threshold = dragThreshold(event);

    function onMove(moveEvent) {
        const dxClient = moveEvent.clientX - startClientX;
        const dyClient = moveEvent.clientY - startClientY;
        if (Math.abs(dxClient) > threshold || Math.abs(dyClient) > threshold) didDrag = true;
        if (!didDrag) return;
        const local = toImageAxes(dxClient * scale.x, dyClient * scale.y, image);

        const next = computeCropRect(corner, startCrop, local, image.width, image.height);
        image.cropX = next.x;
        image.cropY = next.y;
        image.cropWidth = next.width;
        image.cropHeight = next.height;
        renderWorkspace();
    }

    function onEnd() {
        suppressNextClick = didDrag;
        if (didDrag) markChanged();
    }

    followDrag(event, onMove, onEnd);
}

/** Enters crop-editing mode for the selected image (Issue #417). */
function enterCropMode() {
    if (!state.active || selectedImageIndex() === null) return;
    state.cropMode = true;
    renderCanvas();
}

/** Exits crop-editing mode - a pure view toggle, since any actual crop
 * adjustment was already applied to the working copy by its drag gesture. */
function exitCropMode() {
    state.cropMode = false;
    renderCanvas();
}

/** Clears the selected image's crop back to fully visible. */
function resetSelectedImageCrop() {
    if (!state.active || selectedImageIndex() === null) return;
    const image = state.active.images[selectedImageIndex()];
    if (!image) return;
    applySelectedImageUpdate({ cropX: 0, cropY: 0, cropWidth: image.width, cropHeight: image.height });
}

// ---------------------------------------------------------------------------
// Annotations (Issue #426: #427-#438)
// ---------------------------------------------------------------------------
//
// Labels, lines, arrows, and highlight polygons are created with a tool from
// the "Add annotation" row, then selected on the canvas to move, reshape,
// style, reorder, or delete them. Every change edits the working copy and is
// stored with the next Save, like image edits. Edits are made on the
// annotation as drawn and stored back through storeAnnotationGeometry, so an
// annotation imported with a bone keeps following its image.

const NUDGE_STEP = 1;
const NUDGE_STEP_LARGE = 10;
// A line shorter than this (scene pixels) is treated as a stray click.
const MIN_LINE_LENGTH = 4;
// A polygon click this close to the last corner is the second half of a double-click.
const DUPLICATE_POINT_DISTANCE = 3;
const DEFAULT_LABEL_TEXT = "New label";
const DEFAULT_HIGHLIGHT_STROKE = "#b8860b";
const TOOL_HINTS = {
    text: "Click the canvas where the label should go.",
    line: "Drag on the canvas to draw the line.",
    arrow: "Drag from the arrow's tail to the point it should point at.",
    polygon: "Click to place each corner, then choose Finish shape, press Enter, or click the first corner.",
    pointer: "Click the feature the label points to.",
};

const round2 = (value) => Math.round(value * 100) / 100;

function selectedAnnotation() {
    const scene = state.active;
    const index = selectedAnnotationIndex();
    if (!scene || index === null || index < 0 || index >= scene.annotations.length) return null;
    return scene.annotations[index];
}

// Issue #440: selecting objects with the mouse and keyboard. A click selects
// the object under it; Escape or a click on empty canvas clears the
// selection; Tab and Shift+Tab step through the drawn objects from the top of
// the stack down.
// Issue #441: where objects overlap, clicking again in the same spot (or
// Alt+clicking anywhere on the stack) selects the next object down, wrapping
// back to the top, so an image under a highlight can still be reached.
const MAX_ANNOUNCED_TEXT = 40;
// How far apart, in screen pixels, two clicks can be and still count as the same spot.
const SAME_SPOT_DISTANCE = 4;
// Where the last selecting click was, in client coordinates, or null.
let lastSelectClick = null;

/**
 * Every drawn object as { kind, index }, topmost first: annotations are
 * drawn over images, and each later object over the ones before it.
 * Objects the canvas can't draw aren't included.
 */
function selectableObjects() {
    const svg = dom.canvas.querySelector("svg");
    if (!svg) return [];
    const annotationIndexes = new Set(
        [...svg.querySelectorAll("[data-scene-annotation-index]")].map((node) => Number(node.dataset.sceneAnnotationIndex))
    );
    const imageIndexes = [...svg.querySelectorAll("[data-scene-image-index]")].map((node) => Number(node.dataset.sceneImageIndex));
    return [
        ...[...annotationIndexes].reverse().map((index) => ({ kind: "annotation", index })),
        ...imageIndexes.reverse().map((index) => ({ kind: "image", index })),
    ];
}

function announceSelection() {
    const { kind, index } = state.selection;
    let name = "image";
    if (kind === "annotation") {
        const annotation = selectedAnnotation();
        name = describeAnnotation(annotation);
        if (annotation.type === "text") {
            const text = annotation.text.replace(/\s+/g, " ").trim();
            name += ` "${text.length > MAX_ANNOUNCED_TEXT ? `${text.slice(0, MAX_ANNOUNCED_TEXT)}…` : text}"`;
        }
    }
    const objects = selectableObjects();
    const position = objects.findIndex((object) => object.kind === kind && object.index === index);
    const message = position === -1 ? `Selected ${name}.` : `Selected ${name}, ${position + 1} of ${plural(objects.length, "object")}.`;
    announce(state.overlapCount > 1 ? `${message} ${overlapHint()}` : message);
}

function overlapHint() {
    return `${state.overlapCount} objects overlap here. Click again in the same spot, or Alt+click, to select the next one down.`;
}

/**
 * Selects an object the user picked, and says which one it is.
 * @param {"image"|"annotation"} kind
 * @param {number} index
 * @param {{ overlapCount?: number }} [options] - how many objects were under the click.
 */
function selectObject(kind, index, { overlapCount = 0 } = {}) {
    select(kind, index);
    state.overlapCount = overlapCount;
    keepCanvasInPlace(renderCanvas);
    announceSelection();
}

/**
 * Redraws while keeping the canvas where it is on screen. Selecting shows the
 * image or annotation toolbar above the canvas (and clearing hides it), which
 * would otherwise push the scene out from under the pointer, so the next
 * click "in the same spot" would land on a different part of it.
 */
function keepCanvasInPlace(redraw) {
    const before = dom.canvas.getBoundingClientRect().top;
    redraw();
    const shift = dom.canvas.getBoundingClientRect().top - before;
    // Instant, not the page's smooth scrolling, so a quick next click finds the canvas already back.
    if (shift) window.scrollBy({ top: shift, behavior: "instant" });
}

/** The object a canvas node belongs to, as { kind, index }, or null. */
function objectOfNode(node) {
    const annotationNode = node.closest("[data-scene-annotation-index]");
    if (annotationNode) return { kind: "annotation", index: Number(annotationNode.dataset.sceneAnnotationIndex) };
    const imageNode = node.closest("[data-scene-image-index]");
    return imageNode ? { kind: "image", index: Number(imageNode.dataset.sceneImageIndex) } : null;
}

/**
 * Every object under a mouse event, topmost first. The one the browser
 * reports as clicked always comes first, so the result agrees with what the
 * user sees on top even where hit areas and geometry differ slightly.
 */
function objectsUnderEvent(event) {
    const svg = dom.canvas.querySelector("svg");
    const clicked = objectOfNode(event.target);
    const stack = svg && svg.contains(event.target) ? objectsAt(state.active, clientToScene(svg, event)) : [];
    if (!clicked) return stack;
    return [clicked, ...stack.filter((object) => object.kind !== clicked.kind || object.index !== clicked.index)];
}

/** A click on the canvas with no tool in use: selects, steps down a stack of objects, or clears. */
function handleSelectClick(event) {
    const sameSpot = Boolean(lastSelectClick) &&
        Math.hypot(event.clientX - lastSelectClick.x, event.clientY - lastSelectClick.y) <= SAME_SPOT_DISTANCE;
    lastSelectClick = { x: event.clientX, y: event.clientY };
    let stack = objectsUnderEvent(event);
    if (state.cropMode) {
        // While cropping, annotations can't be selected; a click on one does nothing.
        if (stack.length > 0 && stack[0].kind === "annotation") return;
        stack = stack.filter((object) => object.kind === "image");
    }
    if (stack.length === 0) {
        clearSelection();
        return;
    }
    const current = stack.findIndex(isSelected);
    let target = stack[0];
    if (current !== -1 && (sameSpot || event.altKey)) target = stack[(current + 1) % stack.length];
    else if (event.altKey && stack.length > 1) target = stack[1];
    selectObject(target.kind, target.index, { overlapCount: stack.length });
}

/** Clears the selection the user dismissed. `quiet` skips the announcement. */
function clearSelection({ quiet = false } = {}) {
    if (!state.selection) return;
    deselect();
    keepCanvasInPlace(renderCanvas);
    if (!quiet) announce("Nothing selected.");
}

/**
 * Tab and Shift+Tab on the canvas select the next or previous object. Past
 * either end the selection is cleared and focus leaves the canvas as usual.
 * @returns {boolean} Whether the key was handled.
 */
function handleSelectionTab(event) {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (!state.active || state.tool || state.cropMode) return false;
    const objects = selectableObjects();
    const current = objects.findIndex(isSelected);
    if (current === -1 && event.shiftKey) return false;
    const next = event.shiftKey ? current - 1 : current + 1;
    if (next < 0 || next >= objects.length) {
        clearSelection({ quiet: true });
        return false;
    }
    selectObject(objects[next].kind, objects[next].index);
    return true;
}

/** Where a mouse event is in scene coordinates. */
function clientToScene(svg, event) {
    const rect = svg.getBoundingClientRect();
    const [viewX, viewY] = (svg.getAttribute("viewBox") || "0 0 0 0").split(" ").map(Number);
    const scale = getSceneScale(svg);
    return [
        round2(viewX + (event.clientX - (rect.left || 0)) * scale.x),
        round2(viewY + (event.clientY - (rect.top || 0)) * scale.y),
    ];
}

/** Sets the value of a toolbar control, unless the user is typing in it. */
function setIdleValue(input, value) {
    const text = String(value);
    if (document.activeElement !== input && input.value !== text) input.value = text;
}

/** Shows the annotation tools' state and the selected annotation's controls. */
function updateAnnotationControls() {
    if (!dom.annotationTools) return;
    for (const button of dom.annotationTools.querySelectorAll("[data-tool]")) {
        button.setAttribute("aria-pressed", String(state.tool === button.dataset.tool));
    }
    dom.toolHint.hidden = !state.tool;
    dom.toolHint.textContent = state.tool ? TOOL_HINTS[state.tool] : "";
    dom.toolCancel.hidden = !state.tool;
    dom.polygonFinish.hidden = state.tool !== "polygon";
    dom.polygonFinish.disabled = !state.draft || state.draft.points.length < 3;
    dom.canvas.classList.toggle("is-drawing", Boolean(state.tool));

    const annotation = selectedAnnotation();
    dom.annotationToolbar.hidden = !annotation;
    if (!annotation) {
        dom.annotationTextError.hidden = true;
        return;
    }
    const shown = displayedAnnotation(annotation, state.active);
    const isText = annotation.type === "text";
    const isLine = annotation.type === "line" || annotation.type === "arrow";
    const isPolygon = annotation.type === "polygon";
    dom.annotationLabel.textContent = `Selected ${describeAnnotation(annotation)}:`;
    dom.annotationTextField.hidden = !isText;
    dom.annotationSizeField.hidden = !isText;
    dom.annotationPointer.hidden = !isText;
    dom.annotationWidthField.hidden = !isLine;
    dom.annotationOpacityField.hidden = !isPolygon;

    if (isText) {
        if (dom.annotationTextError.hidden) setIdleValue(dom.annotationText, annotation.text);
        setIdleValue(dom.annotationSize, Math.round(textBox(shown).fontSize * 10) / 10);
        setIdleValue(dom.annotationColor, toColorInputValue(annotation.color, DEFAULT_TEXT_COLOR));
    } else if (isLine) {
        setIdleValue(dom.annotationWidth, round2(typeof shown.strokeWidth === "number" ? shown.strokeWidth : 2));
        setIdleValue(dom.annotationColor, toColorInputValue(annotation.stroke, DEFAULT_LINE_COLOR));
    } else if (isPolygon) {
        setIdleValue(dom.annotationColor, toColorInputValue(annotation.fill, DEFAULT_HIGHLIGHT_COLOR));
        const opacity = typeof annotation.fillOpacity === "number" ? annotation.fillOpacity
            : typeof annotation.opacity === "number" ? annotation.opacity
                : DEFAULT_HIGHLIGHT_OPACITY;
        setIdleValue(dom.annotationOpacity, clampHighlightOpacity(opacity));
    }

    const last = state.active.annotations.length - 1;
    dom.annotationBack.disabled = selectedAnnotationIndex() === 0;
    dom.annotationBackward.disabled = selectedAnnotationIndex() === 0;
    dom.annotationForward.disabled = selectedAnnotationIndex() === last;
    dom.annotationFront.disabled = selectedAnnotationIndex() === last;
}

/**
 * Starts (or, given null or the tool already in use, stops) an annotation
 * tool. Any other selection is cleared, except that the pointer tool keeps
 * its label selected.
 * @param {"text"|"line"|"arrow"|"polygon"|"pointer"|null} tool
 */
function setTool(tool) {
    if (!state.active) return;
    const next = tool === state.tool ? null : tool;
    if (next === "pointer" && (!selectedAnnotation() || selectedAnnotation().type !== "text")) return;
    endLineDraw();
    state.tool = next;
    state.draft = null;
    if (next && next !== "pointer") deselect();
    renderCanvas();
    if (next) {
        announce(TOOL_HINTS[next]);
        dom.canvas.focus();
    }
}

function cancelTool() {
    if (!state.tool) return;
    endLineDraw();
    state.tool = null;
    state.draft = null;
    renderCanvas();
    announce("Drawing cancelled.");
}

/** Adds a new annotation on top of the others and selects it. */
function addAnnotation(annotation) {
    state.active.annotations.push(annotation);
    state.tool = null;
    state.draft = null;
    select("annotation", state.active.annotations.length - 1);
    markChanged();
    renderWorkspace();
}

/** Issue #427: places a new label with placeholder text, ready to type over. */
function placeTextLabel([x, y]) {
    addAnnotation({
        id: crypto.randomUUID(),
        type: "text",
        text: DEFAULT_LABEL_TEXT,
        x,
        y,
        fontSize: 18,
        fontWeight: "600",
        color: DEFAULT_TEXT_COLOR,
    });
    announce("Label added. Type its text in the Text box. Save to keep it.");
    dom.annotationText.focus();
    dom.annotationText.select();
}

/**
 * Issue #432: adds a pointer line from the selected label to `target`. It
 * starts on the label's edge, records the label's id, and follows the label's
 * image if the label is linked to one.
 */
function addPointerLine(target) {
    const label = selectedAnnotation();
    if (!label || label.type !== "text") {
        cancelTool();
        return;
    }
    const scene = state.active;
    if (typeof label.id !== "string") label.id = crypto.randomUUID();
    const [x1, y1] = anchorOnBox(textBox(displayedAnnotation(label, scene)), target);
    const line = {
        id: crypto.randomUUID(),
        type: "line",
        x1,
        y1,
        x2: target[0],
        y2: target[1],
        stroke: toColorInputValue(label.color, DEFAULT_LINE_COLOR),
        strokeWidth: 1.5,
        labelId: label.id,
    };
    if (label.sourceImageId !== undefined && label.sourceImageFrame) {
        line.sourceImageId = label.sourceImageId;
        line.sourceImageFrame = { ...label.sourceImageFrame };
        storeAnnotationGeometry(line, { ...line }, scene);
    }
    addAnnotation(line);
    announce("Pointer line added. Drag its ends to adjust it. Save to keep it.");
    dom.canvas.focus();
}

/**
 * Stops a line or arrow drag that is still in progress, so its listeners
 * never see a draft that was cleared (Escape, a tool change, another scene).
 * The mouse button is still down, so the click that follows its release is
 * ignored too. Safe to call when no drag is active.
 */
function endLineDraw() {
    if (!stopLineDraw) return;
    stopLineDraw();
    suppressNextClick = true;
}

/** Issues #431/#433: draws a line or arrow by dragging from its start to its end. */
function startLineDraw(event, svg) {
    endLineDraw();
    const type = state.tool;
    const start = clientToScene(svg, event);
    const scale = getSceneScale(svg);
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    state.draft = { type, points: [start, start] };

    function detach() {
        stopFollowing();
        if (stopLineDraw === detach) stopLineDraw = null;
    }

    function onMove(moveEvent) {
        if (!state.draft) return;
        state.draft.points[1] = [
            round2(start[0] + (moveEvent.clientX - startClientX) * scale.x),
            round2(start[1] + (moveEvent.clientY - startClientY) * scale.y),
        ];
        renderCanvas();
    }

    function onEnd() {
        if (stopLineDraw === detach) stopLineDraw = null;
        suppressNextClick = true;
        if (!state.draft) return;
        const [[x1, y1], [x2, y2]] = state.draft.points;
        if (Math.hypot(x2 - x1, y2 - y1) < MIN_LINE_LENGTH) {
            state.draft = null;
            renderCanvas();
            announce(`Drag on the canvas to draw the ${type}.`);
            return;
        }
        addAnnotation({ id: crypto.randomUUID(), type, x1, y1, x2, y2, stroke: DEFAULT_LINE_COLOR, strokeWidth: 2 });
        announce(`${type === "arrow" ? "Arrow" : "Line"} added. Drag its ends to adjust it. Save to keep it.`);
        dom.canvas.focus();
    }

    const stopFollowing = followDrag(event, onMove, onEnd);
    stopLineDraw = detach;
    renderCanvas();
}

/** Issue #434: adds a corner to the highlight being drawn, or finishes it on its first corner. */
function addPolygonPoint(point, target) {
    if (!state.draft) state.draft = { type: "polygon", points: [] };
    const points = state.draft.points;
    if (points.length >= 3 && target && target.closest("[data-draft-start]")) {
        finishPolygon();
        return;
    }
    const last = points[points.length - 1];
    if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < DUPLICATE_POINT_DISTANCE) return;
    points.push(point);
    renderCanvas();
}

function finishPolygon() {
    const points = state.draft ? state.draft.points : [];
    if (points.length < 3) {
        announce("A highlight needs at least 3 corners.");
        return;
    }
    addAnnotation({
        id: crypto.randomUUID(),
        type: "polygon",
        points: points.map((point) => [...point]),
        fill: DEFAULT_HIGHLIGHT_COLOR,
        fillOpacity: DEFAULT_HIGHLIGHT_OPACITY,
        stroke: DEFAULT_HIGHLIGHT_STROKE,
        strokeWidth: 1.5,
    });
    announce("Highlight added. Drag its corners to reshape it. Save to keep it.");
    dom.canvas.focus();
}

/** The selected label's pointer lines, each with its drawn geometry before the edit. */
function pointerLinesOf(label, scene) {
    if (label.type !== "text") return [];
    return scene.annotations
        .filter((other) => other !== label && isPointerLineFor(other, label))
        .map((line) => ({ line, start: clone(displayedAnnotation(line, scene)) }));
}

/** Moves the label end of each pointer line by (dx, dy), so it stays on its moved label. */
function movePointerLines(pointers, labelBox, dx, dy, scene) {
    for (const { line, start } of pointers) {
        storeAnnotationGeometry(line, moveAnnotationPoint(start, labelEndIndex(start, labelBox), dx, dy), scene);
    }
}

/** Puts each pointer line created for a label back on its edge after the label changed size or text. */
function reanchorPointerLines(label, scene) {
    const shownLabel = displayedAnnotation(label, scene);
    for (const line of scene.annotations) {
        if (line === label || typeof line.labelId !== "string" || !isPointerLineFor(line, label)) continue;
        storeAnnotationGeometry(line, reanchorPointerLine(displayedAnnotation(line, scene), shownLabel), scene);
    }
}

/**
 * Issues #429/#431/#433/#435: drags the selected annotation. "move" moves all
 * of it (and a label's pointer lines with it), "point" moves one line end or
 * polygon corner, and "resize" scales a label's text from its top-left corner.
 * @param {MouseEvent} event
 * @param {SVGSVGElement} svg
 * @param {"move"|"point"|"resize"} mode
 * @param {number} [pointIndex]
 */
function startAnnotationDrag(event, svg, mode, pointIndex) {
    const scene = state.active;
    const annotation = selectedAnnotation();
    const start = clone(displayedAnnotation(annotation, scene));
    const startBox = annotation.type === "text" ? textBox(start) : null;
    const pointers = pointerLinesOf(annotation, scene);
    const scale = getSceneScale(svg);
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    let didDrag = false;
    const threshold = dragThreshold(event);

    function onMove(moveEvent) {
        const dxClient = moveEvent.clientX - startClientX;
        const dyClient = moveEvent.clientY - startClientY;
        if (Math.abs(dxClient) > threshold || Math.abs(dyClient) > threshold) didDrag = true;
        if (!didDrag) return;
        const dx = dxClient * scale.x;
        const dy = dyClient * scale.y;

        if (mode === "point") {
            storeAnnotationGeometry(annotation, moveAnnotationPoint(start, pointIndex, dx, dy), scene);
        } else if (mode === "resize" && startBox) {
            const factor = startBox.width > 0 ? (startBox.width + dx) / startBox.width : 1;
            storeAnnotationGeometry(annotation, resizeText(start, startBox.fontSize * factor), scene);
            reanchorPointerLines(annotation, scene);
        } else {
            storeAnnotationGeometry(annotation, translateAnnotation(start, dx, dy), scene);
            movePointerLines(pointers, startBox, dx, dy, scene);
        }
        renderWorkspace();
    }

    function onEnd() {
        suppressNextClick = didDrag;
        if (didDrag) markChanged();
    }

    followDrag(event, onMove, onEnd);
}

/** Moves the selected annotation by a few scene pixels with the arrow keys. */
function nudgeSelectedAnnotation(dx, dy) {
    const scene = state.active;
    const annotation = selectedAnnotation();
    if (!annotation) return;
    const start = displayedAnnotation(annotation, scene);
    const startBox = annotation.type === "text" ? textBox(start) : null;
    const pointers = pointerLinesOf(annotation, scene);
    storeAnnotationGeometry(annotation, translateAnnotation(start, dx, dy), scene);
    movePointerLines(pointers, startBox, dx, dy, scene);
    markChanged({ group: "nudge" });
    renderWorkspace();
}

/**
 * Applies a toolbar change to the selected annotation.
 * @param {(annotation: object, scene: object) => void} edit
 * @param {{ reanchor?: boolean, group?: string }} [options] - reanchor puts a
 *   label's pointer lines back on its edge after its size or text changed;
 *   group is passed to markChanged, so a run of these edits undoes as one.
 */
function editSelectedAnnotation(edit, { reanchor = false, group = null } = {}) {
    const annotation = selectedAnnotation();
    if (!annotation) return;
    const scene = state.active;
    edit(annotation, scene);
    if (reanchor) reanchorPointerLines(annotation, scene);
    markChanged({ group });
    renderWorkspace();
}

/** Issue #428: changes the selected label's text as the user types. An empty label isn't applied. */
function handleAnnotationTextInput() {
    const text = dom.annotationText.value;
    if (!text.trim()) {
        dom.annotationTextError.hidden = false;
        dom.annotationTextError.textContent = "A label needs some text. Type its text, or use Delete annotation to remove it.";
        dom.annotationText.setAttribute("aria-invalid", "true");
        return;
    }
    dom.annotationTextError.hidden = true;
    dom.annotationText.removeAttribute("aria-invalid");
    editSelectedAnnotation((annotation) => {
        annotation.text = text;
    }, { reanchor: true, group: "text" });
}

/** Leaving the text box empty keeps the label's last text. */
function handleAnnotationTextBlur() {
    if (dom.annotationTextError.hidden) return;
    dom.annotationTextError.hidden = true;
    dom.annotationText.removeAttribute("aria-invalid");
    const annotation = selectedAnnotation();
    if (annotation && annotation.type === "text") {
        dom.annotationText.value = annotation.text;
        announce(`The label wasn't left empty; it still reads "${annotation.text}".`);
    }
}

function handleAnnotationSizeChange() {
    const fontSize = Number(dom.annotationSize.value);
    if (!Number.isFinite(fontSize) || fontSize <= 0) return;
    editSelectedAnnotation((annotation, scene) => {
        storeAnnotationGeometry(annotation, resizeText(displayedAnnotation(annotation, scene), fontSize), scene);
    }, { reanchor: true });
}

function handleAnnotationWidthChange() {
    const width = Number(dom.annotationWidth.value);
    if (!Number.isFinite(width) || width <= 0) return;
    editSelectedAnnotation((annotation, scene) => {
        const shown = displayedAnnotation(annotation, scene);
        storeAnnotationGeometry(annotation, { ...shown, strokeWidth: clampStrokeWidth(width) }, scene);
    });
}

/** Issue #436 (and the color of labels, lines, and arrows). */
function handleAnnotationColorInput() {
    const color = dom.annotationColor.value;
    editSelectedAnnotation((annotation) => {
        if (annotation.type === "text") {
            annotation.color = color;
        } else if (annotation.type === "polygon") {
            annotation.fill = color;
            annotation.stroke = color;
        } else {
            annotation.stroke = color;
        }
    }, { group: "color" });
}

/**
 * Issue #436: a highlight's opacity applies to its fill only, so its outline
 * stays clear. An imported region's whole-shape `opacity` is replaced by it.
 */
function handleAnnotationOpacityInput() {
    const opacity = Number(dom.annotationOpacity.value);
    if (!Number.isFinite(opacity)) return;
    editSelectedAnnotation((annotation) => {
        annotation.fillOpacity = clampHighlightOpacity(opacity);
        delete annotation.opacity;
    }, { group: "opacity" });
}

/**
 * Issue #438: moves the selected annotation up or down the annotation stack.
 * Images are always drawn under annotations, so their order never changes.
 * @param {1|-1|"front"|"back"} direction
 */
function moveSelectedAnnotation(direction) {
    const annotations = state.active ? state.active.annotations : null;
    const index = selectedAnnotationIndex();
    if (!annotations || !selectedAnnotation()) return;
    const last = annotations.length - 1;
    const target = direction === "front" ? last : direction === "back" ? 0 : index + direction;
    if (target < 0 || target > last || target === index) return;
    const [annotation] = annotations.splice(index, 1);
    annotations.splice(target, 0, annotation);
    state.selection.index = target;
    markChanged();
    renderWorkspace();
    const position = target === last ? "in front of all other annotations"
        : target === 0 ? "behind all other annotations"
            : `at layer ${target + 1} of ${annotations.length}`;
    announce(`The ${describeAnnotation(annotation)} is now ${position}.`);
}

/** Issues #430/#437: deletes the selected annotation, and a label's pointer lines with it. */
function deleteSelectedAnnotation() {
    const annotation = selectedAnnotation();
    if (!annotation) return;
    const scene = state.active;
    const removed = new Set([annotation, ...pointerLinesOf(annotation, scene).map(({ line }) => line)]);
    scene.annotations = scene.annotations.filter((other) => !removed.has(other));
    deselect();
    markChanged();
    renderWorkspace();
    const kind = describeAnnotation(annotation);
    announce(removed.size > 1
        ? `Label and its ${plural(removed.size - 1, "pointer line")} deleted. Save to keep the change.`
        : `${kind.charAt(0).toUpperCase()}${kind.slice(1)} deleted. Save to keep the change.`);
    dom.canvas.focus();
}

/** A click on the canvas while an annotation tool is in use. */
function handleToolClick(event) {
    const svg = dom.canvas.querySelector("svg");
    if (!svg) return;
    const point = clientToScene(svg, event);
    if (state.tool === "text") placeTextLabel(point);
    else if (state.tool === "pointer") addPointerLine(point);
    else if (state.tool === "polygon") addPolygonPoint(point, event.target);
}

/** Keyboard use of annotations on the canvas. Returns whether the key was handled. */
function handleAnnotationKey(event) {
    if (event.key === "Escape" && state.tool) {
        cancelTool();
        return true;
    }
    if (state.tool === "polygon") {
        if (event.key === "Enter") {
            finishPolygon();
            return true;
        }
        if (event.key === "Backspace" && state.draft && state.draft.points.length > 0) {
            state.draft.points.pop();
            renderCanvas();
            return true;
        }
        return false;
    }
    if (state.tool || !selectedAnnotation()) return false;
    if (event.key === "Escape") {
        clearSelection();
        return true;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
        deleteSelectedAnnotation();
        return true;
    }
    const step = event.shiftKey ? NUDGE_STEP_LARGE : NUDGE_STEP;
    const deltas = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!deltas[event.key]) return false;
    nudgeSelectedAnnotation(...deltas[event.key]);
    return true;
}

/**
 * Imports one or more image files into the currently open scene as new,
 * unselected image objects in the working copy (Issues #411/#412). They're
 * stored with the next Save. Unsupported or oversized files are skipped with
 * a combined error message rather than aborting the whole import.
 * @param {FileList|File[]} fileList - Files chosen via the import input.
 * @returns {Promise<void>}
 */
async function handleImportFiles(fileList) {
    // Copied before the first await: the change handler resets the input,
    // which empties this same FileList in Chromium (Issue #478).
    const files = Array.from(fileList || []);
    if (!state.active || files.length === 0) return;
    // The user can open a different scene while a file is still being read;
    // images read for the scene they left are dropped with it.
    const token = state.activeToken;
    const baseImageCount = state.active.images.length;
    let totalSrcLength = state.active.images.reduce((sum, img) => sum + img.src.length, 0);

    dom.imageImportError.hidden = true;
    dom.imageImportError.textContent = "";

    const skipped = [];
    const added = [];

    for (const file of files) {
        if (!SUPPORTED_IMAGE_TYPES.includes(file.type)) {
            skipped.push(`${file.name} (unsupported type)`);
            continue;
        }
        if (file.size > MAX_IMPORT_FILE_SIZE) {
            skipped.push(`${file.name} (too large, max 2MB)`);
            continue;
        }

        try {
            const dataUrl = await readFileAsDataUrl(file);
            if (totalSrcLength + dataUrl.length > MAX_SCENE_IMAGES_TOTAL_LENGTH) {
                skipped.push(`${file.name} (scene is near its image size limit)`);
                continue;
            }
            const natural = await loadImageDimensions(dataUrl);
            const { width, height } = scaleToFit(natural.width, natural.height, MAX_IMPORT_DIMENSION);
            const offset = IMPORT_OFFSET_STEP * (baseImageCount + added.length + 1);
            const image = { id: crypto.randomUUID(), src: dataUrl, x: offset, y: offset, width, height };
            added.push(image);
            totalSrcLength += dataUrl.length;
            if (token === state.activeToken) state.active.images.push(image);
        } catch {
            skipped.push(`${file.name} (could not be read)`);
        }
    }

    if (token !== state.activeToken) return;
    if (skipped.length > 0) {
        const addedPart = added.length > 0 ? `${plural(added.length, "image")} added. ` : "";
        dom.imageImportError.hidden = false;
        dom.imageImportError.textContent =
            `${addedPart}${plural(skipped.length, "file")} skipped: ${skipped.join(", ")}.`;
    }

    if (added.length > 0) {
        markChanged();
        renderWorkspace();
        announce(`${plural(added.length, "image")} added to the scene. Save to keep ${added.length === 1 ? "it" : "them"}.`);
    }
}

// ---------------------------------------------------------------------------
// Import images from an existing bone (Issue #466)
// ---------------------------------------------------------------------------

/**
 * Builds the bone list for the import picker from /combined-data: each boneset,
 * followed by its bones, each followed by its bone parts.
 */
async function loadBoneOptions() {
    if (state.boneOptions) return state.boneOptions;
    const response = await fetch("/combined-data");
    if (!response.ok) throw new SceneApiError(response.status, `HTTP ${response.status}`);
    const data = await response.json();

    const groups = (data.bonesets || []).map((boneset) => {
        const options = [{ id: boneset.id, label: `${boneset.name} (whole boneset)` }];
        for (const bone of (data.bones || []).filter((b) => b.boneset === boneset.id)) {
            options.push({ id: bone.id, label: bone.name });
            for (const part of (data.subbones || []).filter((sb) => sb.bone === bone.id)) {
                options.push({ id: part.id, label: `\u2014 ${part.name}` });
            }
        }
        return { label: boneset.name, options };
    });
    state.boneOptions = groups;
    return groups;
}

function renderBoneOptions(groups) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a bone\u2026";
    dom.importSelect.replaceChildren(placeholder);

    for (const group of groups) {
        const optgroup = document.createElement("optgroup");
        optgroup.label = group.label;
        for (const { id, label } of group.options) {
            const option = document.createElement("option");
            option.value = id;
            option.textContent = label;
            optgroup.append(option);
        }
        dom.importSelect.append(optgroup);
    }
    dom.importSelect.disabled = false;
}

function showImportError(message) {
    dom.importError.hidden = false;
    dom.importError.textContent = message;
}

function clearImageChoices() {
    state.importRequest += 1;
    dom.importImageList.replaceChildren();
    dom.importImages.hidden = true;
    if (dom.importExtras) dom.importExtras.hidden = true;
}

function hideImportForm() {
    if (!dom || !dom.importForm) return;
    dom.importForm.hidden = true;
    dom.importError.hidden = true;
    dom.importSelect.value = "";
    clearImageChoices();
    if (dom.importLabels) {
        dom.importLabels.checked = true;
        dom.importRegions.checked = true;
    }
    dom.importToggle.setAttribute("aria-expanded", "false");
}

/**
 * Shows a checkbox (with a small preview) for each of the chosen bone's images,
 * all selected by default, in the order the viewer shows them.
 */
function renderImageChoices(images) {
    if (images.length === 0) {
        showImportError("That item has no images to import. Choose a different bone.");
        return;
    }
    for (const image of images) {
        const choice = document.createElement("label");
        choice.className = "scene-import-image";

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = image.filename;
        checkbox.checked = true;

        const preview = document.createElement("img");
        preview.src = image.url;
        preview.alt = "";
        preview.loading = "lazy";

        const name = document.createElement("span");
        name.textContent = image.filename;

        choice.append(checkbox, preview, name);
        dom.importImageList.append(choice);
    }
    dom.importImages.hidden = false;
    if (dom.importExtras) dom.importExtras.hidden = false;
}

async function handleImportBoneChange() {
    clearImageChoices();
    dom.importError.hidden = true;
    const boneId = dom.importSelect.value;
    if (!boneId) return;

    const requestId = state.importRequest;
    try {
        const response = await fetch(`/api/bone-data/?boneId=${encodeURIComponent(boneId)}`);
        if (requestId !== state.importRequest) return;
        if (!response.ok) {
            showImportError(response.status === 404
                ? "That item has no saved content to import."
                : "Couldn't load that bone's images. Try again.");
            return;
        }
        const data = await response.json();
        if (requestId !== state.importRequest) return;
        renderImageChoices(data.images || []);
    } catch {
        if (requestId === state.importRequest) showImportError("Couldn't load that bone's images. Try again.");
    }
}

async function showImportForm() {
    dom.importForm.hidden = false;
    dom.importError.hidden = true;
    dom.importToggle.setAttribute("aria-expanded", "true");
    dom.importSelect.focus();
    if (state.boneOptions) return;

    try {
        renderBoneOptions(await loadBoneOptions());
        setBusy(state.busy);
    } catch {
        showImportError("Couldn't load the list of bones. Close this form and try again.");
    }
}

async function handleImport(event) {
    event.preventDefault();
    if (state.busy || !state.active) return;

    const boneId = dom.importSelect.value;
    if (!boneId) {
        showImportError("Choose a bone to import.");
        dom.importSelect.focus();
        return;
    }

    const choices = [...dom.importImageList.querySelectorAll("input[type=checkbox]")];
    const filenames = choices.filter((choice) => choice.checked).map((choice) => choice.value);
    if (filenames.length === 0) {
        showImportError(choices.length === 0
            ? "Wait for the bone's images to load, or choose a different bone."
            : "Choose at least one image to import.");
        return;
    }

    const label = dom.importSelect.selectedOptions[0].textContent.replace(/^\u2014\s*/, "");
    // Captured before any await: the scene list stays clickable during an
    // import, so state.active may be a different scene by the time it finishes.
    const token = state.activeToken;
    const sceneId = state.active.id;
    const originY = nextImportRowY(state.active.images);
    setBusy(true);
    dom.importError.hidden = true;
    announce(`Importing images from ${label}\u2026`);
    try {
        const annotations = dom.importLabels
            ? { labels: dom.importLabels.checked, regions: dom.importRegions.checked }
            : undefined;
        const result = await importLegacyImages(sceneId, boneId, filenames, annotations, originY);
        const { imported, importedAnnotations, warnings } = result;
        if (token !== state.activeToken) {
            setBusy(false);
            hideImportForm();
            announce(`The import from ${imported.name} was dropped because a different scene was opened.`);
            return;
        }
        // The import only changes the working copy; it's stored with the
        // user's other edits on the next Save (Issue #452).
        const scene = state.active;
        // Issue #536: record the view each imported image is meant to show.
        scene.images.push(...withIntendedViews(result.images || []));
        scene.annotations = [...(scene.annotations || []), ...(result.annotations || [])];
        if (result.importLogEntry) {
            scene.importLog = [...(scene.importLog || []), result.importLogEntry].slice(-MAX_IMPORT_LOG_ENTRIES);
        }
        markChanged();
        setBusy(false);
        hideImportForm();
        renderWorkspace();

        const annotationCount = importedAnnotations
            ? importedAnnotations.labels + importedAnnotations.lines + importedAnnotations.regions
            : 0;
        let message = annotationCount > 0
            ? `Imported ${plural(imported.count, "image")} and ${plural(annotationCount, "annotation")} from ${imported.name}.`
            : `Imported ${plural(imported.count, "image")} from ${imported.name}.`;
        message += " Save to keep the import.";
        if (warnings && warnings.length > 0) {
            message += ` ${plural(warnings.length, "import note")} below.`;
            dom.canvasNote.hidden = false;
            dom.canvasNote.textContent = `Import notes: ${warnings
                .map((w) => `${w.filename || w.item}: ${w.reason}`)
                .join("; ")}.`;
        }
        announce(message);
        dom.importToggle.focus();
    } catch (error) {
        setBusy(false);
        const message = describeError(error, "import");
        showImportError(message);
        announce(message);
    }
}

export function getActiveScene() {
    return state.active;
}

function setFitToWidth(fit) {
    state.fitToWidth = fit;
    dom.fitToggle.textContent = fit ? "Show actual size" : "Fit to width";
    if (state.active) renderCanvas();
}

function enterEditor() {
    dom.viewer.hidden = true;
    dom.editorView.hidden = false;
    dom.enterButton.setAttribute("aria-pressed", "true");
    dom.editorHeading.focus();
    loadLibrary();
}

/**
 * Issue #444: leaves the editor, asking first when the open scene has unsaved
 * changes. Leaving doesn't discard them - the working copy stays open and is
 * still here on coming back - but nothing outside the editor shows them, and
 * closing or reloading the page would lose them.
 * @returns {boolean} Whether the editor was left.
 */
function requestLeaveEditor() {
    if (hasUnsavedChanges()) {
        const leave = window.confirm(
            `"${state.active.name}" has unsaved changes. Leave the Scene Editor without saving? ` +
            "They stay here until you close or reload the page, but the bone viewer only shows saved scenes."
        );
        if (!leave) {
            announce("Still in the Scene Editor. Your changes aren't saved yet.");
            return false;
        }
    }
    leaveEditor();
    return true;
}

function leaveEditor() {
    dom.editorView.hidden = true;
    dom.viewer.hidden = false;
    dom.enterButton.setAttribute("aria-pressed", "false");
    dom.enterButton.focus();
}

export function initializeSceneEditor(root = document) {
    const $ = (id) => root.getElementById(id);
    dom = {
        viewer: $("editor-view"),
        editorView: $("scene-editor-view"),
        enterButton: $("text-button-SceneEditor"),
        backButton: $("scene-editor-back"),
        editorHeading: $("scene-editor-heading"),
        status: $("scene-editor-status"),
        newButton: $("scene-new"),
        emptyNewButton: $("scene-empty-new"),
        sceneList: $("scene-list"),
        libraryEmpty: $("scene-library-empty"),
        libraryMessage: $("scene-library-message"),
        libraryMessageText: $("scene-library-message-text"),
        libraryRetry: $("scene-library-retry"),
        workspace: $("scene-workspace"),
        workspaceEmpty: $("scene-workspace-empty"),
        workspaceLoading: $("scene-workspace-loading"),
        workspaceScene: $("scene-workspace-scene"),
        workspaceError: $("scene-workspace-error"),
        workspaceErrorText: $("scene-workspace-error-text"),
        workspaceRetry: $("scene-workspace-retry"),
        workspaceSecondary: $("scene-workspace-secondary"),
        titleRow: $("scene-title-row"),
        sceneTitle: $("scene-title"),
        sceneMeta: $("scene-meta"),
        sceneSources: $("scene-sources"),
        saveStatus: $("scene-save-status"),
        saveButton: $("scene-save"),
        undoButton: $("scene-undo"),
        redoButton: $("scene-redo"),
        duplicateButton: $("scene-duplicate"),
        renameButton: $("scene-rename"),
        deleteButton: $("scene-delete"),
        renameForm: $("scene-rename-form"),
        renameInput: $("scene-rename-input"),
        renameSubmit: $("scene-rename-submit"),
        renameCancel: $("scene-rename-cancel"),
        renameError: $("scene-rename-error"),
        fitToggle: $("scene-fit-toggle"),
        publishButton: $("scene-publish"),
        statusBadge: $("scene-status-badge"),
        statusNote: $("scene-status-note"),
        canvas: $("scene-canvas"),
        canvasEmpty: $("scene-canvas-empty"),
        canvasNote: $("scene-canvas-note"),
        selectionHint: $("scene-selection-hint"),
        viewControls: $("scene-view-controls"),
        zoomOut: $("scene-zoom-out"),
        zoomIn: $("scene-zoom-in"),
        zoomLevel: $("scene-zoom-level"),
        zoomReset: $("scene-zoom-reset"),
        labelHint: $("scene-label-hint"),
        zoomToLabels: $("scene-zoom-to-labels"),
        importButton: $("scene-import-image"),
        importButtonEmpty: $("scene-canvas-empty-import"),
        importInput: $("scene-import-input"),
        imageImportError: $("scene-image-import-error"),
        imageToolbar: $("scene-image-toolbar"),
        imageForward: $("scene-image-forward"),
        imageBackward: $("scene-image-backward"),
        imageRemove: $("scene-image-remove"),
        imageView: $("scene-image-view"),
        imageRotateLeft90: $("scene-image-rotate-left-90"),
        imageRotateLeft15: $("scene-image-rotate-left-15"),
        imageRotateRight15: $("scene-image-rotate-right-15"),
        imageRotateRight90: $("scene-image-rotate-right-90"),
        imageFlipHorizontal: $("scene-image-flip-horizontal"),
        imageFlipVertical: $("scene-image-flip-vertical"),
        imageCropStart: $("scene-image-crop-start"),
        imageCropDone: $("scene-image-crop-done"),
        imageCropReset: $("scene-image-crop-reset"),
        importToggle: $("scene-import-toggle"),
        importForm: $("scene-import-form"),
        importSelect: $("scene-import-select"),
        importSubmit: $("scene-import-submit"),
        importCancel: $("scene-import-cancel"),
        importError: $("scene-import-error"),
        importImages: $("scene-import-images"),
        importImageList: $("scene-import-image-list"),
        importExtras: $("scene-import-extras"),
        importLabels: $("scene-import-labels"),
        importRegions: $("scene-import-regions"),
        annotationTools: $("scene-annotation-tools"),
        toolHint: $("scene-tool-hint"),
        toolCancel: $("scene-tool-cancel"),
        polygonFinish: $("scene-polygon-finish"),
        annotationToolbar: $("scene-annotation-toolbar"),
        annotationLabel: $("scene-annotation-label"),
        annotationTextField: $("scene-annotation-text-field"),
        annotationText: $("scene-annotation-text"),
        annotationTextError: $("scene-annotation-text-error"),
        annotationSizeField: $("scene-annotation-size-field"),
        annotationSize: $("scene-annotation-size"),
        annotationWidthField: $("scene-annotation-width-field"),
        annotationWidth: $("scene-annotation-width"),
        annotationColor: $("scene-annotation-color"),
        annotationOpacityField: $("scene-annotation-opacity-field"),
        annotationOpacity: $("scene-annotation-opacity"),
        annotationPointer: $("scene-annotation-pointer"),
        annotationBack: $("scene-annotation-back"),
        annotationBackward: $("scene-annotation-backward"),
        annotationForward: $("scene-annotation-forward"),
        annotationFront: $("scene-annotation-front"),
        annotationDelete: $("scene-annotation-delete"),
    };
    if (!dom.editorView || !dom.enterButton) return;

    dom.enterButton.addEventListener("click", () => {
        if (dom.editorView.hidden) enterEditor();
        else requestLeaveEditor();
    });
    dom.backButton.addEventListener("click", requestLeaveEditor);
    const editorView = dom.editorView;
    document.addEventListener(OPEN_SCENE_EVENT, (event) => {
        // Skip if this page was re-rendered and this editor is no longer on it.
        if (!editorView.isConnected || !event.detail || !event.detail.sceneId) return;
        openSceneFromViewer(event.detail.sceneId);
    });
    document.addEventListener(SCENES_CHANGED_EVENT, () => {
        // A presentation import added or updated scenes: refresh the list (Issue #540).
        if (editorView.isConnected) void loadLibrary();
    });
    dom.newButton.addEventListener("click", handleCreate);
    dom.emptyNewButton.addEventListener("click", handleCreate);
    dom.libraryRetry.addEventListener("click", loadLibrary);
    dom.renameButton.addEventListener("click", showRenameForm);
    dom.renameForm.addEventListener("submit", handleRename);
    dom.renameCancel.addEventListener("click", () => {
        hideRenameForm();
        dom.renameButton.focus();
    });
    dom.renameInput.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.stopPropagation();
            hideRenameForm();
            dom.renameButton.focus();
        }
    });
    dom.deleteButton.addEventListener("click", handleDelete);
    if (dom.saveButton) dom.saveButton.addEventListener("click", () => handleSave());
    dom.undoButton.addEventListener("click", undo);
    dom.redoButton.addEventListener("click", redo);
    document.addEventListener("keydown", handleUndoKey);
    if (dom.duplicateButton) dom.duplicateButton.addEventListener("click", handleDuplicate);
    if (dom.publishButton) dom.publishButton.addEventListener("click", handlePublishToggle);
    dom.fitToggle.addEventListener("click", () => setFitToWidth(!state.fitToWidth));
    dom.zoomOut.addEventListener("click", () => setZoom(state.zoom / ZOOM_STEP));
    dom.zoomIn.addEventListener("click", () => setZoom(state.zoom * ZOOM_STEP));
    dom.zoomReset.addEventListener("click", resetView);
    if (dom.zoomToLabels) dom.zoomToLabels.addEventListener("click", zoomToReadLabels);
    // Ctrl + the scroll wheel (also what a trackpad pinch sends) zooms around
    // the pointer; the scroll wheel on its own still scrolls, which pans.
    dom.canvas.addEventListener("wheel", (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        setZoom(state.zoom * Math.exp(-event.deltaY * 0.002), event, { announce: false });
    }, { passive: false });
    // While a new width hasn't been handled yet, a scroll is the browser
    // fitting the old scroll position to the new size, not the user moving.
    dom.canvas.addEventListener("scroll", () => {
        if (dom.canvas.offsetWidth === lastCanvasWidth) rememberViewCenter();
    });
    if (typeof ResizeObserver === "function") {
        new ResizeObserver(handleCanvasResize).observe(dom.canvas);
    } else {
        window.addEventListener("resize", handleCanvasResize);
    }
    if (dom.importToggle) {
        dom.importToggle.addEventListener("click", () => {
            if (dom.importForm.hidden) showImportForm();
            else hideImportForm();
        });
        dom.importForm.addEventListener("submit", handleImport);
        dom.importSelect.addEventListener("change", handleImportBoneChange);
        dom.importCancel.addEventListener("click", () => {
            hideImportForm();
            dom.importToggle.focus();
        });
    }

    dom.importButton.addEventListener("click", () => dom.importInput.click());
    dom.importButtonEmpty.addEventListener("click", () => dom.importInput.click());
    dom.importInput.addEventListener("change", (event) => {
        handleImportFiles(event.target.files);
        event.target.value = "";
    });
    dom.canvas.addEventListener("click", (event) => {
        // Issue #448: a tap that lands mid-drag (a palm during a pen stroke)
        // doesn't select or deselect anything.
        if (activeDrag && activeDrag.isPointer) return;
        // A click from a rejected pointer is ignored once, by id where the
        // browser says which pointer it came from, otherwise by position.
        const ignoredId = event.pointerId === undefined ? findIgnoredPointerForClick(event) : event.pointerId;
        const ignored = ignoredId === undefined ? null : ignoredPointers.get(ignoredId);
        if (ignored) {
            const fresh = ignored.released && Date.now() - ignored.releasedAt <= IGNORED_CLICK_WINDOW_MS;
            dropIgnoredPointer(ignoredId);
            if (fresh) return;
        }
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        if (state.tool) {
            handleToolClick(event);
            return;
        }
        // A press on an object cancels the browser's own focus change (it may
        // start a drag), so the canvas takes focus here: the arrow keys and
        // Delete then edit what was just picked. A double-click on a label
        // still moves focus on to its text field.
        dom.canvas.focus({ preventScroll: true });
        // A click on a handle belongs to the selected object, even without a drag.
        if (event.target.closest("[data-annotation-handle], [data-corner]")) return;
        handleSelectClick(event);
    });
    dom.canvas.addEventListener("dblclick", (event) => {
        if (state.tool === "polygon") {
            finishPolygon();
            return;
        }
        if (state.tool) return;
        // The two clicks have already picked the object (stepping down a
        // stack of overlapping ones, #441), so only a selected label opens.
        const annotation = selectedAnnotation();
        if (!annotation || annotation.type !== "text") return;
        dom.annotationText.focus();
        dom.annotationText.select();
    });
    dom.canvas.addEventListener("keydown", (event) => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && state.active) {
            const zoomKey = { "+": ZOOM_STEP, "=": ZOOM_STEP, "-": 1 / ZOOM_STEP }[event.key];
            if (zoomKey) {
                event.preventDefault();
                setZoom(state.zoom * zoomKey);
                return;
            }
            if (event.key === "0") {
                event.preventDefault();
                resetView();
                return;
            }
        }
        if (handleAnnotationKey(event) || handleImageKey(event) || handleSelectionTab(event)) {
            event.preventDefault();
            return;
        }
        if (event.key === "Escape" && state.selection) clearSelection();
    });
    // Issue #446: presses come in as pointer events (mouse, touch, pen) where
    // the browser supports them, with plain mouse events as the fallback. A
    // pointer drag cancels the browser's follow-up mouse events, and a stray
    // one is ignored while a pointer drag runs, so each press is handled once.
    window.addEventListener("resize", refreshTouchTargetScale);
    window.addEventListener("orientationchange", refreshTouchTargetScale);
    dom.canvas.addEventListener("pointerdown", handleCanvasPress);
    // Issue #448: a long press with a pen or finger opens the browser's
    // right-click menu on some systems; on the canvas it is an edit instead.
    // A mouse's right click keeps its menu.
    dom.canvas.addEventListener("contextmenu", (event) => {
        const type = event.pointerType ||
            ([...heldPointers.values()].find((held) => held === "pen" || held === "touch") || "");
        if (type === "pen" || type === "touch") event.preventDefault();
    });
    // A pointer is remembered only while it is held, which is when a long
    // press raises its context menu. A cancel also means no click follows.
    document.addEventListener("pointerup", (event) => {
        heldPointers.delete(event.pointerId);
        const ignored = ignoredPointers.get(event.pointerId);
        if (ignored) {
            // Its click, if there is one, follows now; if none does, the entry goes by itself.
            Object.assign(ignored, { released: true, releasedAt: Date.now(), x: event.clientX, y: event.clientY });
            clearTimeout(ignored.timer);
            ignored.timer = setTimeout(() => dropIgnoredPointer(event.pointerId), IGNORED_CLICK_WINDOW_MS);
        }
    }, true);
    document.addEventListener("pointercancel", (event) => {
        heldPointers.delete(event.pointerId);
        dropIgnoredPointer(event.pointerId);
    }, true);
    window.addEventListener("blur", () => heldPointers.clear());
    dom.canvas.addEventListener("mousedown", (event) => {
        if (activeDrag && activeDrag.isPointer) return;
        handleCanvasPress(event);
    });
    // Issue #449: a mouse or pen press that didn't start an edit (on empty
    // space or an unselected object) drags the view instead. These run after
    // the press handlers above, so an edit always wins and a pan never moves
    // an object. A finger already pans by scrolling the canvas.
    dom.canvas.addEventListener("pointerdown", startPanFromPress);
    dom.canvas.addEventListener("mousedown", startPanFromPress);
    function startPanFromPress(event) {
        if (activeDrag || !state.active || state.tool) return;
        if (event.button !== undefined && event.button !== 0) return;
        if (event.isPrimary === false || event.pointerType === "touch" || !canPan()) return;
        startPan(event);
    }
    function startPan(event) {
        const startX = event.clientX;
        const startY = event.clientY;
        const startLeft = dom.canvas.scrollLeft;
        const startTop = dom.canvas.scrollTop;
        const threshold = dragThreshold(event);
        let panned = false;
        dom.canvas.classList.add("is-panning");
        followDrag(event, (moveEvent) => {
            const dx = moveEvent.clientX - startX;
            const dy = moveEvent.clientY - startY;
            if (Math.abs(dx) > threshold || Math.abs(dy) > threshold) panned = true;
            if (!panned) return;
            dom.canvas.scrollLeft = startLeft - dx;
            dom.canvas.scrollTop = startTop - dy;
        }, () => {
            dom.canvas.classList.remove("is-panning");
            // Letting go after a pan doesn't select what it ends over.
            suppressNextClick = panned;
        });
    }

    // Issue #449: pinching two fingers on the canvas zooms around the point
    // between them. A finger that is already editing an object keeps editing.
    const fingers = new Map();
    let pinch = null;
    const fingerGap = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const fingerMiddle = ([a, b]) => ({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
    dom.canvas.addEventListener("pointerdown", (event) => {
        if (event.pointerType !== "touch") return;
        fingers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
        if (fingers.size === 2 && !(activeDrag && activeDrag.isPointer)) {
            const pair = [...fingers.values()];
            pinch = { gap: fingerGap(pair), zoom: state.zoom };
        }
    });
    document.addEventListener("pointermove", (event) => {
        if (!fingers.has(event.pointerId)) return;
        fingers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
        if (!pinch || fingers.size !== 2) return;
        const pair = [...fingers.values()];
        if (pinch.gap > 0) setZoom(pinch.zoom * (fingerGap(pair) / pinch.gap), fingerMiddle(pair), { announce: false });
    });
    const liftFinger = (event) => {
        if (!fingers.delete(event.pointerId)) return;
        if (fingers.size < 2 && pinch) {
            pinch = null;
            announce(`Zoom ${Math.round(state.zoom * 100)}%.`);
        }
    };
    document.addEventListener("pointerup", liftFinger);
    document.addEventListener("pointercancel", liftFinger);
    function handleCanvasPress(event) {
        if (event.pointerType && event.type === "pointerdown") heldPointers.set(event.pointerId, event.pointerType);
        // Only the main button (left mouse button, a finger, or a pen tip)
        // edits; the other buttons, including a pen's barrel button and
        // eraser, keep their usual browser behavior.
        if (event.button !== undefined && event.button !== 0) return;
        if (event.isPrimary === false || (event.type === "pointerdown" && activeDrag && activeDrag.isPointer)) {
            // Issue #448: while one pointer is dragging, another press (a
            // palm resting on the screen during a pen stroke) doesn't take
            // over, and neither does the click it generates afterwards.
            // Cancelling the press also stops the browser's compatibility mouse events for it.
            if (event.type === "pointerdown" && event.cancelable) event.preventDefault();
            if (event.pointerId !== undefined) {
                dropIgnoredPointer(event.pointerId);
                ignoredPointers.set(event.pointerId, { released: false, releasedAt: 0, x: 0, y: 0, timer: null });
            }
            return;
        }
        clearIgnoredPointers();
        // A drag's own click may never arrive (its node was redrawn away), so
        // a new press always starts with clicks counting again.
        suppressNextClick = false;
        if (!state.active) return;
        if (state.tool === "line" || state.tool === "arrow") {
            const drawingSvg = dom.canvas.querySelector("svg");
            if (!drawingSvg) return;
            event.preventDefault();
            startLineDraw(event, drawingSvg);
            return;
        }
        if (state.tool) return;
        // Issue #442: a press anywhere on the selected object drags it, even
        // where another object is drawn over it (it was reached with #441's
        // click-again), and a press on anything else never moves anything.
        const isOnSelected = () => objectsUnderEvent(event).some(isSelected);
        if (selectedAnnotation()) {
            const annotationSvg = dom.canvas.querySelector("svg");
            const annotationHandle = event.target.closest("[data-annotation-handle]");
            if (!annotationSvg) return;
            if (annotationHandle) {
                event.preventDefault();
                startAnnotationDrag(event, annotationSvg, annotationHandle.dataset.annotationHandle,
                    Number(annotationHandle.dataset.pointIndex));
            } else if (isOnSelected()) {
                event.preventDefault();
                startAnnotationDrag(event, annotationSvg, "move");
            }
            return;
        }
        if (selectedImageIndex() === null) return;
        const image = state.active.images[selectedImageIndex()];
        if (!image) return;

        const handle = event.target.closest("[data-corner]");
        const svg = dom.canvas.querySelector("svg");
        if (!svg) return;

        if (state.cropMode) {
            if (!handle) return;
            event.preventDefault();
            startCropDrag(event, svg, handle.dataset.corner);
            return;
        }

        if (!handle && !isOnSelected()) return;

        event.preventDefault();
        startImageDrag(event, svg, handle ? handle.dataset.corner : null);
    }

    dom.imageForward.addEventListener("click", () => moveSelectedImage(1));
    dom.imageBackward.addEventListener("click", () => moveSelectedImage(-1));
    dom.imageRemove.addEventListener("click", handleImageRemove);
    dom.imageCropStart.addEventListener("click", enterCropMode);
    dom.imageCropDone.addEventListener("click", exitCropMode);
    dom.imageCropReset.addEventListener("click", resetSelectedImageCrop);
    dom.imageRotateLeft90.addEventListener("click", () => rotateSelectedImage(-90));
    dom.imageRotateLeft15.addEventListener("click", () => rotateSelectedImage(-15));
    dom.imageRotateRight15.addEventListener("click", () => rotateSelectedImage(15));
    dom.imageRotateRight90.addEventListener("click", () => rotateSelectedImage(90));
    dom.imageFlipHorizontal.addEventListener("click", () => flipSelectedImage("horizontal"));
    dom.imageFlipVertical.addEventListener("click", () => flipSelectedImage("vertical"));

    if (dom.annotationTools) {
        for (const button of dom.annotationTools.querySelectorAll("[data-tool]")) {
            button.addEventListener("click", () => setTool(button.dataset.tool));
        }
        dom.annotationTools.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && state.tool) cancelTool();
        });
        dom.toolCancel.addEventListener("click", () => {
            cancelTool();
            dom.canvas.focus();
        });
        dom.polygonFinish.addEventListener("click", finishPolygon);
        dom.annotationText.addEventListener("input", handleAnnotationTextInput);
        dom.annotationText.addEventListener("blur", handleAnnotationTextBlur);
        dom.annotationSize.addEventListener("change", handleAnnotationSizeChange);
        dom.annotationWidth.addEventListener("change", handleAnnotationWidthChange);
        dom.annotationColor.addEventListener("input", handleAnnotationColorInput);
        dom.annotationOpacity.addEventListener("input", handleAnnotationOpacityInput);
        dom.annotationPointer.addEventListener("click", () => setTool("pointer"));
        dom.annotationBack.addEventListener("click", () => moveSelectedAnnotation("back"));
        dom.annotationBackward.addEventListener("click", () => moveSelectedAnnotation(-1));
        dom.annotationForward.addEventListener("click", () => moveSelectedAnnotation(1));
        dom.annotationFront.addEventListener("click", () => moveSelectedAnnotation("front"));
        dom.annotationDelete.addEventListener("click", deleteSelectedAnnotation);
    }

    renderWorkspace();
}

document.addEventListener("DOMContentLoaded", () => initializeSceneEditor());