import { createContext, useContext } from "react";

/**
 * Tracks whether the enclosing tab host is currently visible (`<Activity mode="visible">`).
 * Defaults to `true` so standalone mounts (IssueWindow, unit tests) behave as active.
 */
export const TabActiveContext = createContext<boolean>(true);

export function useIsTabActive(): boolean {
  return useContext(TabActiveContext);
}
