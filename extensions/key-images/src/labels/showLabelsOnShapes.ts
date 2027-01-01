type TextLinesFn = ((data: any, targetId: string) => string[] | undefined) & {
  showsLabel?: boolean;
};

type ToolGroupLike = {
  getToolInstances: () => Record<string, { configuration?: { getTextLines?: TextLinesFn } }>;
};

/**
 * Cornerstone draws a label for arrows only. For shapes and measurements, put
 * the label above the values so it is visible, and part of the key image.
 */
export function showLabelsOnShapes(toolGroups: ToolGroupLike[]): void {
  toolGroups.forEach(toolGroup => {
    Object.values(toolGroup.getToolInstances()).forEach(({ configuration }) => {
      const getTextLines = configuration?.getTextLines;
      if (!getTextLines || getTextLines.showsLabel) {
        return;
      }

      const withLabel: TextLinesFn = (data, targetId) => {
        const lines = getTextLines.call(configuration, data, targetId);
        return data?.label ? [data.label, ...(lines || [])] : lines;
      };
      withLabel.showsLabel = true;
      configuration.getTextLines = withLabel;
    });
  });
}
