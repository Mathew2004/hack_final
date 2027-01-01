import mark from "./mark.svg";
export function Brand() {
  return <div className="brand"><img src={mark} width="32" height="32" alt="" />Golden Hour</div>;
}

const paths = {
  overview: 'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
  cases: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  freezes: 'M12 2v20M3.34 7l17.32 10m0-10L3.34 17M9 4l3 3 3-3M9 20l3-3 3 3M4 11l3.6-1.5L7 5m10 14-.6-4.5L20 13M4 13l3.6 1.5L7 19M17 5l-.6 4.5L20 11',
  people: 'M2 9l10-6 10 6H2zm3 3v6m4.6-6v6m4.8-6v6m4.6-6v6M2 21h20',
  documents: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8m-8 4h5',
  activity: 'M2 12h5l3-9 4 18 3-9h5',
  notices: 'M8 8l12-5v16L8 14H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2zM8 8v6m-3 0 2 7h4l-2-6',
  reports: 'M4 4h16v12H9l-5 5zM8 8h8m-8 4h5',
  new: 'M12 5v14M5 12h14',
  exit: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  eye: 'M2 12Q12 -3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hidden: 'M3 3l18 18M9 5.5Q16 3 22 12l-3 4M6 7l-4 5q6 9 14 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
};

/** @param {{name: keyof typeof paths, size?: number}} props */
export function Icon({ name, size = 18 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
