import { createContext } from "react";

/** Rises when tools may have been installed or removed (Runtime Setup closed, or its report changed): a view that asked about a
 * tool of its own asks again. */
export const ToolsRevision = createContext(0);
