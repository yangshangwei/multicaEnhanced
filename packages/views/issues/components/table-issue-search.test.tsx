/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { TableIssueSearch } from "./table-view";

describe("TableIssueSearch", () => {
  it("leaves Escape to the IME while composing", () => {
    const onChange = vi.fn();
    render(<TableIssueSearch value="登" onChange={onChange} placeholder="Search title or issue ID…" clearLabel="Clear search" />);
    const input = screen.getByRole("searchbox");
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue("登");
  });

  it("clears with Escape and keeps the input focused after clearing", () => {
    function Search() {
      const [value, setValue] = useState("479");
      return (
        <TableIssueSearch
          value={value}
          onChange={setValue}
          placeholder="Search title or issue ID…"
          clearLabel="Clear search"
        />
      );
    }

    render(<Search />);
    const input = screen.getByRole("searchbox");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: "login" } });
    const clear = screen.getByRole("button", { name: "Clear search" });
    clear.focus();
    fireEvent.click(clear);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
  });

  it("forwards typing and exposes an accessible clear action", () => {
    const onChange = vi.fn();
    const view = render(
      <TableIssueSearch
        value=""
        onChange={onChange}
        placeholder="Search title or issue ID…"
        clearLabel="Clear search"
      />,
    );

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "MUL-4797" },
    });
    expect(onChange).toHaveBeenLastCalledWith("MUL-4797");

    view.rerender(
      <TableIssueSearch
        value="MUL-4797"
        onChange={onChange}
        placeholder="Search title or issue ID…"
        clearLabel="Clear search"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onChange).toHaveBeenLastCalledWith("");
  });
});
