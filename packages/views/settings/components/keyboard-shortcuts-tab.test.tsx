import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import {
  createShortcutChord,
  configureShortcutPlatform,
  getShortcut,
  useShortcutStore,
} from "@multica/core/shortcuts";
import { renderWithI18n } from "../../test/i18n";
import { KeyboardShortcutsTab } from "./keyboard-shortcuts-tab";

describe("KeyboardShortcutsTab", () => {
  beforeEach(() => {
    configureShortcutPlatform("windows");
    useShortcutStore.getState().resetAll();
  });

  afterEach(() => {
    cleanup();
    configureShortcutPlatform(null);
    useShortcutStore.getState().resetAll();
  });

  it("shows distinct left and right sidebar actions", () => {
    renderWithI18n(<KeyboardShortcutsTab />);

    expect(
      screen.getByRole("button", {
        name: "Change shortcut for Toggle left sidebar",
      }),
    ).toBeInTheDocument();
    const rightSidebarRecorder = screen.getByRole("button", {
      name: "Change shortcut for Toggle right sidebar",
    });
    expect(within(rightSidebarRecorder).getByTitle("Ctrl")).toHaveTextContent(
      "Ctrl",
    );
    expect(within(rightSidebarRecorder).getByTitle("/")).toHaveTextContent("/");
  });

  it("records a shortcut and applies it immediately", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const recorder = screen.getByRole("button", {
      name: "Change shortcut for Open search",
    });

    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "e", ctrlKey: true });

    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("E", { primary: true }),
    );
    expect(within(recorder).getByTitle("Ctrl")).toHaveTextContent("Ctrl");
    expect(within(recorder).getByTitle("E")).toHaveTextContent("E");
  });

  it("exposes the current binding through recording, disabling and restoring", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const recorder = screen.getByRole("button", { name: "Change shortcut for Open search" });
    expect(recorder).toHaveAccessibleDescription("Current shortcut: Ctrl+K");
    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "e", ctrlKey: true });
    expect(recorder).toHaveAccessibleDescription("Current shortcut: Ctrl+E");
    fireEvent.click(screen.getByRole("button", { name: "Disable Open search shortcut" }));
    expect(recorder).toHaveAccessibleDescription("Current shortcut: Unassigned");
    fireEvent.click(screen.getByRole("button", { name: "Reset Open search" }));
    expect(recorder).toHaveAccessibleDescription("Current shortcut: Ctrl+K");
  });

  it("only captures keys while the recorder is active", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const recorder = screen.getByRole("button", {
      name: "Change shortcut for Open search",
    });

    recorder.focus();
    fireEvent.keyDown(recorder, { key: "e", ctrlKey: true });
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("K", { primary: true }),
    );

    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "e", ctrlKey: true });
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("E", { primary: true }),
    );

    // Focus remains on the button after a successful recording. Tab must move
    // focus normally instead of silently replacing the shortcut with Tab.
    fireEvent.keyDown(recorder, { key: "Tab" });
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("E", { primary: true }),
    );
  });

  it("rejects unsafe plain keys in editors while allowing Send = Enter", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const searchRecorder = screen.getByRole("button", {
      name: "Change shortcut for Open search",
    });
    fireEvent.click(searchRecorder);
    fireEvent.keyDown(searchRecorder, { key: "j" });
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("K", { primary: true }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This key would interfere with typing or basic keyboard navigation.",
    );

    const sendRecorder = screen.getByRole("button", {
      name: "Change shortcut for Send",
    });
    fireEvent.click(sendRecorder);
    fireEvent.keyDown(sendRecorder, { key: "Enter" });
    expect(getShortcut("send")).toEqual(createShortcutChord("Enter"));
  });

  it("only allows Enter or Primary+Enter for Send", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const sendRecorder = screen.getByRole("button", {
      name: "Change shortcut for Send",
    });

    fireEvent.click(sendRecorder);
    fireEvent.keyDown(sendRecorder, { key: "Enter", shiftKey: true });
    expect(getShortcut("send")).toEqual(
      createShortcutChord("Enter", { primary: true }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Send can only use Enter or Mod+Enter.",
    );

    fireEvent.keyDown(sendRecorder, { key: "Enter", ctrlKey: true });
    expect(getShortcut("send")).toEqual(
      createShortcutChord("Enter", { primary: true }),
    );
  });

  it("rejects shortcuts already assigned to another action", () => {
    renderWithI18n(<KeyboardShortcutsTab />);
    const recorder = screen.getByRole("button", {
      name: "Change shortcut for Create issue",
    });

    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: "k", ctrlKey: true });

    expect(getShortcut("createIssue")).toEqual(createShortcutChord("C"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Already used by Open search.",
    );
  });

  it("can disable and restore an action", () => {
    renderWithI18n(<KeyboardShortcutsTab />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Disable Create issue shortcut",
      }),
    );
    expect(getShortcut("createIssue")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Reset Create issue" }),
    );
    expect(getShortcut("createIssue")).toEqual(createShortcutChord("C"));
  });

  it("confirms before restoring all shortcut defaults", () => {
    useShortcutStore.getState().setShortcut(
      "openSearch",
      createShortcutChord("J", { primary: true }),
    );
    renderWithI18n(<KeyboardShortcutsTab />);

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "This will remove every custom shortcut and restore the defaults on this device.",
    );
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("J", { primary: true }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("J", { primary: true }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Restore all defaults" }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(getShortcut("openSearch")).toEqual(
      createShortcutChord("K", { primary: true }),
    );
  });

  it("displays Go to Knowledge, Go to Collaboration, and default G + * sequences when not overridden", () => {
    renderWithI18n(<KeyboardShortcutsTab />);

    const knowledgeRecorder = screen.getByRole("button", {
      name: "Change shortcut for Go to Knowledge",
    });
    expect(knowledgeRecorder).toHaveAccessibleDescription("Current shortcut: G then K");
    expect(within(knowledgeRecorder).getByTitle("G")).toHaveTextContent("G");
    expect(within(knowledgeRecorder).getByTitle("K")).toHaveTextContent("K");

    const collabRecorder = screen.getByRole("button", {
      name: "Change shortcut for Go to Collaboration",
    });
    expect(collabRecorder).toHaveAccessibleDescription("Current shortcut: G then L");

    const inboxRecorder = screen.getByRole("button", {
      name: "Change shortcut for Go to Inbox",
    });
    expect(inboxRecorder).toHaveAccessibleDescription("Current shortcut: G then I");
  });
});
