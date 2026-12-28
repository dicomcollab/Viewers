import React from 'react';
import PropTypes from 'prop-types';

import { Thumbnail } from '../Thumbnail';

type ThumbnailHandler = (displaySetInstanceUID: string, event: React.SyntheticEvent) => void;

type ThumbnailItemProps = {
  thumbnail: Record<string, unknown> & {
    displaySetInstanceUID: string;
    componentType?: string;
    numInstances?: number;
    dragData?: object;
  };
  handlers: React.MutableRefObject<{
    onThumbnailClick: ThumbnailHandler;
    onThumbnailDoubleClick: ThumbnailHandler;
    onClickUntrack: ThumbnailHandler;
  }>;
  [prop: string]: unknown;
};

function isShallowEqual(a: object, b: object): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]));
}

/** `thumbnail` and its `dragData` are new objects in every update of the panel. */
function isSameThumbnailItem(
  {
    thumbnail: { dragData: previousDragData = {}, ...previousThumbnail },
    ...previousProps
  }: ThumbnailItemProps,
  { thumbnail: { dragData: nextDragData = {}, ...nextThumbnail }, ...nextProps }: ThumbnailItemProps
): boolean {
  return (
    isShallowEqual(previousProps, nextProps) &&
    isShallowEqual(previousThumbnail, nextThumbnail) &&
    isShallowEqual(previousDragData, nextDragData)
  );
}

/**
 * A thumbnail that is drawn again only when something on it changed. While a study loads the panel
 * is updated several times per second; drawing all thumbnails each time kept the browser too busy
 * to decode and play the images. `handlers` is a ref, so the thumbnail always calls the latest ones.
 */
const ThumbnailItem = React.memo(function ThumbnailItem({
  thumbnail,
  handlers,
  ...props
}: ThumbnailItemProps) {
  const { displaySetInstanceUID, componentType, numInstances, ...rest } = thumbnail;
  return (
    <Thumbnail
      {...rest}
      {...props}
      displaySetInstanceUID={displaySetInstanceUID}
      numInstances={numInstances || 1}
      thumbnailType={componentType}
      onClick={event => handlers.current.onThumbnailClick(displaySetInstanceUID, event)}
      onDoubleClick={event => handlers.current.onThumbnailDoubleClick(displaySetInstanceUID, event)}
      onClickUntrack={event => handlers.current.onClickUntrack(displaySetInstanceUID, event)}
    />
  );
}, isSameThumbnailItem);

const ThumbnailList = ({
  thumbnails,
  onThumbnailClick,
  onThumbnailDoubleClick,
  onClickUntrack,
  activeDisplaySetInstanceUIDs = [],
  viewPreset,
  ThumbnailMenuItems,
  onPrefetchDisplaySet,
}) => {
  const handlers = React.useRef(null);
  handlers.current = { onThumbnailClick, onThumbnailDoubleClick, onClickUntrack };

  // Filter thumbnails into list items and thumbnail items
  const listItems = thumbnails?.filter(
    ({ componentType }) => componentType === 'thumbnailNoImage' || viewPreset === 'list'
  );

  const thumbnailItems = thumbnails?.filter(
    ({ componentType }) => componentType !== 'thumbnailNoImage' && viewPreset === 'thumbnails'
  );

  // messageCount: messages are added to the same object, the count makes that change visible.
  const renderItem = (item, itemViewPreset) => (
    <ThumbnailItem
      key={item.displaySetInstanceUID}
      thumbnail={item}
      messageCount={item.messages?.size?.() ?? 0}
      isActive={activeDisplaySetInstanceUIDs.includes(item.displaySetInstanceUID)}
      viewPreset={itemViewPreset}
      handlers={handlers}
      ThumbnailMenuItems={ThumbnailMenuItems}
      onPrefetchDisplaySet={onPrefetchDisplaySet}
    />
  );

  return (
    <div className="flex flex-col">
      <div className="flex min-w-0 flex-col gap-[2px] pt-[4px] pr-[2.5px] pl-[5px] pb-[4px]">
        {thumbnailItems.length > 0 && (
          <div
            id="ohif-thumbnail-list"
            className="bg-bkg-low grid w-full min-w-0 grid-cols-[repeat(auto-fill,minmax(135px,1fr))] place-items-start gap-[4px]"
          >
            {thumbnailItems.map(item => renderItem(item, 'thumbnails'))}
          </div>
        )}
        {/* List Items */}
        {listItems.length > 0 && (
          <div
            id="ohif-thumbnail-list"
            className="bg-bkg-low grid w-full min-w-0 grid-cols-1 gap-[2px]"
          >
            {listItems.map(item => renderItem(item, 'list'))}
          </div>
        )}
      </div>
    </div>
  );
};

ThumbnailList.propTypes = {
  thumbnails: PropTypes.arrayOf(
    PropTypes.shape({
      displaySetInstanceUID: PropTypes.string.isRequired,
      imageSrc: PropTypes.string,
      imageAltText: PropTypes.string,
      seriesDate: PropTypes.string,
      seriesNumber: PropTypes.any,
      numInstances: PropTypes.number,
      description: PropTypes.string,
      componentType: PropTypes.any,
      isTracked: PropTypes.bool,
      /**
       * Data the thumbnail should expose to a receiving drop target. Use a matching
       * `dragData.type` to identify which targets can receive this draggable item.
       * If this is not set, drag-n-drop will be disabled for this thumbnail.
       *
       * Ref: https://react-dnd.github.io/react-dnd/docs/api/use-drag#specification-object-members
       */
      dragData: PropTypes.shape({
        /** Must match the "type" a dropTarget expects */
        type: PropTypes.string.isRequired,
      }),
    })
  ),
  activeDisplaySetInstanceUIDs: PropTypes.arrayOf(PropTypes.string),
  onThumbnailClick: PropTypes.func.isRequired,
  onThumbnailDoubleClick: PropTypes.func.isRequired,
  onClickUntrack: PropTypes.func.isRequired,
  viewPreset: PropTypes.string,
  ThumbnailMenuItems: PropTypes.any,
  onPrefetchDisplaySet: PropTypes.func,
};

export { ThumbnailList };
