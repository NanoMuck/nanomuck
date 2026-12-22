import { SchematicViewer, type SchematicViewerProps } from "./SchematicViewer";

/** The same page as for every other drawing; the name stays until its last caller uses SchematicViewer itself. */
export const PdkSchematicViewer = (props: SchematicViewerProps) => <SchematicViewer {...props} />;
