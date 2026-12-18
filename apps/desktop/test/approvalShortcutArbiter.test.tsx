// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_HANDOFF_LOCK_MS,
  type ActiveApprovalArbiterInput,
  resolveActiveApprovalId,
  resolveApprovalFocusFromDom,
} from "../src/renderer/src/lib/approvalShortcutArbiter";

function makeBaseInput(
  overrides: Partial<ActiveApprovalArbiterInput> = {},
): ActiveApprovalArbiterInput {
  return {
    activeView: "cowork",
    approvalDrawerOpen: false,
    coworkVisibleApprovalIds: ["A", "B"],
    drawerVisibleApprovalIds: ["A", "B"],
    handoffLockUntil: 0,
    now: 1000,
    editingApprovalInputId: null,
    hasHigherOverlayOpen: false,
    activeElement: null,
    ...overrides,
  };
}

describe("approvalShortcutArbiter (R13-1 / R13-2 / R13-3)", () => {
  afterEach(() => {
    cleanup();
  });

  describe("R13-1: Cowork focused card B wins over A", () => {
    it("returns focused approval card B via explicit focusedApprovalId", () => {
      const id = resolveActiveApprovalId(
        makeBaseInput({
          coworkVisibleApprovalIds: ["A", "B"],
          focusedApprovalId: "B",
        }),
      );
      expect(id).toBe("B");
    });

    it("derives focused approval card B from real DOM [data-approval-card-id]", () => {
      const { getByTestId } = render(
        <div>
          <div data-approval-card-id="A">
            <button type="button" data-testid="btn-a">
              允许 A
            </button>
          </div>
          <div data-approval-card-id="B">
            <button type="button" data-testid="btn-b">
              允许 B
            </button>
          </div>
        </div>,
      );

      const btnB = getByTestId("btn-b");
      btnB.focus();

      expect(resolveApprovalFocusFromDom(btnB)).toEqual({
        focusedApprovalId: "B",
        focusLocation: "outside",
      });

      const id = resolveActiveApprovalId(
        makeBaseInput({
          coworkVisibleApprovalIds: ["A", "B"],
          activeElement: btnB,
        }),
      );
      expect(id).toBe("B");
    });

    it("falls back to first visible Cowork card A when focus is outside all cards", () => {
      const { getByTestId } = render(
        <div>
          <button type="button" data-testid="unrelated-btn">
            无关按钮
          </button>
          <div data-approval-card-id="A">
            <button type="button">允许 A</button>
          </div>
          <div data-approval-card-id="B">
            <button type="button">允许 B</button>
          </div>
        </div>,
      );

      const unrelated = getByTestId("unrelated-btn");
      unrelated.focus();

      const id = resolveActiveApprovalId(
        makeBaseInput({
          coworkVisibleApprovalIds: ["A", "B"],
          activeElement: unrelated,
        }),
      );
      expect(id).toBe("A");
    });

    it("falls back to card A if focusedApprovalId is not in coworkVisibleApprovalIds", () => {
      const id = resolveActiveApprovalId(
        makeBaseInput({
          coworkVisibleApprovalIds: ["A", "B"],
          focusedApprovalId: "STALE",
        }),
      );
      expect(id).toBe("A");
    });
  });

  describe("R13-2: SSH/K8s approval drawer chrome returns null so Esc closes drawer", () => {
    it("returns null when focus is on drawer close button [data-drawer-chrome='close']", () => {
      const { getByTestId } = render(
        <div data-approval-drawer="true">
          <div data-drawer-chrome="header">
            <button
              type="button"
              data-drawer-chrome="close"
              data-testid="drawer-close"
            >
              关闭
            </button>
          </div>
          <div data-approval-drawer-body="true" data-testid="drawer-body">
            <div data-approval-card-id="A">
              <button type="button" data-testid="drawer-card-a-btn">
                允许 A
              </button>
            </div>
            <div data-approval-card-id="B">
              <button type="button" data-testid="drawer-card-b-btn">
                允许 B
              </button>
            </div>
          </div>
        </div>,
      );

      const closeBtn = getByTestId("drawer-close");
      closeBtn.focus();

      expect(resolveApprovalFocusFromDom(closeBtn)).toEqual({
        focusedApprovalId: null,
        focusLocation: "drawer-chrome",
      });

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "ssh",
            approvalDrawerOpen: true,
            activeElement: closeBtn,
          }),
        ),
      ).toBeNull();
    });

    it("returns null when focus is on drawer header, backdrop, or outside drawer", () => {
      const { getByTestId } = render(
        <div>
          <button type="button" data-testid="outside-btn">
            外部按钮
          </button>
          <div data-approval-drawer="true" data-testid="drawer-shell">
            <div data-drawer-chrome="backdrop" data-testid="drawer-backdrop" />
            <div data-drawer-chrome="header" data-testid="drawer-header">
              <span>审批抽屉</span>
            </div>
            <div data-approval-drawer-body="true">
              <div data-approval-card-id="A">
                <button type="button">允许 A</button>
              </div>
            </div>
          </div>
        </div>,
      );

      for (const testId of [
        "drawer-backdrop",
        "drawer-header",
        "drawer-shell",
        "outside-btn",
      ]) {
        const el = getByTestId(testId);
        expect(
          resolveActiveApprovalId(
            makeBaseInput({
              activeView: "k8s",
              approvalDrawerOpen: true,
              activeElement: el,
            }),
          ),
        ).toBeNull();
      }
    });

    it("returns focused card B when focus is inside drawer card B", () => {
      const { getByTestId } = render(
        <div data-approval-drawer="true">
          <div data-approval-drawer-body="true">
            <div data-approval-card-id="A">
              <button type="button">允许 A</button>
            </div>
            <div data-approval-card-id="B">
              <button type="button" data-testid="drawer-card-b-btn">
                允许 B
              </button>
            </div>
          </div>
        </div>,
      );

      const cardBBtn = getByTestId("drawer-card-b-btn");
      expect(resolveApprovalFocusFromDom(cardBBtn)).toEqual({
        focusedApprovalId: "B",
        focusLocation: "drawer-card",
      });

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "k8s",
            approvalDrawerOpen: true,
            activeElement: cardBBtn,
          }),
        ),
      ).toBe("B");
    });

    it("returns drawerSelectedApprovalId (or first drawer card) when focus is inside drawer body", () => {
      const { getByTestId } = render(
        <div data-approval-drawer="true">
          <div
            data-approval-drawer-body="true"
            tabIndex={-1}
            data-testid="drawer-body"
          >
            <div data-approval-card-id="A">A</div>
            <div data-approval-card-id="B">B</div>
          </div>
        </div>,
      );

      const body = getByTestId("drawer-body");
      expect(resolveApprovalFocusFromDom(body)).toEqual({
        focusedApprovalId: null,
        focusLocation: "drawer-body",
      });

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "ssh",
            approvalDrawerOpen: true,
            drawerSelectedApprovalId: "B",
            activeElement: body,
          }),
        ),
      ).toBe("B");

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "ssh",
            approvalDrawerOpen: true,
            drawerSelectedApprovalId: null,
            activeElement: body,
          }),
        ),
      ).toBe("A");
    });
  });

  describe("R13-3: Global 220ms handoffLockUntil independent of card removal", () => {
    it("locks out promoted card B for full 220ms after card A is removed", () => {
      expect(APPROVAL_HANDOFF_LOCK_MS).toBe(220);
      const resolvedAt = 5000;
      const lockUntil = resolvedAt + APPROVAL_HANDOFF_LOCK_MS;

      // Card A has already been removed from visible list; B is now index 0
      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            coworkVisibleApprovalIds: ["B"],
            handoffLockUntil: lockUntil,
            now: resolvedAt,
          }),
        ),
      ).toBeNull();

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            coworkVisibleApprovalIds: ["B"],
            handoffLockUntil: lockUntil,
            now: lockUntil - 1,
          }),
        ),
      ).toBeNull();

      // At exact 220ms boundary, handoff unlocks to B
      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            coworkVisibleApprovalIds: ["B"],
            handoffLockUntil: lockUntil,
            now: lockUntil,
          }),
        ),
      ).toBe("B");
    });

    it("respects settlingApprovalIds defense-in-depth alongside handoffLockUntil", () => {
      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            coworkVisibleApprovalIds: ["A", "B"],
            handoffLockUntil: 0,
            now: 1000,
            settlingApprovalIds: new Set(["A"]),
          }),
        ),
      ).toBeNull();
    });
  });

  describe("Suppressed targets, modals, editing state, and Keep-Alive inert isolation", () => {
    it("returns null when Cowork is hidden behind Keep-Alive in SSH or K8s view (drawer closed)", () => {
      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "ssh",
            approvalDrawerOpen: false,
            coworkVisibleApprovalIds: ["A", "B"],
          }),
        ),
      ).toBeNull();

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "k8s",
            approvalDrawerOpen: false,
            coworkVisibleApprovalIds: ["A"],
          }),
        ),
      ).toBeNull();
    });

    it("returns null when activeElement sits inside a Keep-Alive [inert] subtree", () => {
      const { getByTestId } = render(
        <div inert>
          <div data-approval-card-id="A">
            <button type="button" data-testid="inert-approval-btn">
              允许 A
            </button>
          </div>
        </div>,
      );

      const inertBtn = getByTestId("inert-approval-btn");
      expect(resolveApprovalFocusFromDom(inertBtn)).toEqual({
        focusedApprovalId: null,
        focusLocation: "outside",
      });

      expect(
        resolveActiveApprovalId(
          makeBaseInput({
            activeView: "cowork",
            activeElement: inertBtn,
          }),
        ),
      ).toBeNull();
    });

    it("returns null when higher overlay is open or Channel B parameter editor is active", () => {
      expect(
        resolveActiveApprovalId(makeBaseInput({ hasHigherOverlayOpen: true })),
      ).toBeNull();

      expect(
        resolveActiveApprovalId(
          makeBaseInput({ editingApprovalInputId: "A" }),
        ),
      ).toBeNull();
    });

    it("returns null when focus is inside xterm, Monaco, textarea, input, select, contenteditable, or shortcut recorder", () => {
      const { getByTestId } = render(
        <div>
          <div className="xterm">
            <div tabIndex={0} data-testid="xterm-node" />
          </div>
          <div className="monaco-editor">
            <div tabIndex={0} data-testid="monaco-node" />
          </div>
          <textarea data-testid="composer-textarea" />
          <input type="text" data-testid="form-input" />
          <select data-testid="form-select">
            <option value="a">A</option>
          </select>
          <div contentEditable suppressContentEditableWarning data-testid="editable-div" />
          <div data-shortcut-recorder="true">
            <button type="button" data-testid="recorder-btn">
              录制
            </button>
          </div>
        </div>,
      );

      for (const testId of [
        "xterm-node",
        "monaco-node",
        "composer-textarea",
        "form-input",
        "form-select",
        "editable-div",
        "recorder-btn",
      ]) {
        const el = getByTestId(testId);
        expect(
          resolveActiveApprovalId(
            makeBaseInput({
              activeView: "cowork",
              activeElement: el,
            }),
          ),
        ).toBeNull();
      }
    });
  });
});
