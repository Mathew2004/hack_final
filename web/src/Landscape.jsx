// Draw a fixed landscape at any screen density. Each ridge has a broad contour
// with smaller undulations along its edge.
/** @param {number[]} heights @param {number} seed */
function ridge(heights, seed) {
  const points = Array.from({ length: 900 }, (_, x) => {
    const position = x / 900 * (heights.length - 1);
    const i = Math.floor(position);
    const y = heights[i] + (heights[i + 1] - heights[i]) * (position - i);
    const t = x + seed * 97;
    const detail = 5 * Math.sin(t / 21) + 2 * Math.cos(t / 6) + Math.sin(t / 2) + 1.5 * Math.sin(t * 37);
    return x + ',' + Math.round(y + detail);
  });
  return 'M0,1100L' + points.join(' ') + 'V1100Z';
}

const ridges = [
  ['#f2ab58', [445,490,455,473,453,430,440,400,450,409,370]],
  ['#e48a47', [430,467,490,495,523,515,487,473,455,477,450]],
  ['#c4623b', [450,475,505,538,552,553,520,526,500,464,420]],
  ['#984332', [390,434,479,538,570,589,578,552,557,530,493]],
  ['#6a3333', [493,517,550,583,599,611,594,581,545,502,450]],
  ['#38283a', [455,512,568,600,623,639,627,610,598,570,540]],
].map(([fill, heights], i) => ({ fill: String(fill), d: ridge(/** @type {number[]} */ (heights), i) }));

// A column of broken sunlight on the water.
/** @param {number} n */
const noise = (n) => Math.abs(Math.sin(n * 12.9898) * 43758.5453) % 1;
const glints = Array.from({ length: 360 }, (_, i) => {
  const t = i / 360;
  const x = 465 + (noise(i) - .5) * (65 + 300 * t);
  return <path key={i} d={`M${x} ${625 + t * 410}h${noise(i + 31) * (35 + t * 60)}`} opacity={noise(i + 14) * (1 - t)} />;
});

export function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 900 1100" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#f19a53" /><stop offset=".72" stopColor="#ffda81" /><stop offset="1" stopColor="#ffeaa9" />
        </linearGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="#ffca68" /><stop offset=".32" stopColor="#e88448" /><stop offset="1" stopColor="#442b39" />
        </linearGradient>
        <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".62" numOctaves="3" stitchTiles="stitch" /></filter>
        <path id="bird" d="M-15 0Q-6-2 0 4Q5-3 14-4Q6-1 0 8Q-6 2-15 0" />
      </defs>
      <path fill="url(#sky)" d="M0 0H900V650H0Z" />
      <circle cx="481" cy="382" r="156" fill="#fff5c7" />
      {ridges.map(({ fill, d }) => <path key={fill} fill={fill} d={d} />)}
      <path fill="url(#water)" d="M0 625H900V1100H0Z" />
      <g stroke="#fff5ad" strokeWidth="2">{glints}</g>
      <path fill="#392739" d="M0 520Q170 620 348 625L0 640ZM900 484Q731 611 538 625L900 639Z" />
      <path fill="#251f2f" d="M0 564Q175 649 405 657L0 666ZM900 544Q803 650 586 680L900 686Z" />
      <g fill="#1a1b29">
        <use href="#bird" transform="translate(295 300) rotate(-14)" />
        <use href="#bird" transform="translate(255 270) scale(.64)" />
        <use href="#bird" transform="translate(345 280) scale(.55)" />
        <use href="#bird" transform="translate(318 242) rotate(18) scale(.42)" />
        <use href="#bird" transform="translate(381 267) scale(.32)" />
        <path transform="translate(320 777)" d="M-69-12Q-20 1 69-14Q61-1 43 2H-42Q-60-1-69-12M-17-6l4-19 6-3 5 4 4 18ZM-14-31a5 5 0 1 0 10 0 5 5 0 1 0-10 0M-10-18l18-2 1 4-17 3Z" />
        <path stroke="#191929" strokeWidth="2" d="M313 747l50 43" />
        <path opacity=".63" d="M274 783h94l-32 3h-47zm21 7h43l-23 2zm16 6h-15l38 2z" />
        <path d={ridge([728,768,795,869,940,956,898,873,840,780], 8)} />
      </g>
      <path fill="#10131e" d={ridge([840,863,941,972,1022,1055,989,977,923,902,853], 5)} />
      <path filter="url(#grain)" opacity=".23" d="M0 0H900V1100H0Z" />
    </svg>
  );
}
