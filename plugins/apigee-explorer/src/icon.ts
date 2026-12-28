import { createElement } from 'react';

/** Three linked points, drawn here so that the plugin costs no icon library. */
export const icon = createElement(
  'svg',
  {
    viewBox: '0 0 24 24',
    width: '1em',
    height: '1em',
    fill: 'currentColor',
    'aria-hidden': true,
  },
  createElement('path', {
    d: 'M5 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm14-6a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm0 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM7.3 10.3l8.9-4.6.9 1.8-8.9 4.6-.9-1.8Zm.9 3.4 8.9 4.6-.9 1.8-8.9-4.6.9-1.8Z',
  }),
);
