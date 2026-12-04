export const MINUTE=60000;
export const HEAT_HALF_LIFE=30*MINUTE;
export const DECAY_RATE=Math.LN2/HEAT_HALF_LIFE;
export const decayHeat=(value,elapsed)=>value*Math.exp(-DECAY_RATE*elapsed);

// The raw score is calibrated to the corpus exposure mapping; the displayed
// metric is a 30-minute-decayed value, which is much smaller than public
// hot-search magnitudes. A single uniform factor lifts the index into the
// ordinary-hotspot (millions) / headline (ten millions) range without changing
// ordering, shares or relative bubble areas.
export const HEAT_DISPLAY_SCALE=30;
export const RECORD_BASE={post:10,comment:3,reply:3};
const positive=value=>Math.max(0,Number(value)||0);

// Raw cumulative score, before the display calibration.
export function interactionPoints({views=0,likes=0,reposts=0}={}){
 return positive(views)/100+positive(likes)+5*positive(reposts);
}
export function recordBase(layer){return RECORD_BASE[layer]??0;}
export function recordHeat({layer,metrics={}}){
 return HEAT_DISPLAY_SCALE*(recordBase(layer)+interactionPoints(metrics));
}
