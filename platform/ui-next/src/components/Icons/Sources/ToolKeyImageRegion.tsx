import React from 'react';
import type { IconProps } from '../types';

export const ToolKeyImageRegion = (props: IconProps) => (
  <svg
    width="24px"
    height="24px"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path
      d="M4 8V5.5C4 4.7 4.7 4 5.5 4H8M11 4h2M16 4h2.5c.8 0 1.5.7 1.5 1.5V8M20 11v1M4 11v2M4 16v2.5c0 .8.7 1.5 1.5 1.5H8M11 20h1M18 15v6M15 18h6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default ToolKeyImageRegion;
