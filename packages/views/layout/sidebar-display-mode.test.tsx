import { useState } from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import type { SidebarNavigationMode } from "@multica/core/navigation";
import { renderWithI18n } from "../test/i18n";
import { SidebarNavigationModeControl } from "./sidebar-navigation-mode-control";

function Control({compact = false, disabled = false}: {compact?:boolean;disabled?:boolean}) {
  const [mode,setMode] = useState<SidebarNavigationMode>("full");
  return <SidebarNavigationModeControl mode={mode} onModeChange={setMode} compact={compact} disabled={disabled} />;
}

it("changes content mode with named keyboard controls", async () => {
  renderWithI18n(<Control />);
  const simple = screen.getByRole("button", {name:"Simple"});
  const full = screen.getByRole("button", {name:"Full"});
  expect(full).toHaveAttribute("aria-pressed","true");
  expect(full).toHaveAttribute("data-active", "");
  expect(simple).not.toHaveAttribute("data-active");
  simple.focus();
  await userEvent.keyboard("{Enter}");
  expect(simple).toHaveAttribute("aria-pressed","true");
  expect(simple).toHaveAttribute("data-active", "");
  expect(full).toHaveAttribute("aria-pressed","false");
  expect(full).not.toHaveAttribute("data-active");
});
it("offers a keyboard mode menu in the icon rail and restores its trigger", async () => {
  renderWithI18n(<Control compact />);
  const trigger = screen.getByRole("button", {name:"Navigation mode"});
  await userEvent.click(trigger);
  await userEvent.click(await screen.findByRole("menuitemradio", {name:"Simple"}));
  expect(trigger).toHaveFocus();
  await userEvent.click(trigger);
  expect(await screen.findByRole("menuitemradio", {name:"Simple"})).toHaveAttribute("aria-checked","true");
  await userEvent.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});
it("cannot edit before preference hydration and identity are ready", () => {
  renderWithI18n(<Control disabled />);
  expect(screen.getByRole("button",{name:"Simple"})).toBeDisabled();
  expect(screen.getByRole("button",{name:"Full"})).toBeDisabled();
});
