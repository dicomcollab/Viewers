import React from 'react';
import type { IconProps } from '../types';

export const ToolKeyImage = (props: IconProps) => (
  <svg
    width="24px"
    height="24px"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path
      d="M7.4 7.3c.35-.02.68-.15.95-.37l1.59-1.45c.27-.23.6-.36.95-.37h2.49c.35.02.68.15.95.37l1.59 1.45c.27.22.6.35.95.37H19c.94.1 1.66.9 1.65 1.85v7.47c0 .91-.74 1.64-1.65 1.64H5c-.91 0-1.65-.73-1.65-1.64V9.15C3.34 8.2 4.05 7.4 5 7.3h2.4z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle
      cx="12"
      cy="12.1"
      r="3"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default ToolKeyImage;
