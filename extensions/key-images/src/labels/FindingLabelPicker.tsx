import React, { useMemo, useState } from 'react';
import { filterTermGroups, getTermGroups, toLabel } from './findingTerms';

type FindingLabelPickerProps = {
  labellingDoneCallback: (label: string) => void;
  hide: () => void;
  measurementData?: { label?: string };
  initialLabel?: string;
  modality?: string;
};

/** Names a shape or arrow: type any text, or pick a standard term. */
function FindingLabelPicker({
  labellingDoneCallback,
  hide,
  measurementData,
  initialLabel,
  modality,
}: FindingLabelPickerProps) {
  const [text, setText] = useState(initialLabel || measurementData?.label || '');
  // An existing label is prefilled; do not narrow the list until the user types.
  const [hasTyped, setHasTyped] = useState(false);
  const [highlight, setHighlight] = useState(-1);

  const allGroups = useMemo(() => getTermGroups(modality), [modality]);
  const groups = filterTermGroups(allGroups, hasTyped ? text : '');
  const options = groups.flatMap(group => group.terms.map(item => item.label));

  const save = (label: string) => {
    labellingDoneCallback(label);
    hide();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = Math.max(-1, Math.min(options.length - 1, highlight + step));
      setHighlight(next);
      document
        .querySelector(`[data-finding-option="${next}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      save(options[highlight] ?? toLabel(allGroups, text));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hide();
    }
  };

  let optionIndex = -1;

  return (
    <div
      className="text-foreground flex w-72 max-w-full flex-col gap-2"
      data-cy="finding-label-picker"
    >
      <input
        autoFocus
        type="text"
        maxLength={80}
        className="border-input bg-background focus:border-primary w-full rounded border px-2 py-1 text-sm outline-none"
        placeholder="What is this? Type or pick below"
        value={text}
        onFocus={event => event.target.select()}
        onChange={event => {
          setText(event.target.value);
          setHasTyped(true);
          setHighlight(-1);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="ohif-scrollbar max-h-60 overflow-y-auto">
        {groups.map(group => (
          <div key={group.title}>
            <div className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-semibold uppercase">
              {group.title}
            </div>
            {group.terms.map(item => {
              optionIndex += 1;
              return (
                <button
                  type="button"
                  key={item.label}
                  data-finding-option={optionIndex}
                  className={`hover:bg-primary/20 flex w-full justify-between rounded px-2 py-1 text-left text-sm ${
                    optionIndex === highlight ? 'bg-primary/30' : ''
                  }`}
                  onClick={() => save(item.label)}
                >
                  <span>{item.label}</span>
                  {item.abbr && <span className="text-muted-foreground text-xs">{item.abbr}</span>}
                </button>
              );
            })}
          </div>
        ))}
        {!groups.length && (
          <div className="text-muted-foreground px-2 py-2 text-xs">
            No matching term. Press Save to use your own text.
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className="border-input rounded border px-3 py-1 text-sm"
          onClick={hide}
        >
          Skip
        </button>
        <button
          type="button"
          className="bg-primary text-primary-foreground rounded px-3 py-1 text-sm"
          onClick={() => save(toLabel(allGroups, text))}
        >
          Save
        </button>
      </div>
    </div>
  );
}

export default FindingLabelPicker;
