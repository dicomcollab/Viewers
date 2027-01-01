import { filterTermGroups, getTermGroups, toLabel } from './findingTerms';

const names = (modality: string, text: string) =>
  filterTermGroups(getTermGroups(modality), text).flatMap(group => group.terms.map(t => t.label));

describe('getTermGroups', () => {
  it('lists echo terms first for ultrasound and chest terms first for CT', () => {
    expect(getTermGroups('US')[0].title).toBe('Echo: findings');
    expect(getTermGroups('CT')[0].title).toBe('Chest');
    expect(getTermGroups('MR')[0].title).toBe('General');
  });
});

describe('filterTermGroups', () => {
  it('finds a term by its abbreviation', () => {
    expect(names('US', 'lvot')).toEqual(['LV outflow tract']);
    expect(names('US', 'mr')).toContain('Mitral regurgitation');
  });

  it('does not match the middle of a word for short text', () => {
    expect(names('US', 'lv')).toEqual(['Left ventricle', 'LV posterior wall', 'LV outflow tract']);
  });

  it('lists a term that is in two groups only once', () => {
    const thrombus = names('US', 'thromb');
    expect(thrombus).toEqual(['Thrombus']);
  });
});

describe('toLabel', () => {
  const groups = getTermGroups('US');

  it('uses the listed spelling for a known term', () => {
    expect(toLabel(groups, ' thrombus ')).toBe('Thrombus');
  });

  it('keeps whatever else the doctor typed', () => {
    expect(toLabel(groups, 'Thrombus in LV apex')).toBe('Thrombus in LV apex');
  });
});
