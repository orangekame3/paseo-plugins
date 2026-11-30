import { useWorkspaces, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import {
  compareWorkspaces,
  decodeStructure,
  structureGroupKeys,
  type SortOrder,
  type Structure,
} from "../shared/tree-model";

/**
 * The whole tree shape from one grouped query: order, parents, projects, indicators, pins.
 * Rows read their own titles and branches with `useWorkspace`, so text edits do not rebuild the tree.
 */
export function useTreeStructure(options: { sortOrder: SortOrder; hostId?: string }): Structure<WorkspaceRef> {
  const { sortOrder, hostId } = options;
  const query = useMemo(
    () => ({
      ...(hostId ? { hosts: [hostId] } : {}),
      orderBy: compareWorkspaces(sortOrder),
      groupBy: structureGroupKeys,
    }),
    [sortOrder, hostId],
  );
  const groups = useWorkspaces(query);
  return useMemo(() => decodeStructure(groups), [groups]);
}
