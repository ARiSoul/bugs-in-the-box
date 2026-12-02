/** Each species from the side (100 by 60, looking right, in the current colour). */
export const BUGS: Record<string, string> = {
  ant: '<g stroke="currentColor" stroke-width="3.4" fill="none"><path d="M40 32 28 50l-6 6M48 34v22M56 34l14 22M42 28 30 14M50 28l2-18M58 28l14-16M78 24l14-12M80 28l16-6"/></g><g fill="currentColor"><ellipse cx="24" cy="32" rx="18" ry="12"/><ellipse cx="50" cy="31" rx="11" ry="7"/><circle cx="74" cy="30" r="11"/></g>',
  spider: '<g stroke="currentColor" stroke-width="3.4" fill="none"><path d="M46 28 30 8 14 20M44 32 22 20 6 38M44 36H22L10 54M48 38l-16 8-6 12M58 28 72 8l16 12M60 32l20-12 16 18M60 36h20l12 18M56 38l14 8 6 12"/></g><g fill="currentColor"><circle cx="42" cy="34" r="17"/><circle cx="64" cy="34" r="10"/></g>',
  bee: '<g stroke="currentColor" stroke-width="3.400" fill="none"><path d="M52 40l-6 14M62 41l2 14M70 38l10 14M84 24c4-8 8-10 13-10M82 22c2-9 5-12 9-15"/></g><g fill="currentColor"><path d="M8 33Q10 20 26 20v26Q12 46 8 33zM30 20q6-1 10 1v25q-5 1-10 0z"/><ellipse cx="56" cy="31" rx="14" ry="13"/><circle cx="78" cy="31" r="10"/><ellipse cx="40" cy="11" rx="20" ry="7" transform="rotate(14 40 11)" opacity=".7"/></g>',
  cockroach: '<g stroke="currentColor" stroke-width="3.4" fill="none"><path d="M36 36 22 56M50 38l-2 18M64 36l14 18M36 24 22 6M52 22l2-18M66 24 80 8M82 26c8-8 12-16 16-22M84 32c8 0 12-4 15-8"/></g><g fill="currentColor"><ellipse cx="44" cy="30" rx="36" ry="15"/><circle cx="80" cy="30" r="9"/></g>',
};

/** The weapons (48 by 48, in the current colour; `b` is the dark). */
export const ARMS: Record<string, string> = {
  // a drop of solder, flung
  'solder-blob': '<path fill="currentColor" d="M29 9c9 9 12 15 9 22-3 8-14 11-21 5s-6-15 0-19c4-3 8-4 12-8z"/><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M4 30l6-2M5 39l8-3M9 20l4 1"/><path fill="none" stroke="var(--b)" stroke-width="3" stroke-linecap="round" d="M20 30c1 3 3 5 6 5"/>',
  // a can with a stripe and two legs, bulging
  capacitor: '<path fill="currentColor" d="M13 11q11-8 22 0v24H13z"/><path fill="var(--b)" d="M28 9.5h4V35h-4z"/><path stroke="currentColor" stroke-width="3.4" stroke-linecap="round" d="M19 36v8M29 36v8"/><path stroke="var(--b)" stroke-width="2.4" d="M17 22h7M20.500 18.500v7"/>',
  // a bolt between two points
  'short-circuit': '<path fill="currentColor" d="M29 3 10 27h10l-5 18 22-27H25z"/><circle cx="7" cy="9" r="3.400" fill="currentColor"/><circle cx="41" cy="39" r="3.400" fill="currentColor"/>',
  // a soldering iron, hot at its tip
  'soldering-iron': '<path fill="currentColor" d="m27 14 7 7-4 4-7-7zM33 5l10 10-7 7-10-10z"/><path stroke="currentColor" stroke-width="4" stroke-linecap="round" d="M25 23 12 36"/><path fill="currentColor" d="M12 33 5 43l10-7z"/><path fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" d="M6 33c-3-3 0-5-2-8M13 43c3 2 5 0 8 2"/>',
  // a smear
  'thermal-paste': '<path fill="currentColor" d="M5 37c2-9 8-8 9-15S20 9 27 12s3 9 8 11 9 4 8 14z"/><path fill="none" stroke="var(--b)" stroke-width="2.600" d="M13 32c6-5 14 3 22-3M20 23c4-3 7 0 10-2"/>',
  // splinters side by side on a bank
  rampart: '<path fill="currentColor" d="M5 34V14l4-8 4 8v20zM14.500 34V10l4-8 4 8v24zM24 34V13l4-8 4 8v21zM33.500 34V10l4-8 5 9v23z"/><path fill="currentColor" d="M1 44q5-9 23-9t23 9z"/><path stroke="var(--b)" stroke-width="1.800" d="M9 14v16M18.500 12v18M28 14v16M38 13v17"/>',
  // ants in a chain over a gap
  'living-bridge': '<path fill="currentColor" d="M1 26h9v18H1zM38 26h9v18h-9z"/><g fill="currentColor"><circle cx="13" cy="22" r="3.600"/><circle cx="19" cy="19" r="2.800"/><circle cx="24" cy="18" r="3.600"/><circle cx="29" cy="19" r="2.800"/><circle cx="35" cy="22" r="3.600"/></g><path fill="none" stroke="currentColor" stroke-width="1.800" d="M11 18 8 13M16 16l-2-5M22 14l-2-6M26 14l2-6M32 16l2-5M37 18l3-5M14 26l-2 5M24 22v7M34 26l2 5"/>',
  // a hill with a door, eyes in it
  anthill: '<path fill="currentColor" d="M2 43q6-5 9-18Q14 6 24 6t13 19q3 13 9 18z"/><path fill="var(--b)" d="M15 43V31a9 9 0 0 1 18 0v12z"/><circle cx="20.500" cy="33" r="2.600" fill="currentColor"/><circle cx="27.500" cy="33" r="2.600" fill="currentColor"/>',
  // a curtain between posts
  'silk-curtain': '<path fill="currentColor" d="M3 8h4v36H3zM22 5h4v39h-4zM41 8h4v36h-4z"/><path fill="none" stroke="currentColor" stroke-width="2.200" d="M7 11q7 8 15-3M26 8q8 11 15 3M7 19q7 8 15-1M26 18q8 9 15 1M7 28q7 7 15 0M26 28q8 7 15 0M7 37q7 5 15 0M26 37q8 5 15 0M12 15v28M17 14v29M31 14v29M36 15v28"/>',
  // a span of threads
  'silk-span': '<path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M2 14q22 20 44 0M2 30q22 14 44 0"/><path fill="none" stroke="currentColor" stroke-width="1.800" d="M7 18v15M13 22v14M19 24v14M24 24.500v14M29 24v14M35 22v14M41 18v15M2 14v16M46 14v16"/>',
  // a tent with a mouth, eyes in it
  'silk-funnel': '<path fill="currentColor" d="M3 43Q6 20 12 12l3-6 3 5q6-3 12 0l3-5 3 6q6 8 9 31z"/><circle cx="24" cy="31" r="10.500" fill="var(--b)"/><circle cx="20" cy="30" r="2.800" fill="currentColor"/><circle cx="28" cy="30" r="2.800" fill="currentColor"/><path stroke="currentColor" stroke-width="1.600" d="M2 43h44"/>',
  // shields, each over the next
  'shield-wall': '<g fill="currentColor" stroke="var(--b)" stroke-width="1.800"><ellipse cx="11" cy="33" rx="9" ry="12"/><ellipse cx="24" cy="33" rx="9" ry="12"/><ellipse cx="37" cy="33" rx="9" ry="12"/><ellipse cx="17.500" cy="16" rx="9" ry="12"/><ellipse cx="30.500" cy="16" rx="9" ry="12"/></g><g fill="var(--b)"><circle cx="14.500" cy="13" r="1.900"/><circle cx="20.500" cy="13" r="1.900"/><circle cx="27.500" cy="13" r="1.900"/><circle cx="33.500" cy="13" r="1.900"/></g>',
  // plates of a back, legs under them
  'scale-walk': '<path fill="currentColor" d="M3 18h8l1 12H2zM12.500 16h8l1 13h-9zM22 15h8l1 13h-9zM31.500 16h8l1 13h-9zM41 18h5l1 12h-6z"/><path fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" d="M9 31l-3 5 3 6M18 31l-2 5 3 6M28 31l2 5-3 6M38 31l3 5-3 6"/>',
  // a husk, eyes under it
  husk: '<path fill="currentColor" d="M2 41Q4 12 24 10q20 2 22 31h-8q-2-11-14-11T10 41z"/><path fill="none" stroke="var(--b)" stroke-width="2" d="M6 28q18-13 36 0M10 20q14-9 28 0"/><circle cx="20" cy="38" r="3" fill="currentColor"/><circle cx="28" cy="38" r="3" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.800" d="M18 11Q14 4 6 4M30 11q4-7 12-7"/>',
  // cells of a comb
  'comb-wall': '<path fill="currentColor" d="M14 4l8 4.600v9.300l-8 4.600-8-4.600V8.600zM34 4l8 4.600v9.300l-8 4.600-8-4.600V8.600zM24 22l8 4.600v9.300L24 40.500l-8-4.600v-9.300z"/><path fill="var(--b)" d="M34 8l4.500 2.600v5.200L34 18.400l-4.500-2.600v-5.200z"/>',
  // an arch of comb
  'comb-span': '<path fill="currentColor" d="M2 14h44v26h-7q-1-13-15-13T9 40H2z"/><path fill="var(--b)" d="M9 18.500l3-1.700 3 1.700V22l-3 1.700L9 22zM18 18.500l3-1.700 3 1.700V22l-3 1.700-3-1.700zM27 18.500l3-1.700 3 1.700V22l-3 1.700-3-1.700zM36 18.500l3-1.700 3 1.700V22l-3 1.700-3-1.700z"/>',
  // a nest with a door
  'wax-nest': '<path fill="currentColor" d="M3 43Q1 8 24 6q23 2 21 37z"/><path fill="var(--b)" d="M24 19l10 5.800v11.500L24 42l-10-5.700V24.800z"/><circle cx="20.500" cy="31" r="2.600" fill="currentColor"/><circle cx="27.500" cy="31" r="2.600" fill="currentColor"/><path fill="none" stroke="var(--b)" stroke-width="1.600" d="M24 7v8M14 11l3 6M34 11l-3 6M7 24l6 2M41 24l-6 2"/>',
  // a bug thrown fast, lines behind it
  burrow: '<path fill="currentColor" d="M4 40c4-14 12-22 20-22s16 8 20 22z"/><path fill="none" stroke="#0b0b0b" stroke-width="4.5" stroke-linecap="round" d="M10 38c5-6 11-9 18-9"/><path fill="currentColor" d="M34 25l9 4-9 5z"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M30 9l3 5M38 7l-1 6M23 11l4 4"/>',
  // two mandibles shut on a small body, an arrow over the back
  grip: '<path fill="currentColor" d="M6 30q0-12 12-14 6 0 8 5-7-1-10 3 5 0 7 4-9 2-17 2zM42 30q0-12-12-14-6 0-8 5 7-1 10 3-5 0-7 4 9 2 17 2z"/><circle fill="currentColor" cx="24" cy="38" r="6"/><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M30 10Q24 2 14 6"/><path fill="currentColor" d="M10 2l6 2-3 6z"/>',
  // a wall of three courses, one block lowered into its gap
  scaffold: '<path fill="currentColor" d="M3 44V34h13v10zM18 44V34h12v10zM32 44V34h13v10zM3 32V22h8v10zM13 32V22h12v10zM35 32V22h10v10zM3 20V10h13v10zM18 20V10h12v10z"/><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M30 4v12M26 12l4 4 4-4"/><path fill="var(--b)" d="M26 23h8v8h-8z" opacity=".55"/>',
  // a trail of dots over a wall, to a diamond
  'scent-trail': '<path fill="currentColor" d="M36 4l7 9-7 9-7-9z"/><path fill="currentColor" d="M18 30h7v16h-7z" opacity=".55"/><g fill="currentColor"><circle cx="5" cy="40" r="2.6"/><circle cx="9" cy="31" r="2.6"/><circle cx="15" cy="23" r="2.6"/><circle cx="22" cy="18" r="2.6"/><circle cx="29" cy="15" r="2.6"/></g><path fill="none" stroke="currentColor" stroke-width="2.4" d="M31 40a5 5 0 1 0 10 0 5 5 0 1 0-10 0"/>',
  // a thread low between two pegs, a leg catching on it
  tripwire: '<path fill="currentColor" d="M5 22h4v22H5zM39 22h4v22h-4z"/><path fill="none" stroke="currentColor" stroke-width="2.4" d="M9 30q15 3 30 0M9 36q15 3 30 0"/><path fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" d="M20 8l4 10-6 12M28 10l-2 9"/>',
  // a spider in mid-leap, its arc behind it, fangs forward
  pounce: '<path fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="3 4" stroke-linecap="round" d="M3 42Q10 10 26 12"/><circle fill="currentColor" cx="33" cy="20" r="8"/><circle fill="currentColor" cx="41" cy="27" r="4.5"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M28 14l-6-7M31 12l-2-9M37 14l3-9M27 24l-7 5M30 27l-3 8M36 28l1 9"/><path fill="var(--b)" d="M42 29l3 4-4-1z"/>',
  // a thread up to a ceiling, a spider drawn up it
  dragline: '<path fill="currentColor" d="M2 3h44v6H2z"/><path fill="none" stroke="currentColor" stroke-width="2" d="M30 9L18 30"/><circle fill="currentColor" cx="16" cy="34" r="7"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M10 30l-6-3M10 35l-7 2M12 40l-4 5M20 40l3 5M22 35l6 2M21 29l5-4"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M34 20l4-6 4 6"/>',
  // a cockroach on its back, its legs curled up
  'play-dead': '<ellipse fill="currentColor" cx="24" cy="32" rx="18" ry="9"/><circle fill="currentColor" cx="41" cy="31" r="5"/><path fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" d="M14 24q-2-8 3-10M22 23q0-9 5-10M30 24q2-8 7-8M18 24q-6-6-2-12"/><path fill="none" stroke="var(--b)" stroke-width="2" d="M10 33h28"/>',
  // a big shell before a small bug
  bodyguard: '<path fill="currentColor" d="M6 40Q6 8 26 6q16 2 16 34z"/><path fill="none" stroke="var(--b)" stroke-width="2.4" d="M24 8v32M12 22h26"/><circle fill="currentColor" cx="42" cy="42" r="4" opacity=".7"/>',
  // open wings over a long, slow line
  glide: '<path fill="currentColor" d="M24 18 2 10q8 14 22 12zM24 18 46 10q-8 14-22 12z"/><ellipse fill="currentColor" cx="24" cy="21" rx="4" ry="7"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-dasharray="4 4" stroke-linecap="round" d="M4 40Q24 30 44 38"/>',
  // a drop of nectar passed between two
  'nectar-share': '<circle fill="currentColor" cx="9" cy="32" r="7"/><circle fill="currentColor" cx="39" cy="32" r="7"/><path fill="currentColor" d="M24 8q7 10 7 15a7 7 0 1 1-14 0q0-5 7-15z"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M15 27q9-6 18 0"/>',
  // a bee with alarm waves
  alarm: '<ellipse fill="currentColor" cx="24" cy="28" rx="8" ry="10"/><path fill="var(--b)" d="M16 26h16v3H16zM17 32h14v3H17z"/><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M10 14q-6 8 0 16M38 14q6 8 0 16M5 9q-8 13 0 26M43 9q8 13 0 26"/>',
  // rings spreading from a bee
  hum: '<circle fill="currentColor" cx="24" cy="24" r="6"/><circle fill="none" stroke="currentColor" stroke-width="2.6" cx="24" cy="24" r="12"/><circle fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4" cx="24" cy="24" r="19"/>',
  burst: '<path fill="currentColor" d="M30 14a9 9 0 1 1 0 18 9 9 0 1 1 0-18zM41 9l5-4-1 7zM42 34l5 4-7 1z"/><path fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" d="M3 17h14M6 23h11M2 29h15M9 35h9"/>',
  // a web
  // a box with a question mark on it
  'decoy-box': '<path d="M7 16 24 8l17 8v20l-17 8-17-8z" fill="none" stroke="currentColor" stroke-width="2.6"/><path d="M7 16l17 8 17-8M24 24v20" fill="none" stroke="currentColor" stroke-width="2"/><path d="M28 27c0-3 5-3 5 0 0 2-3 3-3 5" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="30" cy="37" r="1.6" fill="currentColor"/>',
  // a puff of pollen: a cloud of dots, bursting
  'pollen-puff': '<circle cx="24" cy="24" r="7" fill="currentColor"/><g fill="currentColor"><circle cx="10" cy="14" r="3.4"/><circle cx="37" cy="11" r="3"/><circle cx="40" cy="30" r="3.6"/><circle cx="12" cy="35" r="3"/><circle cx="26" cy="41" r="2.6"/><circle cx="24" cy="7" r="2.4"/></g><path d="M16 18l-3-2m19 2 3-2m-1 13 3 1M17 30l-3 2" fill="none" stroke="currentColor" stroke-width="2"/>',
  // a balloon on its string, a knot under it
  balloon: '<path d="M24 4c8 0 13 6 13 13 0 8-7 14-13 16-6-2-13-8-13-16 0-7 5-13 13-13z" fill="currentColor"/><path d="m22 33 2 3 2-3z" fill="currentColor"/><path d="M24 36c-3 3 3 5 0 8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M18 11c1-2 3-3 5-3" fill="none" stroke="#fff" stroke-width="2" opacity=".6"/>',
  'web-shot': '<path fill="none" stroke="currentColor" stroke-width="2.600" d="M24 4v40M4 24h40M10 10l28 28M38 10 10 38"/><path fill="none" stroke="currentColor" stroke-width="2.600" d="M24 12 33 15 36 24 33 33 24 36 15 33 12 24 15 15z"/><circle cx="24" cy="24" r="4.500" fill="currentColor"/>',
};
