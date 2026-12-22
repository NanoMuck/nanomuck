/** The endings of a project file: new projects get the first, projects of older versions keep the second. */
export const PROJECT_ENDINGS = ["nanomuck", "sbproj"] as const;
export const isProjectFile = (path: string): boolean => PROJECT_ENDINGS.some(ending => path.toLowerCase().endsWith(`.${ending}`));
