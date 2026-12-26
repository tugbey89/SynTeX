import type { ReactNode } from 'react';

/**
 * The mark of everything that uses AI: "AI" with a serif A, as in the logo, and a fountain pen for the
 * I. Texts next to it needn't say AI again. `aiLines` adds the circuit lines, for larger places: below
 * 16 px they blur.
 */
const AI = (
  <g fill="currentColor" stroke="none" fillRule="evenodd">
    <path d="M6.6 3h1.9l5 15.3h1.2V20H8.6v-1.7h1.7l-1-3.2H4.6l-1 3.2h1.7V20H.3v-1.7h1.3zM5.2 13.4h3.6L7 7.5z" />
    <path d="M19.5 23l-3.7-7V3.5A1.5 1.5 0 0 1 17.3 2h4.4a1.5 1.5 0 0 1 1.5 1.5V16zM18.9 19.5h1.2v-4.2a1.7 1.7 0 1 0-1.2 0z" />
  </g>
);

/** Line icons drawn for SynTeX on a 24×24 grid; they take the text colour (currentColor). */
const PATHS: Record<string, ReactNode> = {
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  sigma: <path d="M17.5 5.5H6.5l6 6.5-6 6.5h11" />,
  auto: (
    <>
      <path d="M19.5 10.5A7.5 7.5 0 0 0 6 7.2L4.5 9" />
      <path d="M4.5 4.5V9H9" />
      <path d="M4.5 13.5A7.5 7.5 0 0 0 18 16.8l1.5-1.8" />
      <path d="M19.5 19.5V15H15" />
    </>
  ),
  ai: AI,
  aiLines: (
    <>
      {AI}
      <g strokeWidth={1.4} opacity={0.75}>
        <path d="M24 5.5h2.5l2-2H30M24 10.5h6.5M23.6 15H26l2.5 2.5H30" />
        <g fill="currentColor" stroke="none">
          <circle cx="31" cy="3.5" r="1.5" />
          <circle cx="32" cy="10.5" r="1.5" />
          <circle cx="31" cy="17.5" r="1.5" />
        </g>
      </g>
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  book: (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" />
      <path d="M12 6.5v6M9 9.5h6" />
    </>
  ),
  convert: (
    <>
      <path d="M7 4L3.5 7.5 7 11" />
      <path d="M3.5 7.5H17" />
      <path d="M17 13l3.5 3.5L17 20" />
      <path d="M20.5 16.5H7" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="M7 9.5l2.8 2.5L7 14.5M12.5 15h4.5" />
    </>
  ),
  cloud: <path d="M7.5 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18.5 9.5a4.5 4.5 0 0 1-.5 9z" />,
  update: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 16V8.5M8.8 11.5L12 8.3l3.2 3.2" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1 0 1.6-.7 1.6-1.6 0-.45-.17-.85-.45-1.15a1.6 1.6 0 0 1 1.2-2.7h1.9a4.6 4.6 0 0 0 4.6-4.6c0-3.8-3.8-6.95-8.85-6.95z" />
      <circle cx="7.6" cy="11" r="1" fill="currentColor" stroke="none" />
      <circle cx="9.8" cy="7.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="14.2" cy="7.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="16.6" cy="10.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  download: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />,
  upload: <path d="M12 15.5V4.5M7.5 9L12 4.5 16.5 9M5 19.5h14" />,
  minus: <path d="M6 12h12" />,
  plus: <path d="M12 6v12M6 12h12" />,
  fit: <path d="M4.5 9V4.5H9M19.5 9V4.5H15M4.5 15v4.5H9M19.5 15v4.5H15" />,
  fileplus: (
    <>
      <path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z" />
      <path d="M13.5 3.5v5h5M12 11.5v6M9 14.5h6" />
    </>
  ),
  folderplus: (
    <>
      <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v9.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" />
      <path d="M12 10.5v6M9 13.5h6" />
    </>
  ),
  collapse: <path d="M7.5 10.5L12 6l4.5 4.5M7.5 18L12 13.5l4.5 4.5" />,
  pencil: <path d="M15.5 4.5l4 4L9 19H5v-4zM13 7l4 4" />,
  trash: <path d="M4.5 7h15M10 4.5h4M6.5 7l1 12.5h9l1-12.5M10.5 10.5v6M13.5 10.5v6" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  star: <path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z" />,
  grip: (
    <g fill="currentColor" stroke="none">
      {[7, 12, 17].map((y) => (
        <g key={y}>
          <circle cx="9" cy={y} r="1.4" />
          <circle cx="15" cy={y} r="1.4" />
        </g>
      ))}
    </g>
  ),
  quote: <path d="M10 7.5c-3 .8-4.5 2.8-4.5 6v3h4.5v-4.5H7.7M18.5 7.5c-3 .8-4.5 2.8-4.5 6v3h4.5v-4.5h-2.3" />,
  chevron: <path d="M7 9.5l5 5 5-5" />,
  chevronRight: <path d="M9.5 7l5 5-5 5" />,
  laptop: (
    <>
      <rect x="5" y="5.5" width="14" height="10" rx="1.5" />
      <path d="M3 18.5h18" />
    </>
  ),
  x: <path d="M7 7l10 10M17 7L7 17" />,
  folder: <path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v9.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" />,
  file: (
    <>
      <path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z" />
      <path d="M13.5 3.5v5h5" />
    </>
  ),
  filetext: (
    <>
      <path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z" />
      <path d="M13.5 3.5v5h5M9 12.5h6M9 16h4" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="9.5" r="1.6" />
      <path d="M20.5 15.5l-4.5-4.5-8.5 8.5" />
    </>
  ),
  bib: (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 7.5h6M9 11h4" />
    </>
  ),
  external: <path d="M13.5 4.5h6v6M19.5 4.5l-8 8M17.5 14v4.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1H10" />,
  comment: <path d="M5 5.5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4.5 3.5V16.5H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />,
  check: <path d="M5.5 12.5l4.2 4.2 8.8-9.4" />,
  history: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" />
      <path d="M4.5 4.5V9H9M12 8v4.5l3 2" />
    </>
  ),
  sidebar: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2" />
      <path d="M9.5 5v14" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </>
  ),
  note: <path d="M5 4.5h14a1 1 0 0 1 1 1V15l-5 5H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1zM20 15h-4a1 1 0 0 0-1 1v4M8 9h8M8 12.5h5" />,
  package: <path d="M12 3.5l8 4.2v8.6l-8 4.2-8-4.2V7.7zM4 7.7l8 4.2 8-4.2M12 11.9v8.6M8 5.6l8 4.2" />,
  table: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
      <path d="M3.5 9.7h17M3.5 14.3h17M9.2 5v14M14.8 5v14" />
    </>
  ),
  spell: <path d="M4 14.5L7.8 5h.4L12 14.5M5.3 11.3h5.4M13 17.5l2.8 2.8 5-6" />,
  locate: (
    <>
      <circle cx="12" cy="12" r="6.5" />
      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
    </>
  ),
};

export type IconName = keyof typeof PATHS;

/** Icons wider than the grid: where they start, and their width */
const WIDE: Partial<Record<IconName, [number, number]>> = { aiLines: [-0.5, 34.5] };

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const [x, w] = WIDE[name] ?? [0, 24];
  return (
    <svg
      className={`icon-svg${className ? ` ${className}` : ''}`}
      width={(size * w) / 24}
      height={size}
      viewBox={`${x} 0 ${w} 24`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
