import { showLabelsOnShapes } from './showLabelsOnShapes';

function setup() {
  const configuration = { getTextLines: (_data: any, _targetId: string) => ['Area: 1 cm²'] };
  const toolGroup = {
    getToolInstances: () => ({ RectangleROI: { configuration }, Pan: { configuration: {} } }),
  };
  return { configuration, toolGroup };
}

describe('showLabelsOnShapes', () => {
  it('puts the label above the values, and changes nothing without a label', () => {
    const { configuration, toolGroup } = setup();
    showLabelsOnShapes([toolGroup]);

    expect(configuration.getTextLines({ label: 'Mass' }, 't')).toEqual(['Mass', 'Area: 1 cm²']);
    expect(configuration.getTextLines({ label: '' }, 't')).toEqual(['Area: 1 cm²']);
  });

  it('does not repeat the label when applied twice', () => {
    const { configuration, toolGroup } = setup();
    showLabelsOnShapes([toolGroup]);
    showLabelsOnShapes([toolGroup]);

    expect(configuration.getTextLines({ label: 'Mass' }, 't')).toEqual(['Mass', 'Area: 1 cm²']);
  });
});
