import { syncViewportGridToStudyPanelOrder } from './syncViewportGridToStudyPanelOrder';

jest.mock('@ohif/core', () => ({ utils: { compareDisplaySetsByReviewOrder: () => 0 } }));
jest.mock('./studyPanelNavigationOrder', () => ({
  getStudyPanelNavigationOrder: () => ['topogram', 'rest', 'stress'],
  subscribeStudyPanelNavigationOrder: () => () => {},
}));

const series = ['topogram', 'rest', 'stress'].map(uid => ({
  displaySetInstanceUID: uid,
  Modality: 'CT',
  numImageFrames: 10,
}));

function setup(tiles: Array<{ uid: string; viewportType?: string }>) {
  const viewports = new Map(
    tiles.map((tile, x) => [
      `v${x}`,
      {
        x,
        y: 0,
        displaySetInstanceUIDs: [tile.uid],
        viewportOptions: { viewportType: tile.viewportType ?? 'stack' },
      },
    ])
  );
  const setDisplaySetsForViewports = jest.fn();
  const servicesManager = {
    services: {
      displaySetService: {
        activeDisplaySets: series,
        getDisplaySetByUID: uid => series.find(ds => ds.displaySetInstanceUID === uid),
      },
      viewportGridService: { getState: () => ({ viewports }), setDisplaySetsForViewports },
    },
  } as any;
  return { servicesManager, setDisplaySetsForViewports };
}

describe('syncViewportGridToStudyPanelOrder', () => {
  it('leaves the one selected series in all MPR viewports', () => {
    const { servicesManager, setDisplaySetsForViewports } = setup(
      Array(3).fill({ uid: 'rest', viewportType: 'volume' })
    );
    expect(syncViewportGridToStudyPanelOrder(servicesManager)).toBe(false);
    expect(setDisplaySetsForViewports).not.toHaveBeenCalled();
  });

  it('leaves stack tiles that show one series together', () => {
    const { servicesManager, setDisplaySetsForViewports } = setup(Array(3).fill({ uid: 'rest' }));
    expect(syncViewportGridToStudyPanelOrder(servicesManager)).toBe(false);
    expect(setDisplaySetsForViewports).not.toHaveBeenCalled();
  });

  it('still orders an ordinary grid like the study panel', () => {
    const { servicesManager, setDisplaySetsForViewports } = setup([
      { uid: 'stress' },
      { uid: 'topogram' },
      { uid: 'rest' },
    ]);
    expect(syncViewportGridToStudyPanelOrder(servicesManager)).toBe(true);
    expect(setDisplaySetsForViewports).toHaveBeenCalled();
  });
});
