/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkshopApp } from "./app";
import {
  EXAMPLE_PROMPT,
  OnboardingTour,
  STORAGE_KEY,
  TOUR_STEPS,
  computePopoverPosition,
  initOnboarding,
  isSuppressedByUrl,
  readDismissed,
  shouldAutoOpen,
  writeDismissed,
  type StorageLike,
} from "./onboarding";

class FakeClassList {
  #classes = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) this.#classes.add(token);
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) this.#classes.delete(token);
  }

  contains(token: string): boolean {
    return this.#classes.has(token);
  }
}

class FakeElement {
  id: string;
  tagName: string;
  className = "";
  textContent = "";
  title = "";
  hidden = false;
  disabled = false;
  inert = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  onclick: (() => void) | null = null;
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  rect = { top: 100, left: 40, width: 320, height: 220 };
  focus = vi.fn(() => {
    if (activeDoc) activeDoc.activeElement = this;
  });
  scrollIntoView = vi.fn();
  #attributes = new Map<string, string>();

  constructor(tagName: string, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
  }

  get offsetWidth(): number {
    return 300;
  }

  get lastElementChild(): FakeElement | null {
    return this.children.at(-1) ?? null;
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  setAttribute(name: string, value: string): void {
    this.#attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.#attributes.get(name) ?? null;
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        node.parent = this;
        this.children.push(node);
      }
    }
  }

  prepend(...nodes: Array<FakeElement | string>): void {
    const added: FakeElement[] = [];
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        node.parent = this;
        added.push(node);
      }
    }
    this.children.unshift(...added);
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (!selector.startsWith(".")) return [];
    const cls = selector.slice(1);
    return this.children.filter((child) => child.classList.contains(cls));
  }
}

let activeDoc: { activeElement: FakeElement | null } | null = null;

const WORKSHOP_IDS = [
  "letter",
  "letter-paper",
  "open-letter-btn",
  "wishes",
  "child",
  "chimney",
  "sack",
  "sack-empty",
  "delivered",
  "empty-sack",
  "skip-letter",
  "elf",
  "elf-says",
  "sleigh",
  "sleigh-tag",
  "log",
  "announcer",
  "bench",
  "sky",
  "log-panel",
] as const;

const ONBOARDING_IDS = [
  "onboarding-replay",
  "onboarding-tour",
  "onboarding-step",
  "onboarding-close",
  "onboarding-title",
  "onboarding-body",
  "onboarding-prompt-box",
  "onboarding-prompt",
  "onboarding-copy",
  "onboarding-skip",
  "onboarding-back",
  "onboarding-next",
] as const;

type AllId = (typeof WORKSHOP_IDS)[number] | (typeof ONBOARDING_IDS)[number];

function setupDom(options: { reducedMotion?: boolean; omitIds?: string[] } = {}) {
  const omitted = new Set(options.omitIds ?? []);
  const elements = {} as Record<AllId, FakeElement>;
  for (const id of [...WORKSHOP_IDS, ...ONBOARDING_IDS]) {
    if (omitted.has(id)) continue;
    const el = new FakeElement(id.endsWith("btn") ? "button" : "div", id);
    if (id === "onboarding-tour") {
      el.hidden = true;
      el.rect = { top: 0, left: 0, width: 360, height: 220 };
    }
    if (id === "onboarding-prompt-box") el.hidden = true;
    elements[id] = el;
  }

  if (elements["bench"]) elements["bench"].rect = { top: 120, left: 400, width: 320, height: 240 };
  if (elements["sky"]) elements["sky"].rect = { top: 120, left: 760, width: 320, height: 220 };
  if (elements["log-panel"]) elements["log-panel"].rect = { top: 560, left: 40, width: 1000, height: 180 };

  const body = new FakeElement("body");
  const doc = {
    body,
    activeElement: body as FakeElement | null,
    getElementById: (id: string) => (elements as Record<string, FakeElement | undefined>)[id] ?? null,
    createElement: (tag: string) => new FakeElement(tag),
  };
  activeDoc = doc;

  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    location: { search: "" },
    matchMedia: vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" && Boolean(options.reducedMotion),
    })),
    addEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    }),
    removeEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
      listeners.get(type)?.delete(handler);
    }),
    dispatch: (type: string, event: Record<string, unknown> = {}) => {
      for (const handler of [...(listeners.get(type) ?? [])]) handler(event);
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };

  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);

  return { doc, win, elements };
}

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("onboarding pure helpers", () => {
  it("isSuppressedByUrl handles presence, truthy, and falsy ?no-onboarding values", () => {
    expect(isSuppressedByUrl("?no-onboarding")).toBe(true);
    expect(isSuppressedByUrl("?no-onboarding=1")).toBe(true);
    expect(isSuppressedByUrl("?no-onboarding=true")).toBe(true);
    expect(isSuppressedByUrl("?foo=1&no-onboarding")).toBe(true);
    expect(isSuppressedByUrl("")).toBe(false);
    expect(isSuppressedByUrl("?no-onboarding=0")).toBe(false);
    expect(isSuppressedByUrl("?no-onboarding=false")).toBe(false);
    expect(isSuppressedByUrl("?other=1")).toBe(false);
  });

  it("readDismissed, writeDismissed, and shouldAutoOpen handle storage and errors safely", () => {
    const store = createMemoryStorage();
    expect(readDismissed(store)).toBe(false);
    expect(shouldAutoOpen({ search: "", storage: store })).toBe(true);
    expect(shouldAutoOpen({ search: "?no-onboarding", storage: store })).toBe(false);
    expect(store.data.size).toBe(0);

    writeDismissed(store);
    expect(store.data.get(STORAGE_KEY)).toBe("1");
    expect(readDismissed(store)).toBe(true);
    expect(shouldAutoOpen({ search: "", storage: store })).toBe(false);

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readDismissed(null)).toBe(false);
    expect(readDismissed(throwingStorage)).toBe(false);
    expect(() => writeDismissed(null)).not.toThrow();
    expect(() => writeDismissed(throwingStorage)).not.toThrow();
    expect(shouldAutoOpen({ search: "", storage: throwingStorage })).toBe(true);
  });

  it("computePopoverPosition places below, flips above near bottom, and clamps on narrow viewports", () => {
    const popover = { width: 360, height: 200 };
    const desktop = { width: 1024, height: 768 };

    // Fits below target
    expect(computePopoverPosition({ top: 100, left: 100, width: 300, height: 200 }, popover, desktop)).toEqual({
      top: 312,
      left: 70,
    });

    // Near bottom -> flips above target
    expect(computePopoverPosition({ top: 560, left: 100, width: 300, height: 180 }, popover, desktop)).toEqual({
      top: 348,
      left: 70,
    });

    // Narrow mobile viewport -> clamps within margin
    const mobile = { width: 320, height: 480 };
    const widePopover = { width: 296, height: 200 };
    expect(computePopoverPosition({ top: 200, left: 260, width: 280, height: 200 }, widePopover, mobile)).toEqual({
      top: 268,
      left: 12,
    });
  });
});

describe("OnboardingTour controller", () => {
  afterEach(() => {
    activeDoc = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("auto-opens on first visit without stealing focus, announces Step 1, and steps through all 4 panels", () => {
    const { doc, win, elements } = setupDom();
    const storage = createMemoryStorage();
    const tour = new OnboardingTour({ hasWebMcp: true, search: "", storage });

    expect(tour.isOpen).toBe(true);
    expect(tour.currentStep).toBe(0);
    expect(doc.body.classList.contains("tour-active")).toBe(true);
    expect(elements["onboarding-tour"].hidden).toBe(false);
    expect(elements["onboarding-tour"].focus).not.toHaveBeenCalled();
    expect(elements["onboarding-replay"].getAttribute("aria-expanded")).toBe("true");
    expect(elements["announcer"].textContent).toBe("Workshop tour opened. Step 1 of 4: Read the letter.");
    expect(elements["letter"].classList.contains("tour-highlight")).toBe(true);
    expect(elements["onboarding-back"].disabled).toBe(true);
    expect(elements["onboarding-next"].textContent).toBe("Next");
    expect(elements["onboarding-prompt-box"].hidden).toBe(true);

    // Step 2: bench
    elements["onboarding-next"].onclick?.();
    expect(tour.currentStep).toBe(1);
    expect(elements["letter"].classList.contains("tour-highlight")).toBe(false);
    expect(elements["bench"].classList.contains("tour-highlight")).toBe(true);
    expect(elements["onboarding-back"].disabled).toBe(false);

    // Step 3: sky
    elements["onboarding-next"].onclick?.();
    expect(tour.currentStep).toBe(2);
    expect(elements["bench"].classList.contains("tour-highlight")).toBe(false);
    expect(elements["sky"].classList.contains("tour-highlight")).toBe(true);

    // Step 4: log-panel with WebMCP prompt
    elements["onboarding-next"].onclick?.();
    expect(tour.currentStep).toBe(3);
    expect(elements["sky"].classList.contains("tour-highlight")).toBe(false);
    expect(elements["log-panel"].classList.contains("tour-highlight")).toBe(true);
    expect(elements["onboarding-next"].textContent).toBe("Done");
    expect(elements["onboarding-prompt-box"].hidden).toBe(false);
    expect(elements["onboarding-prompt"].textContent).toBe(EXAMPLE_PROMPT);

    // Back returns to Step 3
    elements["onboarding-back"].onclick?.();
    expect(tour.currentStep).toBe(2);
    expect(elements["onboarding-next"].textContent).toBe("Next");
    expect(elements["onboarding-prompt-box"].hidden).toBe(true);

    // Viewport resize and scroll reposition popover
    const prevTop = elements["onboarding-tour"].style["top"];
    elements["sky"].rect = { top: 40, left: 760, width: 320, height: 180 };
    win.dispatch("resize");
    const afterResizeTop = elements["onboarding-tour"].style["top"];
    expect(afterResizeTop).not.toBe(prevTop);

    elements["sky"].rect = { top: 90, left: 760, width: 320, height: 180 };
    win.dispatch("scroll");
    expect(elements["onboarding-tour"].style["top"]).not.toBe(afterResizeTop);

    // Back from Step 2 moves focus off backBtn before disabling it, and open(NaN) clamps safely
    elements["onboarding-back"].onclick?.();
    expect(tour.currentStep).toBe(1);
    doc.activeElement = elements["onboarding-back"];
    elements["onboarding-back"].onclick?.();
    expect(tour.currentStep).toBe(0);
    expect(elements["onboarding-back"].disabled).toBe(true);
    expect(doc.activeElement).toBe(elements["onboarding-next"]);

    tour.open(Number.NaN, "replay");
    expect(tour.currentStep).toBe(0);

    tour.destroy();
  });

  it("suppresses auto-open with ?no-onboarding without writing storage, and allows replay anytime", () => {
    const { elements } = setupDom();
    const storage = createMemoryStorage();
    const tour = new OnboardingTour({ hasWebMcp: false, search: "?no-onboarding", storage });

    expect(tour.isOpen).toBe(false);
    expect(storage.data.size).toBe(0);
    expect(elements["onboarding-tour"].hidden).toBe(true);

    // Replay opens at Step 1 and focuses #onboarding-tour
    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(true);
    expect(tour.currentStep).toBe(0);
    expect(elements["onboarding-tour"].focus).toHaveBeenCalledWith({ preventScroll: true });

    // Toggling replay again dismisses and restores focus to #onboarding-replay
    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(false);
    expect(storage.data.get(STORAGE_KEY)).toBe("1");
    expect(elements["onboarding-replay"].focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(elements["announcer"].textContent).toBe("Workshop tour closed.");

    tour.destroy();
  });

  it("stays closed on return visit when dismissed and supports Skip, Close, Done, and Escape", () => {
    const { doc, win, elements } = setupDom();
    const storage = createMemoryStorage({ [STORAGE_KEY]: "1" });
    const tour = new OnboardingTour({ hasWebMcp: false, search: "", storage });

    expect(tour.isOpen).toBe(false);

    // Reopen and dismiss via Escape
    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(true);
    expect(win.listenerCount("keydown")).toBe(1);
    const preventDefault = vi.fn();
    win.dispatch("keydown", { key: "Escape", preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(tour.isOpen).toBe(false);
    expect(win.listenerCount("keydown")).toBe(0);
    expect(win.listenerCount("resize")).toBe(0);
    expect(win.listenerCount("scroll")).toBe(0);
    expect(doc.body.classList.contains("tour-active")).toBe(false);
    expect(elements["onboarding-replay"].focus).toHaveBeenCalledWith({ preventScroll: true });

    // Reopen and dismiss via Skip, Close, and Done
    elements["onboarding-replay"].onclick?.();
    elements["onboarding-skip"].onclick?.();
    expect(tour.isOpen).toBe(false);

    elements["onboarding-replay"].onclick?.();
    elements["onboarding-close"].onclick?.();
    expect(tour.isOpen).toBe(false);

    elements["onboarding-replay"].onclick?.();
    for (let i = 0; i < TOUR_STEPS.length - 1; i += 1) elements["onboarding-next"].onclick?.();
    expect(tour.currentStep).toBe(3);
    expect(elements["onboarding-prompt-box"].hidden).toBe(true);
    expect(elements["onboarding-body"].textContent).toContain("Chrome with WebMCP enabled");
    elements["onboarding-next"].onclick?.();
    expect(tour.isOpen).toBe(false);

    tour.destroy();
  });

  it("copies example prompt with label reset and falls back cleanly when clipboard fails or is absent", async () => {
    vi.useFakeTimers();
    const { elements } = setupDom();
    const storage = createMemoryStorage();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const tour = new OnboardingTour({
      hasWebMcp: true,
      search: "",
      storage,
      clipboard: { writeText },
    });

    for (let i = 0; i < 3; i += 1) elements["onboarding-next"].onclick?.();
    elements["onboarding-copy"].onclick?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith(EXAMPLE_PROMPT);
    expect(elements["onboarding-copy"].textContent).toBe("Copied!");
    expect(elements["announcer"].textContent).toBe("Example prompt copied.");

    await vi.advanceTimersByTimeAsync(2000);
    expect(elements["onboarding-copy"].textContent).toBe("Copy prompt");
    tour.destroy();

    // Rejected clipboard degrades without unhandled rejection
    const tourFail = new OnboardingTour({
      hasWebMcp: true,
      search: "",
      storage: createMemoryStorage(),
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    for (let i = 0; i < 3; i += 1) elements["onboarding-next"].onclick?.();
    elements["onboarding-copy"].onclick?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(elements["onboarding-copy"].textContent).toBe("Copy failed");
    expect(elements["announcer"].textContent).toBe("Could not copy automatically. Select the prompt text to copy.");
    tourFail.destroy();

    // Missing clipboard (clipboard: null) degrades cleanly
    const tourMissing = new OnboardingTour({
      hasWebMcp: true,
      search: "",
      storage: createMemoryStorage(),
      clipboard: null,
    });
    for (let i = 0; i < 3; i += 1) elements["onboarding-next"].onclick?.();
    elements["onboarding-copy"].onclick?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(elements["onboarding-copy"].textContent).toBe("Copy failed");
    expect(elements["announcer"].textContent).toBe("Could not copy automatically. Select the prompt text to copy.");
    tourMissing.destroy();

    // Deferred writeText settling after close("tool") does not overwrite announcer, copy button, or schedule timers
    let resolveCopy!: () => void;
    const deferredWrite = new Promise<void>((resolve) => {
      resolveCopy = resolve;
    });
    const tourDeferred = new OnboardingTour({
      hasWebMcp: true,
      search: "",
      storage: createMemoryStorage(),
      clipboard: { writeText: vi.fn(() => deferredWrite) },
    });
    for (let i = 0; i < 3; i += 1) elements["onboarding-next"].onclick?.();
    elements["onboarding-copy"].onclick?.();
    elements["announcer"].textContent = "Tool announcement preserved.";
    tourDeferred.close("tool");

    resolveCopy();
    await Promise.resolve();
    await Promise.resolve();

    expect(elements["announcer"].textContent).toBe("Tool announcement preserved.");
    expect(elements["onboarding-copy"].textContent).toBe("Copy prompt");
    expect(vi.getTimerCount()).toBe(0);
    tourDeferred.destroy();
  });

  it("uses auto scrollIntoView when reduced motion is preferred and smooth otherwise", () => {
    const { elements: normalEls } = setupDom({ reducedMotion: false });
    const normalTour = new OnboardingTour({ hasWebMcp: false, search: "", storage: createMemoryStorage() });
    expect(normalEls["letter"].scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
    normalTour.destroy();

    const { elements: reducedEls } = setupDom({ reducedMotion: true });
    const reducedTour = new OnboardingTour({ hasWebMcp: false, search: "", storage: createMemoryStorage() });
    expect(reducedEls["letter"].scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });
    reducedTour.destroy();
  });

  it("auto-dismisses on WebMCP tool calls without stealing focus or clobbering announcer, while UI buttons keep tour open", async () => {
    vi.useFakeTimers();
    const { doc, elements } = setupDom({ reducedMotion: true });
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const app = new WorkshopApp();
    app.render();
    const tour = initOnboarding(app, { hasWebMcp: true });

    expect(tour.isOpen).toBe(true);

    // UI button clicks do not dismiss the tour
    elements["open-letter-btn"].onclick?.();
    await vi.runAllTimersAsync();
    expect(tour.isOpen).toBe(true);

    elements["empty-sack"].onclick?.();
    expect(tour.isOpen).toBe(true);

    elements["skip-letter"].onclick?.();
    await vi.runAllTimersAsync();
    expect(tour.isOpen).toBe(true);

    // WebMCP tool call dismisses tour, persists dismissal, preserves focus & announcer
    const focusTarget = elements["letter"];
    doc.activeElement = focusTarget;
    elements["onboarding-replay"].focus.mockClear();

    const openPromise = app.openLetter();
    await vi.runAllTimersAsync();
    const letter = await openPromise;

    expect(tour.isOpen).toBe(false);
    expect(storage.data.get(STORAGE_KEY)).toBe("1");
    expect(elements["onboarding-replay"].focus).not.toHaveBeenCalled();
    expect(doc.activeElement).toBe(focusTarget);
    expect(elements["announcer"].textContent).toBe(`Letter from ${letter.child} opened.`);

    // Reopen and verify buildToy, loadSleigh, emptySack also auto-dismiss
    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(true);
    const buildPromise = app.buildToy(letter.wishes[0]);
    await vi.runAllTimersAsync();
    await buildPromise;
    expect(tour.isOpen).toBe(false);

    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(true);
    const loadPromise = app.loadSleigh(letter.child, letter.chimney);
    await vi.runAllTimersAsync();
    await loadPromise;
    expect(tour.isOpen).toBe(false);

    elements["onboarding-replay"].onclick?.();
    expect(tour.isOpen).toBe(true);
    app.emptySack();
    expect(tour.isOpen).toBe(false);

    tour.destroy();
  });

  it("degrades cleanly when onboarding DOM elements are missing", () => {
    setupDom({ omitIds: ["onboarding-tour", "onboarding-replay"] });
    const app = new WorkshopApp();
    app.render();

    const tour = initOnboarding(app, { hasWebMcp: true });
    expect(tour.isOpen).toBe(false);
    expect(() => tour.open()).not.toThrow();
    expect(() => tour.next()).not.toThrow();
    expect(() => tour.back()).not.toThrow();
    expect(() => tour.close("user")).not.toThrow();
    expect(() => tour.destroy()).not.toThrow();
  });
});
