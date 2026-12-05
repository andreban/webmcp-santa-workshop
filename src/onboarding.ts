/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Optional, non-modal 4-step spotlight onboarding tour explaining the workshop
 * panels and the WebMCP agent loop without interfering with live tools.
 */

import type { WorkshopApp } from "./app";

export const STORAGE_KEY = "santa-workshop:onboarding-dismissed:v1";
export const EXAMPLE_PROMPT =
  "Open the letter on Santa's desk, build every toy requested, and load the sleigh to deliver it.";

const COPY_RESET_MS = 2000;

export interface TourStep {
  readonly id: string;
  readonly targetId: string;
  readonly title: string;
  readonly body: string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "letter",
    targetId: "letter",
    title: "Read the letter",
    body: "Each child sends a sealed letter with wishes, name, and chimney address. Click the envelope to peek, or let an AI agent call open_letter.",
  },
  {
    id: "bench",
    targetId: "bench",
    title: "Build on the workbench",
    body: "The elf builds each requested toy when an agent calls build_toy and drops it into Santa's sack (empty_sack clears mistakes).",
  },
  {
    id: "sky",
    targetId: "sky",
    title: "Launch the sleigh",
    body: "Once the sack matches the letter, the agent calls load_sleigh with the child's name and chimney address to deliver the gifts and bring the next letter.",
  },
  {
    id: "log-panel",
    targetId: "log-panel",
    title: "Watch the tool calls",
    body: "Live WebMCP tool calls stream here.",
  },
];

export interface StorageLike {
  getItem?: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
}

export interface ClipboardLike {
  writeText?: (text: string) => Promise<void>;
}

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface SizeLike {
  width: number;
  height: number;
}

export type OpenSource = "auto" | "replay";
export type CloseReason = "user" | "tool";

export interface OnboardingOptions {
  hasWebMcp: boolean;
  search?: string;
  storage?: StorageLike | null;
  clipboard?: ClipboardLike | null;
  subscribeToolCalls?: (listener: (tool: string) => void) => () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

function defaultClipboard(): ClipboardLike | null {
  try {
    return typeof navigator !== "undefined" ? (navigator.clipboard ?? null) : null;
  } catch {
    return null;
  }
}

function defaultSearch(): string {
  try {
    return typeof window !== "undefined" ? (window.location?.search ?? "") : "";
  } catch {
    return "";
  }
}

export function isSuppressedByUrl(search: string): boolean {
  const params = new URLSearchParams(search);
  if (!params.has("no-onboarding")) return false;
  const value = (params.get("no-onboarding") ?? "").trim().toLowerCase();
  return value !== "0" && value !== "false";
}

export function readDismissed(storage?: StorageLike | null): boolean {
  if (!storage || typeof storage.getItem !== "function") return false;
  try {
    return storage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeDismissed(storage?: StorageLike | null): void {
  if (!storage || typeof storage.setItem !== "function") return;
  try {
    storage.setItem(STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors in restricted or private contexts.
  }
}

export function shouldAutoOpen(options: { search: string; storage?: StorageLike | null }): boolean {
  return !isSuppressedByUrl(options.search) && !readDismissed(options.storage);
}

export function computePopoverPosition(
  targetRect: RectLike,
  popoverRect: SizeLike,
  viewport: SizeLike,
  margin = 12,
  gap = 12,
): { top: number; left: number } {
  const maxLeft = Math.max(margin, viewport.width - popoverRect.width - margin);
  const centeredLeft = targetRect.left + (targetRect.width - popoverRect.width) / 2;
  const left = Math.round(clamp(centeredLeft, margin, maxLeft));

  const maxTop = Math.max(margin, viewport.height - popoverRect.height - margin);
  const belowTop = targetRect.top + targetRect.height + gap;
  const aboveTop = targetRect.top - gap - popoverRect.height;

  let top: number;
  if (belowTop + popoverRect.height <= viewport.height - margin) {
    top = Math.max(margin, belowTop);
  } else if (aboveTop >= margin) {
    top = Math.min(maxTop, aboveTop);
  } else {
    top = clamp(belowTop, margin, maxTop);
  }

  return { top: Math.round(top), left };
}

interface TourDom {
  replayBtn: HTMLButtonElement;
  tour: HTMLElement;
  stepLabel: HTMLElement;
  closeBtn: HTMLButtonElement;
  title: HTMLElement;
  body: HTMLElement;
  promptBox: HTMLElement;
  promptCode: HTMLElement;
  copyBtn: HTMLButtonElement;
  skipBtn: HTMLButtonElement;
  backBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  announcer: HTMLElement | null;
}

function resolveDom(): TourDom | null {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return null;
  const replayBtn = document.getElementById("onboarding-replay") as HTMLButtonElement | null;
  const tour = document.getElementById("onboarding-tour");
  const stepLabel = document.getElementById("onboarding-step");
  const closeBtn = document.getElementById("onboarding-close") as HTMLButtonElement | null;
  const title = document.getElementById("onboarding-title");
  const body = document.getElementById("onboarding-body");
  const promptBox = document.getElementById("onboarding-prompt-box");
  const promptCode = document.getElementById("onboarding-prompt");
  const copyBtn = document.getElementById("onboarding-copy") as HTMLButtonElement | null;
  const skipBtn = document.getElementById("onboarding-skip") as HTMLButtonElement | null;
  const backBtn = document.getElementById("onboarding-back") as HTMLButtonElement | null;
  const nextBtn = document.getElementById("onboarding-next") as HTMLButtonElement | null;
  const announcer = document.getElementById("announcer");

  if (
    !replayBtn ||
    !tour ||
    !stepLabel ||
    !closeBtn ||
    !title ||
    !body ||
    !promptBox ||
    !promptCode ||
    !copyBtn ||
    !skipBtn ||
    !backBtn ||
    !nextBtn
  ) {
    return null;
  }

  return {
    replayBtn,
    tour,
    stepLabel,
    closeBtn,
    title,
    body,
    promptBox,
    promptCode,
    copyBtn,
    skipBtn,
    backBtn,
    nextBtn,
    announcer,
  };
}

export class OnboardingTour {
  #hasWebMcp: boolean;
  #storage: StorageLike | null;
  #clipboard: ClipboardLike | null;
  #dom: TourDom | null;
  #isOpen = false;
  #currentStep = 0;
  #highlightedTarget: HTMLElement | null = null;
  #copyTimer: ReturnType<typeof setTimeout> | null = null;
  #copyRequestId = 0;
  #unsubscribeTools: (() => void) | null = null;
  #listenersAttached = false;
  #destroyed = false;

  #onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.#isOpen) {
      event.preventDefault?.();
      this.close("user");
    }
  };

  #onViewportChange = (): void => {
    if (this.#isOpen) this.#reposition();
  };

  constructor(options: OnboardingOptions) {
    this.#hasWebMcp = options.hasWebMcp;
    this.#storage = options.storage !== undefined ? options.storage : defaultStorage();
    this.#clipboard = options.clipboard !== undefined ? options.clipboard : defaultClipboard();
    this.#dom = resolveDom();

    if (!this.#dom) return;

    const dom = this.#dom;
    dom.replayBtn.onclick = () => {
      if (this.#isOpen) {
        this.close("user");
      } else {
        this.open(0, "replay");
      }
    };
    dom.closeBtn.onclick = () => this.close("user");
    dom.skipBtn.onclick = () => this.close("user");
    dom.backBtn.onclick = () => this.back();
    dom.nextBtn.onclick = () => {
      if (this.#currentStep >= TOUR_STEPS.length - 1) {
        this.close("user");
      } else {
        this.next();
      }
    };
    dom.copyBtn.onclick = () => {
      void this.#copyPrompt();
    };

    if (options.subscribeToolCalls) {
      this.#unsubscribeTools = options.subscribeToolCalls(() => {
        if (this.#isOpen) {
          this.close("tool");
        }
      });
    }

    const search = options.search !== undefined ? options.search : defaultSearch();
    if (shouldAutoOpen({ search, storage: this.#storage })) {
      this.open(0, "auto");
    }
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  get currentStep(): number {
    return this.#currentStep;
  }

  open(stepIndex = 0, source: OpenSource = "replay"): void {
    if (this.#destroyed || !this.#dom) return;
    const normalized = Number.isFinite(stepIndex) ? Math.trunc(stepIndex) : 0;
    const clamped = clamp(normalized, 0, TOUR_STEPS.length - 1);
    this.#currentStep = clamped;
    this.#isOpen = true;
    this.#copyRequestId += 1;
    this.#clearCopyTimer();
    this.#resetCopyLabel();

    document.body?.classList?.add("tour-active");
    this.#dom.tour.hidden = false;
    this.#dom.replayBtn.setAttribute("aria-expanded", "true");
    this.#attachWindowListeners();
    this.#renderStep();

    if (source === "replay") {
      this.#dom.tour.focus?.({ preventScroll: true });
    } else {
      const step = TOUR_STEPS[this.#currentStep];
      this.#announce(`Workshop tour opened. Step ${this.#currentStep + 1} of ${TOUR_STEPS.length}: ${step.title}.`);
    }
  }

  next(): void {
    if (!this.#isOpen || this.#currentStep >= TOUR_STEPS.length - 1) return;
    this.#currentStep += 1;
    this.#renderStep();
  }

  back(): void {
    if (!this.#isOpen || this.#currentStep <= 0) return;
    this.#currentStep -= 1;
    this.#renderStep();
  }

  close(reason: CloseReason): void {
    if (!this.#isOpen || !this.#dom) return;
    this.#isOpen = false;
    this.#copyRequestId += 1;
    this.#clearCopyTimer();
    this.#resetCopyLabel();
    this.#clearHighlight();

    document.body?.classList?.remove("tour-active");
    this.#dom.tour.hidden = true;
    this.#dom.replayBtn.setAttribute("aria-expanded", "false");
    this.#detachWindowListeners();
    writeDismissed(this.#storage);

    if (reason === "user") {
      this.#announce("Workshop tour closed.");
      this.#dom.replayBtn.focus?.({ preventScroll: true });
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#copyRequestId += 1;
    this.#unsubscribeTools?.();
    this.#unsubscribeTools = null;
    this.#clearCopyTimer();
    this.#detachWindowListeners();
    this.#clearHighlight();

    if (this.#dom) {
      document.body?.classList?.remove("tour-active");
      this.#dom.tour.hidden = true;
      this.#dom.replayBtn.setAttribute("aria-expanded", "false");
      this.#dom.replayBtn.onclick = null;
      this.#dom.closeBtn.onclick = null;
      this.#dom.skipBtn.onclick = null;
      this.#dom.backBtn.onclick = null;
      this.#dom.nextBtn.onclick = null;
      this.#dom.copyBtn.onclick = null;
    }
    this.#isOpen = false;
  }

  #renderStep(): void {
    if (!this.#dom) return;
    this.#copyRequestId += 1;
    this.#clearCopyTimer();
    this.#resetCopyLabel();

    const step = TOUR_STEPS[this.#currentStep];
    const isLast = this.#currentStep === TOUR_STEPS.length - 1;

    this.#dom.stepLabel.textContent = `Step ${this.#currentStep + 1} of ${TOUR_STEPS.length}`;
    this.#dom.title.textContent = step.title;
    if (step.id === "log-panel") {
      this.#dom.body.textContent = this.#hasWebMcp
        ? `${step.body} WebMCP tools are active in this browser—try this prompt with an AI agent:`
        : `${step.body} WebMCP is not enabled in this browser, so no agent tools are registered—try Chrome with WebMCP enabled.`;
    } else {
      this.#dom.body.textContent = step.body;
    }

    const showPrompt = isLast && this.#hasWebMcp;
    this.#dom.promptBox.hidden = !showPrompt;
    this.#dom.promptCode.textContent = showPrompt ? EXAMPLE_PROMPT : "";
    if (this.#currentStep === 0 && typeof document !== "undefined" && document.activeElement === this.#dom.backBtn) {
      this.#dom.nextBtn.focus?.({ preventScroll: true });
    }
    this.#dom.backBtn.disabled = this.#currentStep === 0;
    this.#dom.nextBtn.textContent = isLast ? "Done" : "Next";

    this.#clearHighlight();
    const target = document.getElementById(step.targetId);
    if (target) {
      target.classList?.add("tour-highlight");
      this.#highlightedTarget = target;
      target.scrollIntoView?.({
        block: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
    this.#reposition(target);
  }

  #reposition(targetOverride?: HTMLElement | null): void {
    if (!this.#dom) return;
    const step = TOUR_STEPS[this.#currentStep];
    const target = targetOverride ?? document.getElementById(step.targetId);
    if (!target || typeof target.getBoundingClientRect !== "function") return;
    if (typeof window === "undefined") return;

    const targetRect = target.getBoundingClientRect();
    const popoverSize =
      typeof this.#dom.tour.getBoundingClientRect === "function"
        ? this.#dom.tour.getBoundingClientRect()
        : { width: 360, height: 240 };
    const viewport = {
      width: window.innerWidth || 1024,
      height: window.innerHeight || 768,
    };

    const { top, left } = computePopoverPosition(
      targetRect,
      {
        width: popoverSize.width || 360,
        height: popoverSize.height || 240,
      },
      viewport,
    );

    if (this.#dom.tour.style) {
      this.#dom.tour.style.top = `${top}px`;
      this.#dom.tour.style.left = `${left}px`;
    }
  }

  async #copyPrompt(): Promise<void> {
    if (!this.#dom || !this.#isOpen) return;
    const requestId = ++this.#copyRequestId;
    this.#clearCopyTimer();
    try {
      if (!this.#clipboard || typeof this.#clipboard.writeText !== "function") {
        throw new Error("Clipboard unavailable");
      }
      await this.#clipboard.writeText(EXAMPLE_PROMPT);
      if (this.#destroyed || !this.#dom || !this.#isOpen || requestId !== this.#copyRequestId) return;
      this.#dom.copyBtn.textContent = "Copied!";
      this.#announce("Example prompt copied.");
      this.#copyTimer = setTimeout(() => {
        this.#copyTimer = null;
        this.#resetCopyLabel();
      }, COPY_RESET_MS);
    } catch {
      if (this.#destroyed || !this.#dom || !this.#isOpen || requestId !== this.#copyRequestId) return;
      this.#dom.copyBtn.textContent = "Copy failed";
      this.#announce("Could not copy automatically. Select the prompt text to copy.");
    }
  }

  #clearCopyTimer(): void {
    if (this.#copyTimer !== null) {
      clearTimeout(this.#copyTimer);
      this.#copyTimer = null;
    }
  }

  #resetCopyLabel(): void {
    if (this.#dom) {
      this.#dom.copyBtn.textContent = "Copy prompt";
    }
  }

  #clearHighlight(): void {
    if (this.#highlightedTarget) {
      this.#highlightedTarget.classList?.remove("tour-highlight");
      this.#highlightedTarget = null;
    }
  }

  #announce(text: string): void {
    if (this.#dom?.announcer) {
      this.#dom.announcer.textContent = text;
    }
  }

  #attachWindowListeners(): void {
    if (this.#listenersAttached || typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    this.#listenersAttached = true;
    window.addEventListener("keydown", this.#onKeyDown);
    window.addEventListener("resize", this.#onViewportChange);
    window.addEventListener("scroll", this.#onViewportChange, true);
  }

  #detachWindowListeners(): void {
    if (!this.#listenersAttached || typeof window === "undefined" || typeof window.removeEventListener !== "function") {
      return;
    }
    this.#listenersAttached = false;
    window.removeEventListener("keydown", this.#onKeyDown);
    window.removeEventListener("resize", this.#onViewportChange);
    window.removeEventListener("scroll", this.#onViewportChange, true);
  }
}

export function initOnboarding(app: WorkshopApp, options: { hasWebMcp: boolean }): OnboardingTour {
  return new OnboardingTour({
    hasWebMcp: options.hasWebMcp,
    subscribeToolCalls: (listener) => app.onToolCall(listener),
  });
}
